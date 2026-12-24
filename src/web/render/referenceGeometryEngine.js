/**
 * QuickLook CAD Studio v4.6.6 - Interactive 3D Reference Geometry Engine
 *
 * Renders canonical native CAD Reference Planes (Front, Top, Right) and Origin (0,0,0)
 * across ALL formats (SLDPRT, SLDASM, STEP, IGES, STL, OBJ, 3MF, GLB) without mutating
 * raw geometry coordinates.
 *
 * Helper Isolation: root group and every child mesh/line/sprite are tagged with
 * `userData.isViewportHelper = true` so RealView Reflector, Capture Studio exports,
 * and SectionEngine local clipping never reflect, capture, or clip them.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';

/** @typedef {'front' | 'top' | 'right'} ReferencePlaneId */

/**
 * Normalize signed -0.0 to 0.0 for clean UI/telemetry output.
 * @param {number} n
 * @returns {number}
 */
function cleanZero(n) {
  return Math.abs(n) < 1e-6 ? 0 : n;
}

/**
 * Canonical native CAD plane definitions through (0, 0, 0).
 * @type {Readonly<Record<ReferencePlaneId, {
 *   id: ReferencePlaneId,
 *   label: string,
 *   normal: readonly number[],
 *   uAxis: readonly number[],
 *   vAxis: readonly number[],
 *   uIdx: 0 | 1 | 2,
 *   vIdx: 0 | 1 | 2
 * }>>}
 */
export const CANONICAL_REFERENCE_PLANES = Object.freeze({
  front: Object.freeze({
    id: 'front',
    label: 'Front Plane',
    normal: Object.freeze([0, 0, 1]),
    uAxis: Object.freeze([1, 0, 0]),
    vAxis: Object.freeze([0, 1, 0]),
    uIdx: 0,
    vIdx: 1
  }),
  top: Object.freeze({
    id: 'top',
    label: 'Top Plane',
    normal: Object.freeze([0, 1, 0]),
    uAxis: Object.freeze([1, 0, 0]),
    vAxis: Object.freeze([0, 0, 1]),
    uIdx: 0,
    vIdx: 2
  }),
  right: Object.freeze({
    id: 'right',
    label: 'Right Plane',
    normal: Object.freeze([1, 0, 0]),
    uAxis: Object.freeze([0, 0, 1]),
    vAxis: Object.freeze([0, 1, 0]),
    uIdx: 2,
    vIdx: 1
  })
});

/** @type {readonly ReferencePlaneId[]} */
const PLANE_IDS = Object.freeze(['front', 'top', 'right']);

const PLANE_FILL_COLOR = 0x3b82f6;
const PLANE_BORDER_HOVER_COLOR = 0x60a5fa;
const PLANE_BORDER_PINNED_COLOR = 0x2563eb;
const PLANE_FILL_HOVER_OPACITY = 0.13;
const PLANE_FILL_PINNED_OPACITY = 0.18;
const PLANE_CROSSHAIR_OPACITY = 0.35;

/**
 * Normalize plane identifier string to canonical ReferencePlaneId or null.
 * @param {unknown} planeId
 * @returns {ReferencePlaneId | null}
 */
function normalizePlaneId(planeId) {
  if (typeof planeId !== 'string') return null;
  const k = planeId.trim().toLowerCase();
  if (k === 'front' || k === 'top' || k === 'right') return k;
  return null;
}

/**
 * Mark an object as a viewport helper so Reflector, Capture Studio, and SectionEngine ignore it.
 * @template {THREE.Object3D} T
 * @param {T} obj
 * @param {string} name
 * @returns {T}
 */
function markHelper(obj, name) {
  obj.name = name;
  obj.userData = Object.assign({}, obj.userData, { isViewportHelper: true });
  return obj;
}

/**
 * Build a crisp corner label sprite when running in a browser with canvas support.
 * Returns null safely in headless Node.js environments.
 * @param {string} text
 * @returns {THREE.Sprite | null}
 */
function createCornerLabelSprite(text) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const fontPx = 28;
  const padX = 16;
  const padY = 8;
  ctx.font = `600 ${fontPx}px Inter, system-ui, sans-serif`;
  const textW = Math.ceil((ctx.measureText(text)?.width || text.length * 16));
  canvas.width = Math.max(64, textW + padX * 2);
  canvas.height = fontPx + padY * 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.strokeStyle = 'rgba(96, 165, 250, 0.85)';
  ctx.lineWidth = 2;
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(1, 1, canvas.width - 2, canvas.height - 2, 6);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(1, 1, canvas.width - 2, canvas.height - 2);
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
  }

  ctx.font = `600 ${fontPx}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = '#dbeafe';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    toneMapped: false
  });
  const sprite = markHelper(new THREE.Sprite(mat), `ref_label_${text.toLowerCase().replace(/\s+/g, '_')}`);
  sprite.userData.aspect = canvas.width / Math.max(1, canvas.height);
  sprite.renderOrder = 895;
  return sprite;
}

/**
 * Dispose geometry, materials, and sprite textures owned by a Three.js object subtree.
 * @param {THREE.Object3D} root
 */
function disposeSubtree(root) {
  root.traverse((node) => {
    const anyNode = /** @type {any} */ (node);
    if (anyNode.geometry && typeof anyNode.geometry.dispose === 'function') {
      anyNode.geometry.dispose();
    }
    if (anyNode.material) {
      const mats = Array.isArray(anyNode.material) ? anyNode.material : [anyNode.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
        if (typeof m.dispose === 'function') m.dispose();
      }
    }
  });
}

/**
 * Create the universal 3D Reference Geometry Engine (Front/Top/Right planes + Origin).
 * @param {{
 *   store?: typeof cadStore,
 *   getModelGroup?: () => THREE.Group | null | undefined,
 *   requestRender?: (frames?: number) => void
 * }} [ctx]
 */
export function createReferenceGeometryEngine(ctx = {}) {
  const store = ctx.store || cadStore;
  const getModelGroup = typeof ctx.getModelGroup === 'function'
    ? ctx.getModelGroup
    : () => /** @type {THREE.Group | null | undefined} */ (store.get('modelGroup'));
  const requestRender = typeof ctx.requestRender === 'function'
    ? ctx.requestRender
    : (frames = 2) => store.emit('renderRequested', { frames });

  const refGeometryGroup = markHelper(new THREE.Group(), 'reference_geometry_group');
  refGeometryGroup.renderOrder = 890;

  /** @type {ReferencePlaneId | null} */
  let hoveredPlane = null;
  /** @type {ReferencePlaneId[]} */
  let pinnedPlanes = [];
  let allPlanesVisible = false;
  let originHovered = false;
  let originPinned = false;
  let originOffsetMm = { x: 0, y: 0, z: 0, dist: 0 };

  let lastBoundsMin = new THREE.Vector3(-50, -50, -50);
  let lastBoundsMax = new THREE.Vector3(50, 50, 50);

  /**
   * @typedef {{
   *   id: ReferencePlaneId,
   *   def: typeof CANONICAL_REFERENCE_PLANES[ReferencePlaneId],
   *   group: THREE.Group,
   *   fillGeo: THREE.BufferGeometry,
   *   fillMat: THREE.MeshBasicMaterial,
   *   fillMesh: THREE.Mesh,
   *   borderGeo: THREE.BufferGeometry,
   *   borderMat: THREE.LineBasicMaterial,
   *   borderLoop: THREE.LineLoop,
   *   crossGeo: THREE.BufferGeometry,
   *   crossMat: THREE.LineBasicMaterial,
   *   crossLines: THREE.LineSegments,
   *   labelSprite: THREE.Sprite | null
   * }} PlaneEntry
   */

  /** @type {Record<ReferencePlaneId, PlaneEntry>} */
  const planes = /** @type {any} */ ({});

  for (let i = 0; i < PLANE_IDS.length; i++) {
    const id = PLANE_IDS[i];
    const def = CANONICAL_REFERENCE_PLANES[id];
    const group = markHelper(new THREE.Group(), `ref_plane_${id}`);
    group.visible = false;

    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    fillGeo.setIndex([0, 1, 2, 0, 2, 3]);
    const fillMat = new THREE.MeshBasicMaterial({
      color: PLANE_FILL_COLOR,
      opacity: PLANE_FILL_HOVER_OPACITY,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
      clippingPlanes: []
    });
    const fillMesh = markHelper(new THREE.Mesh(fillGeo, fillMat), `ref_plane_fill_${id}`);
    fillMesh.renderOrder = 891;
    fillMesh.raycast = () => {};

    const borderGeo = new THREE.BufferGeometry();
    borderGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    const borderMat = new THREE.LineBasicMaterial({
      color: PLANE_BORDER_HOVER_COLOR,
      opacity: 0.9,
      transparent: true,
      depthTest: true,
      toneMapped: false,
      clippingPlanes: []
    });
    const borderLoop = markHelper(new THREE.LineLoop(borderGeo, borderMat), `ref_plane_border_${id}`);
    borderLoop.renderOrder = 892;
    borderLoop.raycast = () => {};

    const crossGeo = new THREE.BufferGeometry();
    crossGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    const crossMat = new THREE.LineBasicMaterial({
      color: PLANE_BORDER_HOVER_COLOR,
      opacity: PLANE_CROSSHAIR_OPACITY,
      transparent: true,
      depthTest: true,
      toneMapped: false,
      clippingPlanes: []
    });
    const crossLines = markHelper(new THREE.LineSegments(crossGeo, crossMat), `ref_plane_crosshair_${id}`);
    crossLines.renderOrder = 892;
    crossLines.raycast = () => {};

    const labelSprite = createCornerLabelSprite(def.label);

    group.add(fillMesh);
    group.add(borderLoop);
    group.add(crossLines);
    if (labelSprite) group.add(labelSprite);
    refGeometryGroup.add(group);

    planes[id] = {
      id,
      def,
      group,
      fillGeo,
      fillMat,
      fillMesh,
      borderGeo,
      borderMat,
      borderLoop,
      crossGeo,
      crossMat,
      crossLines,
      labelSprite
    };
  }

  // Native Origin (0, 0, 0) visual group: RGB mini-axes star + center sphere + optional label
  const originGroup = markHelper(new THREE.Group(), 'ref_origin_group');
  originGroup.visible = false;

  /**
   * @param {number} color
   * @param {string} axisName
   */
  const makeOriginAxisLine = (color, axisName) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      toneMapped: false,
      clippingPlanes: []
    });
    const line = markHelper(new THREE.Line(geo, mat), `ref_origin_axis_${axisName}`);
    line.renderOrder = 896;
    line.raycast = () => {};
    return { line, geo };
  };

  const originAxisX = makeOriginAxisLine(0xef4444, 'x');
  const originAxisY = makeOriginAxisLine(0x22c55e, 'y');
  const originAxisZ = makeOriginAxisLine(0x3b82f6, 'z');

  const originSphereGeo = new THREE.SphereGeometry(1, 16, 12);
  const originSphereMat = new THREE.MeshBasicMaterial({
    color: 0x60a5fa,
    transparent: true,
    opacity: 0.92,
    depthTest: false,
    toneMapped: false,
    clippingPlanes: []
  });
  const originSphere = markHelper(new THREE.Mesh(originSphereGeo, originSphereMat), 'ref_origin_sphere');
  originSphere.renderOrder = 897;
  originSphere.raycast = () => {};

  const originHaloGeo = new THREE.SphereGeometry(1.75, 16, 12);
  const originHaloMat = new THREE.MeshBasicMaterial({
    color: 0x3b82f6,
    transparent: true,
    opacity: 0.24,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    clippingPlanes: []
  });
  const originHalo = markHelper(new THREE.Mesh(originHaloGeo, originHaloMat), 'ref_origin_halo');
  originHalo.renderOrder = 896;
  originHalo.raycast = () => {};

  const originLabelSprite = createCornerLabelSprite('Origin (0, 0, 0)');

  originGroup.add(originAxisX.line);
  originGroup.add(originAxisY.line);
  originGroup.add(originAxisZ.line);
  originGroup.add(originHalo);
  originGroup.add(originSphere);
  if (originLabelSprite) originGroup.add(originLabelSprite);
  refGeometryGroup.add(originGroup);

  /**
   * Update vertex coordinates of a single plane quad, border, crosshair, and corner label.
   * @param {PlaneEntry} entry
   * @param {THREE.Vector3} bMin
   * @param {THREE.Vector3} bMax
   */
  function updatePlaneGeometry(entry, bMin, bMax) {
    const def = entry.def;
    const sizeX = Math.max(0, bMax.x - bMin.x);
    const sizeY = Math.max(0, bMax.y - bMin.y);
    const sizeZ = Math.max(0, bMax.z - bMin.z);
    const maxDim = Math.max(sizeX, sizeY, sizeZ, 20);
    const pad = maxDim * 0.18;
    const minHalf = maxDim * 0.65;

    const minArr = [bMin.x, bMin.y, bMin.z];
    const maxArr = [bMax.x, bMax.y, bMax.z];

    // Cover [min - pad, max + pad] while always spanning through (0, 0, 0) with >= 0.65 * maxDim half-extent
    const uMin = Math.min(minArr[def.uIdx] - pad, -minHalf);
    const uMax = Math.max(maxArr[def.uIdx] + pad, minHalf);
    const vMin = Math.min(minArr[def.vIdx] - pad, -minHalf);
    const vMax = Math.max(maxArr[def.vIdx] + pad, minHalf);

    const ux = def.uAxis[0], uy = def.uAxis[1], uz = def.uAxis[2];
    const vx = def.vAxis[0], vy = def.vAxis[1], vz = def.vAxis[2];

    const c0x = uMin * ux + vMin * vx;
    const c0y = uMin * uy + vMin * vy;
    const c0z = uMin * uz + vMin * vz;

    const c1x = uMax * ux + vMin * vx;
    const c1y = uMax * uy + vMin * vy;
    const c1z = uMax * uz + vMin * vz;

    const c2x = uMax * ux + vMax * vx;
    const c2y = uMax * uy + vMax * vy;
    const c2z = uMax * uz + vMax * vz;

    const c3x = uMin * ux + vMax * vx;
    const c3y = uMin * uy + vMax * vy;
    const c3z = uMin * uz + vMax * vz;

    const fillPos = /** @type {THREE.BufferAttribute} */ (entry.fillGeo.getAttribute('position'));
    fillPos.setXYZ(0, c0x, c0y, c0z);
    fillPos.setXYZ(1, c1x, c1y, c1z);
    fillPos.setXYZ(2, c2x, c2y, c2z);
    fillPos.setXYZ(3, c3x, c3y, c3z);
    fillPos.needsUpdate = true;
    entry.fillGeo.computeVertexNormals();
    entry.fillGeo.computeBoundingSphere();

    const borderPos = /** @type {THREE.BufferAttribute} */ (entry.borderGeo.getAttribute('position'));
    borderPos.setXYZ(0, c0x, c0y, c0z);
    borderPos.setXYZ(1, c1x, c1y, c1z);
    borderPos.setXYZ(2, c2x, c2y, c2z);
    borderPos.setXYZ(3, c3x, c3y, c3z);
    borderPos.needsUpdate = true;
    entry.borderGeo.computeBoundingSphere();

    // Subtle crosshair lines intersecting at native (0, 0, 0)
    const crossPos = /** @type {THREE.BufferAttribute} */ (entry.crossGeo.getAttribute('position'));
    crossPos.setXYZ(0, uMin * ux, uMin * uy, uMin * uz);
    crossPos.setXYZ(1, uMax * ux, uMax * uy, uMax * uz);
    crossPos.setXYZ(2, vMin * vx, vMin * vy, vMin * vz);
    crossPos.setXYZ(3, vMax * vx, vMax * vy, vMax * vz);
    crossPos.needsUpdate = true;
    entry.crossGeo.computeBoundingSphere();

    if (entry.labelSprite) {
      const labelHeight = Math.max(4, maxDim * 0.075);
      const asp = Number(entry.labelSprite.userData.aspect) || 3.2;
      entry.labelSprite.scale.set(labelHeight * asp, labelHeight, 1);
      entry.labelSprite.position.set(
        c2x - ux * (labelHeight * asp * 0.45) - vx * (labelHeight * 0.6),
        c2y - uy * (labelHeight * asp * 0.45) - vy * (labelHeight * 0.6),
        c2z - uz * (labelHeight * asp * 0.45) - vz * (labelHeight * 0.6)
      );
    }
  }

  /**
   * Update Origin mini-axes and sphere sizes relative to active model extent.
   * @param {THREE.Vector3} bMin
   * @param {THREE.Vector3} bMax
   */
  function updateOriginGeometry(bMin, bMax) {
    const maxDim = Math.max(bMax.x - bMin.x, bMax.y - bMin.y, bMax.z - bMin.z, 20);
    const armLen = Math.min(48, Math.max(6, maxDim * 0.16));
    const negLen = armLen * 0.25;
    const sphereR = Math.min(3.5, Math.max(0.65, maxDim * 0.016));

    const ax = /** @type {THREE.BufferAttribute} */ (originAxisX.geo.getAttribute('position'));
    ax.setXYZ(0, -negLen, 0, 0);
    ax.setXYZ(1, armLen, 0, 0);
    ax.needsUpdate = true;
    originAxisX.geo.computeBoundingSphere();

    const ay = /** @type {THREE.BufferAttribute} */ (originAxisY.geo.getAttribute('position'));
    ay.setXYZ(0, 0, -negLen, 0);
    ay.setXYZ(1, 0, armLen, 0);
    ay.needsUpdate = true;
    originAxisY.geo.computeBoundingSphere();

    const az = /** @type {THREE.BufferAttribute} */ (originAxisZ.geo.getAttribute('position'));
    az.setXYZ(0, 0, 0, -negLen);
    az.setXYZ(1, 0, 0, armLen);
    az.needsUpdate = true;
    originAxisZ.geo.computeBoundingSphere();

    originSphere.scale.setScalar(sphereR);
    originHalo.scale.setScalar(sphereR);

    if (originLabelSprite) {
      const labelHeight = Math.max(3.6, maxDim * 0.065);
      const asp = Number(originLabelSprite.userData.aspect) || 3.4;
      originLabelSprite.scale.set(labelHeight * asp, labelHeight, 1);
      originLabelSprite.position.set(armLen * 0.65, armLen * 0.55, 0);
    }
  }

  function applyVisualState() {
    for (let i = 0; i < PLANE_IDS.length; i++) {
      const id = PLANE_IDS[i];
      const entry = planes[id];
      const isPinned = pinnedPlanes.includes(id);
      const isHovered = hoveredPlane === id;
      const shouldShow = allPlanesVisible || isPinned || isHovered;
      entry.group.visible = shouldShow;
      if (!shouldShow) continue;

      if (isPinned) {
        entry.fillMat.opacity = PLANE_FILL_PINNED_OPACITY;
        entry.borderMat.color.setHex(PLANE_BORDER_PINNED_COLOR);
        entry.borderMat.opacity = 0.96;
        entry.crossMat.color.setHex(PLANE_BORDER_HOVER_COLOR);
        entry.crossMat.opacity = 0.42;
      } else if (isHovered) {
        entry.fillMat.opacity = PLANE_FILL_HOVER_OPACITY;
        entry.borderMat.color.setHex(PLANE_BORDER_HOVER_COLOR);
        entry.borderMat.opacity = 0.88;
        entry.crossMat.color.setHex(PLANE_BORDER_HOVER_COLOR);
        entry.crossMat.opacity = PLANE_CROSSHAIR_OPACITY;
      } else {
        entry.fillMat.opacity = 0.09;
        entry.borderMat.color.setHex(PLANE_BORDER_HOVER_COLOR);
        entry.borderMat.opacity = 0.62;
        entry.crossMat.color.setHex(PLANE_BORDER_HOVER_COLOR);
        entry.crossMat.opacity = 0.25;
      }
    }

    const showOrigin = originHovered || originPinned;
    originGroup.visible = showOrigin;
    if (showOrigin) {
      originSphereMat.opacity = originPinned ? 0.98 : 0.82;
      originHaloMat.opacity = originPinned ? 0.32 : 0.18;
    }
  }

  function getState() {
    return {
      hoveredPlane,
      pinnedPlanes: pinnedPlanes.slice(),
      allPlanesVisible,
      originHovered,
      originPinned,
      originOffsetMm: {
        x: originOffsetMm.x,
        y: originOffsetMm.y,
        z: originOffsetMm.z,
        dist: originOffsetMm.dist
      }
    };
  }

  function emitState() {
    store.emit('referenceGeometryChanged', getState());
    requestRender(2);
  }

  /**
   * Synchronize reference plane extents and origin offset readout to the model bounding box.
   * @param {THREE.Box3 | null} [boxOverride]
   */
  function syncToModelBounds(boxOverride = null) {
    let box = null;
    if (boxOverride && typeof boxOverride.isEmpty === 'function' && !boxOverride.isEmpty()) {
      box = boxOverride.clone();
    } else {
      const grp = getModelGroup();
      if (grp && Array.isArray(grp.children) && grp.children.length > 0) {
        const computed = new THREE.Box3().setFromObject(grp);
        if (!computed.isEmpty()) box = computed;
      }
    }

    if (box) {
      lastBoundsMin.copy(box.min);
      lastBoundsMax.copy(box.max);
      const center = box.getCenter(new THREE.Vector3());
      const x = cleanZero(center.x);
      const y = cleanZero(center.y);
      const z = cleanZero(center.z);
      originOffsetMm = {
        x,
        y,
        z,
        dist: cleanZero(Math.sqrt(x * x + y * y + z * z))
      };
    } else {
      lastBoundsMin.set(-50, -50, -50);
      lastBoundsMax.set(50, 50, 50);
      originOffsetMm = { x: 0, y: 0, z: 0, dist: 0 };
    }

    for (let i = 0; i < PLANE_IDS.length; i++) {
      updatePlaneGeometry(planes[PLANE_IDS[i]], lastBoundsMin, lastBoundsMax);
    }
    updateOriginGeometry(lastBoundsMin, lastBoundsMax);
    applyVisualState();
    return getState();
  }

  /**
   * Hover (preview) a canonical reference plane or clear hover with null.
   * @param {ReferencePlaneId | string | null} planeId
   */
  function hoverPlane(planeId) {
    const next = normalizePlaneId(planeId);
    if (hoveredPlane === next) return getState();
    hoveredPlane = next;
    applyVisualState();
    emitState();
    return getState();
  }

  /**
   * Toggle or force pin state on a canonical reference plane.
   * @param {ReferencePlaneId | string} planeId
   * @param {boolean} [forceState]
   */
  function togglePinPlane(planeId, forceState) {
    const id = normalizePlaneId(planeId);
    if (!id) {
      return { planeId: null, pinned: false, activePinnedPlanes: pinnedPlanes.slice() };
    }
    const currentlyPinned = pinnedPlanes.includes(id);
    const nextPinned = forceState !== undefined ? Boolean(forceState) : !currentlyPinned;
    if (nextPinned) {
      pinnedPlanes = pinnedPlanes.filter((p) => p !== id);
      pinnedPlanes.push(id);
    } else {
      pinnedPlanes = pinnedPlanes.filter((p) => p !== id);
    }
    applyVisualState();
    emitState();
    return {
      planeId: id,
      pinned: nextPinned,
      activePinnedPlanes: pinnedPlanes.slice()
    };
  }

  /**
   * Hover (preview) the native Origin (0, 0, 0) indicator.
   * @param {boolean} visible
   */
  function hoverOrigin(visible) {
    const next = Boolean(visible);
    if (originHovered === next) return getState();
    originHovered = next;
    applyVisualState();
    emitState();
    return getState();
  }

  /**
   * Toggle or force pin state on the native Origin (0, 0, 0) indicator.
   * @param {boolean} [forceState]
   */
  function togglePinOrigin(forceState) {
    originPinned = forceState !== undefined ? Boolean(forceState) : !originPinned;
    applyVisualState();
    emitState();
    return {
      pinned: originPinned,
      originOffsetMm: {
        x: originOffsetMm.x,
        y: originOffsetMm.y,
        z: originOffsetMm.z,
        dist: originOffsetMm.dist
      }
    };
  }

  /**
   * Return the most recently pinned canonical plane descriptor or null.
   * @returns {{ id: ReferencePlaneId, label: string, normal: THREE.Vector3, point: THREE.Vector3 } | null}
   */
  function getActivePinnedPlane() {
    if (pinnedPlanes.length === 0) return null;
    const id = pinnedPlanes[pinnedPlanes.length - 1];
    const def = CANONICAL_REFERENCE_PLANES[id];
    return {
      id: def.id,
      label: def.label,
      normal: new THREE.Vector3(def.normal[0], def.normal[1], def.normal[2]),
      point: new THREE.Vector3(0, 0, 0)
    };
  }

  /**
   * Show or hide all three canonical reference planes together.
   * @param {boolean} visible
   */
  function setAllPlanesVisible(visible) {
    allPlanesVisible = Boolean(visible);
    applyVisualState();
    emitState();
    return getState();
  }

  function clearAll() {
    hoveredPlane = null;
    pinnedPlanes = [];
    allPlanesVisible = false;
    originHovered = false;
    originPinned = false;
    originOffsetMm = { x: 0, y: 0, z: 0, dist: 0 };
    applyVisualState();
    emitState();
  }

  function dispose() {
    clearAll();
    disposeSubtree(refGeometryGroup);
    if (refGeometryGroup.parent) {
      refGeometryGroup.parent.remove(refGeometryGroup);
    }
  }

  // Initialize geometries with default bounds so tests/first-hover always have valid vertices
  syncToModelBounds(null);

  return {
    getGroup: () => refGeometryGroup,
    hoverPlane,
    togglePinPlane,
    hoverOrigin,
    togglePinOrigin,
    getActivePinnedPlane,
    getState,
    setAllPlanesVisible,
    syncToModelBounds,
    clearAll,
    dispose
  };
}
