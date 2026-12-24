/**
 * QuickLook CAD Studio v4 - Smart CAD Measure, Hole Pitch & Pro Inspection Engine (Three.js 0.187.0 ESM)
 *
 * Wave 2B upgrades over legacy measureEngine.js:
 * - Orthographic parallel-ray `isPointOccluded`: casts parallel rays along `-camDir` when
 *   `camera.isOrthographicCamera` instead of diverging from `camera.position`.
 * - Orthographic world-per-pixel scaling (`(camera.top - camera.bottom) / (camera.zoom * winH)`)
 *   in `drawCADDimensionLine`, `drawCADCircleAnnotation`, pins, and sprites.
 * - Dual-section plane awareness: checks ALL active clipping planes from `getActiveSectionPlanes()`.
 * - Complete cleanup in `clearModel()` / `resetAll()`: disposes `pinnedMeasureGroup`, removes all
 *   DOM `.measure-pin-badge` overlays, and clears `boundingEnvelopeGroup`.
 * - Public methods for 3-Point Angle, Partial Arc / Fillet Radius, and 3D Bounding Envelope.
 * - Uses Engineering Orange (`0xF97316` / `#F97316`) and semantic industrial colors with
 *   zero legacy cyan accents and zero raw OS emojis in tooltips, DOM badges, or status strings.
 */

import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import {
  cadStore,
  convertFromMm,
  formatArea,
  formatLength,
  getUnitMeta
} from '../core/cadStore.js';
import { escapeHtml } from '../core/sanitize.js';

export const MEASURE_COLORS = Object.freeze({
  primaryHex: 0xF97316,
  primaryCss: '#F97316',
  primaryStrokeRgba: 'rgba(249, 115, 22, 0.88)',
  secondaryHex: 0x34d399,
  secondaryCss: '#34d399',
  accentHex: 0xf59e0b,
  accentCss: '#f59e0b',
  rubberbandHex: 0xea580c,
  axisXCss: '#e05656',
  axisYCss: '#3eb86f',
  axisZCss: '#4a9eed',
  mutedCss: '#94a3b8'
});

const COPLANAR_COS_7DEG = 0.992546151641322; // cos(7 deg)
const SECTION_EPS = 1e-4;
export const DRAG_THRESHOLD_PX = 4;

/**
 * Compute world units per CSS pixel for both Orthographic and Perspective cameras.
 * @param {any} cam
 * @param {THREE.Vector3|null} [worldPoint]
 * @param {number} [winH]
 * @param {number} [fallbackDistance]
 * @returns {number}
 */
export function computeWorldPerPixel(cam, worldPoint = null, winH = 0, fallbackDistance = 50) {
  const h = (typeof winH === 'number' && winH > 0)
    ? winH
    : ((typeof window !== 'undefined' && window.innerHeight) || 800);

  if (cam && cam.isOrthographicCamera) {
    const frustumH = Math.abs((cam.top ?? 1) - (cam.bottom ?? -1));
    const zoom = Math.max(Number(cam.zoom) || 1, 1e-6);
    return Math.max(frustumH / (zoom * h), 1e-7);
  }

  const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
  const vFovRad = THREE.MathUtils.degToRad(fov);
  const dist = (cam && cam.position && worldPoint && typeof cam.position.distanceTo === 'function')
    ? cam.position.distanceTo(worldPoint)
    : Math.max(fallbackDistance, 10);
  return Math.max((2 * Math.tan(vFovRad / 2) * Math.max(dist, 0.1)) / h, 1e-7);
}

/**
 * Closest points between two finite 3D line segments (skew line-to-line math).
 * @param {THREE.Vector3} p1
 * @param {THREE.Vector3} q1
 * @param {THREE.Vector3} p2
 * @param {THREE.Vector3} q2
 */
export function closestPointsBetweenSegments(p1, q1, p2, q2) {
  const d1 = q1.clone().sub(p1);
  const d2 = q2.clone().sub(p2);
  const r = p1.clone().sub(p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  const EPS = 1e-10;

  let s = 0;
  let t = 0;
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

/**
 * @typedef {Object} MeasureEngineDeps
 * @property {any} [store]
 * @property {any} [camera]
 * @property {() => any} [getCamera]
 * @property {any} [renderer]
 * @property {() => any} [getRenderer]
 * @property {any} [controls]
 * @property {() => any} [getControls]
 * @property {THREE.Scene|null} [scene]
 * @property {() => THREE.Scene|null} [getScene]
 * @property {THREE.Object3D|null} [modelGroup]
 * @property {() => THREE.Object3D|null} [getModelGroup]
 * @property {THREE.Group|null} [measureGroup]
 * @property {() => THREE.Group|null} [getMeasureGroup]
 * @property {any[]} [modelBodies]
 * @property {() => any[]} [getModelBodies]
 * @property {any[]} [modelEdgeFeatures]
 * @property {() => any[]} [getModelEdgeFeatures]
 * @property {() => THREE.Line|null} [getHoverEdgeMesh]
 * @property {() => THREE.Object3D|null} [getSnapIndicator]
 * @property {() => number} [getModelDistance]
 * @property {() => THREE.Plane[]} [getActiveSectionPlanes]
 * @property {any} [sectionEngine]
 * @property {any} [wallThicknessEngine]
 * @property {any} [cameraFraming]
 * @property {(payload: Record<string, any>) => boolean | void} [postHostMessage]
 * @property {() => void} [requestRender]
 * @property {(msg: string) => void} [showToast]
 */

/**
 * Create an isolated Smart CAD Measure & Pro Inspection Engine instance.
 * @param {MeasureEngineDeps} [deps]
 */
export function createMeasureEngine(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {any[]} */
  let pinnedMeasurements = [];
  let pinCounter = 0;
  /** @type {THREE.Group|null} */
  let pinnedMeasureGroup = null;
  /** @type {any} */
  let lastActiveMeasurement = null;

  let isWallThicknessMode = false;
  let isClearanceMode = false;
  let isThreePointAngleMode = false;
  let isArcRadiusMode = false;
  let isBoundingEnvelopeActive = false;

  /** @type {THREE.Mesh[]} */
  let clearanceSelectedMeshes = [];
  /** @type {THREE.Vector3[]} */
  let threePointBuffer = [];
  /** @type {THREE.Vector3[]} */
  let arcPointBuffer = [];
  /** @type {THREE.Group|null} */
  let boundingEnvelopeGroup = null;
  /** @type {any} */
  let boundingEnvelopeBounds = null;

  /** @type {any[]} */
  let modelCadVertices = [];
  /** @type {any[]} */
  let selectedCadEntities = [];
  /** @type {any[]} */
  let chainEntities = [];
  let currentMeasuredValue = '';

  let controlsChangeHooked = false;
  /** @type {any} */
  let hookedControls = null;
  /** @type {(() => void) | null} */
  let controlsListenersCleanup = null;
  /** @type {(() => void) | null} */
  let resizeListenerCleanup = null;
  let isInitialized = false;
  /** @type {HTMLElement | null} */
  let boundCanvasEl = null;
  /** @type {(() => void) | null} */
  let canvasListenersCleanup = null;
  const pointerDownState = { active: false, x: 0, y: 0, button: -1 };
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  /** @type {THREE.SphereGeometry|null} */
  let sharedPinSphereGeom = null;
  /** @type {THREE.Line|null} */
  let reusableRubberbandLine = null;
  /** @type {THREE.BufferGeometry|null} */
  let reusableRubberbandGeom = null;
  /** @type {THREE.LineDashedMaterial|null} */
  let reusableRubberbandMat = null;
  /** @type {THREE.Sprite|null} */
  let livePreviewSprite = null;
  /** @type {HTMLCanvasElement|null} */
  let livePreviewCanvas = null;
  /** @type {CanvasRenderingContext2D|null} */
  let livePreviewCtx = null;
  /** @type {THREE.CanvasTexture|null} */
  let livePreviewTex = null;
  let livePreviewLastText = '';
  /** @type {THREE.Group|null} */
  let fallbackMeasureGroup = null;
  /** @type {THREE.Object3D|null} */
  let internalSnapIndicator = null;
  /** @type {THREE.Line|null} */
  let internalHoverEdgeMesh = null;

  // =========================================================================
  // Dependency & Store Bridges
  // =========================================================================
  function _getScene() {
    if (typeof deps.getScene === 'function') return deps.getScene();
    if (deps.scene) return deps.scene;
    return store.get('scene') || null;
  }

  function _getCamera() {
    if (typeof deps.getCamera === 'function') return deps.getCamera();
    if (deps.camera) return deps.camera;
    return store.get('camera') || null;
  }

  function _getRenderer() {
    if (typeof deps.getRenderer === 'function') return deps.getRenderer();
    if (deps.renderer) return deps.renderer;
    return store.get('renderer') || null;
  }

  function _getControls() {
    if (typeof deps.getControls === 'function') return deps.getControls();
    if (deps.controls) return deps.controls;
    return store.get('controls') || null;
  }

  function _getModelGroup() {
    if (typeof deps.getModelGroup === 'function') return deps.getModelGroup();
    if (deps.modelGroup) return deps.modelGroup;
    return store.get('modelGroup') || null;
  }

  function _getMeasureGroup() {
    /** @type {THREE.Group | null} */
    let group = null;
    if (typeof deps.getMeasureGroup === 'function') {
      group = deps.getMeasureGroup() || null;
    } else if (deps.measureGroup) {
      group = deps.measureGroup;
    } else {
      group = store.get('measureGroup') || null;
    }
    if (!group) {
      const scene = _getScene();
      if (scene) {
        if (!fallbackMeasureGroup) {
          fallbackMeasureGroup = new THREE.Group();
          fallbackMeasureGroup.name = 'measure_group_fallback';
        }
        if (fallbackMeasureGroup.parent !== scene) {
          scene.add(fallbackMeasureGroup);
        }
        group = fallbackMeasureGroup;
      }
    }
    if (group) {
      group.userData = group.userData || {};
      group.userData.isViewportHelper = true;
    }
    return group;
  }

  function _getModelBodies() {
    if (typeof deps.getModelBodies === 'function') return deps.getModelBodies() || [];
    if (Array.isArray(deps.modelBodies)) return deps.modelBodies;
    const bodies = store.get('modelBodies');
    return Array.isArray(bodies) ? bodies : [];
  }

  function _getModelEdgeFeatures() {
    if (typeof deps.getModelEdgeFeatures === 'function') return deps.getModelEdgeFeatures() || [];
    if (Array.isArray(deps.modelEdgeFeatures)) return deps.modelEdgeFeatures;
    const feats = store.get('modelEdgeFeatures');
    return Array.isArray(feats) ? feats : [];
  }

  function _ensureHoverEdgeMesh() {
    const injected = (typeof deps.getHoverEdgeMesh === 'function' ? deps.getHoverEdgeMesh() : null) || store.get('hoverEdgeMesh') || null;
    if (injected) return injected;
    if (!internalHoverEdgeMesh) {
      const geom = new THREE.BufferGeometry();
      const mat = new THREE.LineBasicMaterial({
        color: MEASURE_COLORS.primaryHex,
        linewidth: 2,
        depthTest: false,
        transparent: true,
        opacity: 0.95
      });
      internalHoverEdgeMesh = new THREE.Line(geom, mat);
      internalHoverEdgeMesh.renderOrder = 999;
      internalHoverEdgeMesh.visible = false;
      internalHoverEdgeMesh.name = 'measure_hover_edge';
    }
    const mg = _getMeasureGroup();
    if (mg && internalHoverEdgeMesh.parent !== mg) {
      mg.add(internalHoverEdgeMesh);
    }
    return internalHoverEdgeMesh;
  }

  function _getHoverEdgeMesh() {
    const injected = (typeof deps.getHoverEdgeMesh === 'function' ? deps.getHoverEdgeMesh() : null) || store.get('hoverEdgeMesh') || null;
    if (injected) return injected;
    return internalHoverEdgeMesh || (_getMeasureGroup() ? _ensureHoverEdgeMesh() : null);
  }

  function _ensureSnapIndicator() {
    const injected = (typeof deps.getSnapIndicator === 'function' ? deps.getSnapIndicator() : null) || store.get('snapIndicator') || null;
    if (injected) return injected;
    if (!internalSnapIndicator) {
      const group = new THREE.Group();
      group.name = 'measure_snap_indicator';
      group.renderOrder = 1000;
      group.visible = false;

      const coreGeom = new THREE.SphereGeometry(0.55, 16, 12);
      const coreMat = new THREE.MeshBasicMaterial({
        color: MEASURE_COLORS.primaryHex,
        depthTest: false,
        transparent: true,
        opacity: 0.98
      });
      const coreMesh = new THREE.Mesh(coreGeom, coreMat);
      coreMesh.renderOrder = 1000;
      coreMesh.name = 'measure_snap_core';
      group.add(coreMesh);

      const haloGeom = new THREE.RingGeometry(0.82, 1.18, 32);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        depthTest: false,
        transparent: true,
        opacity: 0.95
      });
      const haloMesh = new THREE.Mesh(haloGeom, haloMat);
      haloMesh.renderOrder = 1000;
      haloMesh.name = 'measure_snap_halo';
      group.add(haloMesh);

      const crossGeom = new THREE.BufferGeometry();
      crossGeom.setAttribute('position', new THREE.Float32BufferAttribute([
        -1.8, 0, 0, 1.8, 0, 0,
        0, -1.8, 0, 0, 1.8, 0
      ], 3));
      const crossMat = new THREE.LineBasicMaterial({
        color: MEASURE_COLORS.accentHex,
        depthTest: false,
        transparent: true,
        opacity: 0.98
      });
      const crosshairMesh = new THREE.LineSegments(crossGeom, crossMat);
      crosshairMesh.renderOrder = 1000;
      crosshairMesh.visible = false;
      crosshairMesh.name = 'measure_snap_crosshair';
      group.add(crosshairMesh);

      const tickGeom = new THREE.BufferGeometry();
      tickGeom.setAttribute('position', new THREE.Float32BufferAttribute([
        0, 0, 0, 0, 0, 2.8
      ], 3));
      const tickMat = new THREE.LineBasicMaterial({
        color: MEASURE_COLORS.primaryHex,
        depthTest: false,
        transparent: true,
        opacity: 0.95
      });
      const normalTickLine = new THREE.Line(tickGeom, tickMat);
      normalTickLine.renderOrder = 1000;
      normalTickLine.visible = false;
      normalTickLine.name = 'measure_snap_normal_tick';
      group.add(normalTickLine);

      group.userData = {
        coreMesh,
        haloMesh,
        crosshairMesh,
        normalTickLine,
        isScreenScaledSnap: true
      };

      internalSnapIndicator = group;
    }
    const mg = _getMeasureGroup();
    if (mg && internalSnapIndicator.parent !== mg) {
      mg.add(internalSnapIndicator);
    }
    return internalSnapIndicator;
  }

  function _getSnapIndicator() {
    const injected = (typeof deps.getSnapIndicator === 'function' ? deps.getSnapIndicator() : null) || store.get('snapIndicator') || null;
    if (injected) return injected;
    return internalSnapIndicator || (_getMeasureGroup() ? _ensureSnapIndicator() : null);
  }

  function _getModelDistance() {
    if (typeof deps.getModelDistance === 'function') {
      const d = deps.getModelDistance();
      if (typeof d === 'number' && d > 0) return d;
    }
    const mg = _getModelGroup();
    if (mg && mg.children && mg.children.length > 0) {
      const box = new THREE.Box3().setFromObject(mg);
      if (!box.isEmpty()) {
        const diag = box.min.distanceTo(box.max);
        if (isFinite(diag) && diag > 1e-4) return diag * 1.5;
      }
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

  function _getIsMeasureActive() {
    return Boolean(store.get('isMeasureActive'));
  }

  function _setIsMeasureActive(val) {
    store.set('isMeasureActive', Boolean(val));
  }

  function _getActiveUnit() {
    const u = store.get('currentUnit');
    return (typeof u === 'string' && u) ? u : 'mm';
  }

  function _requestRender() {
    store.emit('renderRequested');
    if (typeof deps.requestRender === 'function') {
      deps.requestRender();
    }
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') {
      deps.showToast(msg);
    }
  }

  /** @param {Record<string, any>} payload */
  function _postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      return deps.postHostMessage(payload) !== false;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
      return true;
    }
    return false;
  }

  /**
   * Copy the active measurement text via C# WebView2 COPY_TEXT IPC (or clipboard fallback).
   * @returns {Promise<string>}
   */
  async function copyCurrentMeasurement() {
    const domText =
      typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? (document.getElementById('measure-dist')?.textContent || '').trim()
        : '';
    const candidate = String(
      currentMeasuredValue ||
      (lastActiveMeasurement && lastActiveMeasurement.valueText) ||
      store.get('currentMeasuredValue') ||
      domText ||
      ''
    ).trim();

    if (
      !candidate ||
      candidate === 'Select Edge or Point' ||
      candidate === 'Select Point, Edge, or Hole'
    ) {
      _showToast('No active measurement to copy.');
      return '';
    }

    const sentIpc = _postHost({
      type: 'COPY_TEXT',
      action: 'COPY_TEXT',
      text: candidate
    });

    if (
      !sentIpc &&
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(candidate);
      } catch (_) {
        // ignore clipboard permission errors
      }
    }

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const copySpan = document.getElementById('copy-text');
      if (copySpan) {
        const prev = copySpan.textContent || 'Copy';
        copySpan.textContent = 'Copied!';
        setTimeout(() => {
          if (copySpan.textContent === 'Copied!') copySpan.textContent = prev;
        }, 1600);
      }
    }

    _showToast(`Copied measurement: ${candidate}`);
    return candidate;
  }

  function _formatDim(mmVal) {
    return formatLength(mmVal, _getActiveUnit());
  }

  function _formatCoord(mmVal) {
    const u = _getActiveUnit();
    const meta = getUnitMeta(u);
    return convertFromMm(mmVal, u).toFixed(meta.decimals);
  }

  function _formatCircleDim(diameterMm, radiusMm) {
    return `Ø ${_formatDim(diameterMm)} (R ${_formatDim(radiusMm)})`;
  }

  function _formatArea(areaMm2) {
    return formatArea(areaMm2, _getActiveUnit());
  }

  /** @param {any} v @returns {THREE.Vector3|null} */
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

  function _getViewportHeight() {
    const rend = _getRenderer();
    if (rend && rend.domElement && typeof rend.domElement.getBoundingClientRect === 'function') {
      const rect = rend.domElement.getBoundingClientRect();
      if (rect && rect.height > 0) return rect.height;
    }
    if (typeof window !== 'undefined' && window.innerHeight > 0) return window.innerHeight;
    return 800;
  }

  // =========================================================================
  // Dual-Section Plane Awareness
  // =========================================================================
  /** @returns {THREE.Plane[]} */
  function _getActiveSectionPlanes() {
    if (typeof deps.getActiveSectionPlanes === 'function') {
      const planes = deps.getActiveSectionPlanes();
      if (Array.isArray(planes)) {
        return planes.filter((p) => p && typeof p.distanceToPoint === 'function');
      }
    }
    if (deps.sectionEngine && typeof deps.sectionEngine.getActiveSectionPlanes === 'function') {
      const planes = deps.sectionEngine.getActiveSectionPlanes();
      if (Array.isArray(planes)) {
        return planes.filter((p) => p && typeof p.distanceToPoint === 'function');
      }
    }
    const storePlanes = store.get('activeSectionPlanes');
    if (Array.isArray(storePlanes) && storePlanes.length > 0) {
      return storePlanes.filter((p) => p && typeof p.distanceToPoint === 'function');
    }
    if (store.get('isSectionActive') === true) {
      /** @type {THREE.Plane[]} */
      const out = [];
      const p1 = store.get('sectionPlane');
      if (p1 && typeof p1.distanceToPoint === 'function') out.push(p1);
      const p2 = store.get('secondarySectionPlane');
      if (p2 && typeof p2.distanceToPoint === 'function') out.push(p2);
      return out;
    }
    return [];
  }

  /** @param {THREE.Vector3|null} pt */
  function _isPointClippedBySection(pt) {
    if (!pt) return false;
    const planes = _getActiveSectionPlanes();
    for (let i = 0; i < planes.length; i++) {
      if (planes[i].distanceToPoint(pt) < -SECTION_EPS) {
        return true;
      }
    }
    return false;
  }

  // =========================================================================
  // Mesh World-Matrix Resolution
  // =========================================================================
  function _getFeatureMesh(item) {
    if (!item) return null;
    if (item.mesh && item.mesh.isMesh) return item.mesh;
    if (item._mesh && item._mesh.isMesh) return item._mesh;
    const bodies = _getModelBodies();
    const resolveById = (idVal) => {
      if (typeof idVal !== 'number' && (typeof idVal !== 'string' || idVal === '')) return null;
      const byMatch = bodies.find((b) => b && b.id === idVal);
      if (byMatch && byMatch.mesh) return byMatch.mesh;
      if (typeof idVal === 'number' && idVal >= 0 && idVal < bodies.length && bodies[idVal] && bodies[idVal].mesh) {
        return bodies[idVal].mesh;
      }
      return null;
    };
    const directId = item.bodyId !== undefined ? item.bodyId
      : (item.bodyIndex !== undefined ? item.bodyIndex : item._bodyIndex);
    const directMesh = resolveById(directId);
    if (directMesh) return directMesh;
    if (item.feature) {
      if (item.feature.mesh && item.feature.mesh.isMesh) return item.feature.mesh;
      if (item.feature._mesh && item.feature._mesh.isMesh) return item.feature._mesh;
      const featId = item.feature.bodyId !== undefined ? item.feature.bodyId
        : (item.feature.bodyIndex !== undefined ? item.feature.bodyIndex : item.feature._bodyIndex);
      const featMesh = resolveById(featId);
      if (featMesh) return featMesh;
    }
    if (bodies.length === 1 && bodies[0] && bodies[0].mesh) {
      return bodies[0].mesh;
    }
    return null;
  }

  function _isFeatureHidden(item) {
    const mesh = _getFeatureMesh(item);
    if (mesh && mesh.visible === false) return true;
    const bodies = _getModelBodies();
    const idVal = item?.bodyId ?? item?.bodyIndex ?? item?._bodyIndex
      ?? item?.feature?.bodyId ?? item?.feature?.bodyIndex ?? item?.feature?._bodyIndex;
    if (idVal !== undefined && idVal !== -1) {
      const body = bodies.find((b) => b && (b.id === idVal || b.mesh === mesh));
      if (body && (body.isHidden === true || body.visible === false)) return true;
    } else if (mesh) {
      const body = bodies.find((b) => b && b.mesh === mesh);
      if (body && (body.isHidden === true || body.visible === false)) return true;
    }
    return false;
  }

  function _getFeatureMatrixWorld(item) {
    if (item && item.isWorldSpace) return null;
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
  function _drawPillOnCanvas(ctx, cw, ch, text, borderColor = MEASURE_COLORS.primaryStrokeRgba) {
    const str = String(text ?? '');
    if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = 'rgba(21, 24, 30, 0.96)';
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = Math.max(4, Math.round(ch * 0.032));
    const pad = Math.round(ch * 0.06);
    const w = cw - pad * 2;
    const h = ch - pad * 2;
    const r = Math.round(h * 0.24);
    const x = pad;
    const y = pad;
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

    ctx.fillStyle = '#F8FAFC';
    let fontSize = Math.round(ch * 0.34);
    const fontFamily = '"JetBrains Mono", "Inter", "Segoe UI", -apple-system, sans-serif';
    ctx.font = `700 ${fontSize}px ${fontFamily}`;
    if (typeof ctx.measureText === 'function') {
      const maxTextW = w - pad * 3;
      const measured = ctx.measureText(str).width;
      if (measured > maxTextW && measured > 0) {
        fontSize = Math.max(Math.round(ch * 0.16), Math.floor(fontSize * (maxTextW / measured)));
        ctx.font = `700 ${fontSize}px ${fontFamily}`;
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(str, cw * 0.5, ch * 0.5);
  }

  function createTextSprite(text, anchorPt = null) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      _drawPillOnCanvas(ctx, 1024, 256, text, MEASURE_COLORS.primaryStrokeRgba);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.userData = { isScreenScaledSprite: true, pixelHeight: 34, aspect: 4.0 };
    sprite.renderOrder = 1000;

    const cam = _getCamera();
    const worldPerPx = computeWorldPerPixel(cam, anchorPt, _getViewportHeight(), _getModelDistance());
    const sh = worldPerPx * 34;
    sprite.scale.set(sh * 4.0, sh, 1);
    return sprite;
  }

  function _createSafeTextSprite(text, anchorPt = null) {
    const cam = _getCamera();
    if (!cam || typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (!ctx || typeof ctx.quadraticCurveTo !== 'function') return null;
      return createTextSprite(text, anchorPt);
    } catch (_) {
      return null;
    }
  }

  function _disposeObject3D(root) {
    if (!root) return;
    root.traverse((/** @type {any} */ obj) => {
      if (obj.geometry && obj.geometry !== sharedPinSphereGeom && obj.geometry !== reusableRubberbandGeom &&
          typeof obj.geometry.dispose === 'function') {
        obj.geometry.dispose();
      }
      if (obj.material && obj.material !== reusableRubberbandMat) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (m && m.map && typeof m.map.dispose === 'function') m.map.dispose();
          if (m && typeof m.dispose === 'function') m.dispose();
        }
      }
    });
  }

  // =========================================================================
  // CAD Vertex Indexing
  // =========================================================================
  function indexModelVertices(meshes) {
    const resolvedMeshes = (Array.isArray(meshes) && meshes.length > 0)
      ? meshes
      : _getModelBodies().map((b) => b && b.mesh).filter(Boolean);
    const verts = [];
    const seen = new Set();
    /** @type {Array<{center: THREE.Vector3, radius: number, bodyIndex: number}>} */
    const circleRims = [];

    function addVertex(pt, type, label, feat, bodyIndex, meshObj) {
      if (!pt) return;
      const k = `${bodyIndex}_${Math.round(pt.x * 100)}_${Math.round(pt.y * 100)}_${Math.round(pt.z * 100)}`;
      if (seen.has(k)) return;
      seen.add(k);
      verts.push({
        type: 'point',
        subType: type,
        point: pt.clone(),
        label,
        feature: feat,
        bodyIndex,
        bodyId: bodyIndex,
        mesh: meshObj || null
      });
    }

    if (resolvedMeshes && Array.isArray(resolvedMeshes)) {
      for (let i = 0; i < resolvedMeshes.length; i++) {
        const m = resolvedMeshes[i];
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
      const bIdx = typeof feat._bodyIndex === 'number'
        ? feat._bodyIndex
        : (typeof feat.bodyId === 'number' ? feat.bodyId : -1);
      const mObj = feat._mesh || feat.mesh || null;
      if (feat.type === 'line') {
        const p1 = new THREE.Vector3(feat.start[0], feat.start[1], feat.start[2]);
        const p2 = new THREE.Vector3(feat.end[0], feat.end[1], feat.end[2]);
        addVertex(p1, 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        addVertex(p2, 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        addVertex(p1.clone().add(p2).multiplyScalar(0.5), 'midpoint', 'Midpoint', feat, bIdx, mObj);
      } else if (feat.type === 'circle') {
        const c = new THREE.Vector3(feat.center[0], feat.center[1], feat.center[2]);
        circleRims.push({ center: c, radius: feat.radius, bodyIndex: bIdx });
        addVertex(c, 'center', feat.isHole === false ? 'Shaft Center' : 'Hole Center', feat, bIdx, mObj);
      } else if (feat.type === 'arc') {
        if (Array.isArray(feat.start)) {
          addVertex(new THREE.Vector3(feat.start[0], feat.start[1], feat.start[2]), 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        }
        if (Array.isArray(feat.end)) {
          addVertex(new THREE.Vector3(feat.end[0], feat.end[1], feat.end[2]), 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        }
        if (Array.isArray(feat.center)) {
          addVertex(new THREE.Vector3(feat.center[0], feat.center[1], feat.center[2]), 'arc_center', 'Arc Center', feat, bIdx, mObj);
        }
        if (Array.isArray(feat.midpoint)) {
          addVertex(new THREE.Vector3(feat.midpoint[0], feat.midpoint[1], feat.midpoint[2]), 'midpoint', 'Arc Midpoint', feat, bIdx, mObj);
        } else if (feat.points && feat.points.length >= 9) {
          const midIdx = Math.floor(Math.floor(feat.points.length / 3) / 2);
          addVertex(new THREE.Vector3(feat.points[midIdx * 3], feat.points[midIdx * 3 + 1], feat.points[midIdx * 3 + 2]), 'midpoint', 'Arc Midpoint', feat, bIdx, mObj);
        }
      }
    }

    if (resolvedMeshes && Array.isArray(resolvedMeshes)) {
      for (let i = 0; i < resolvedMeshes.length; i++) {
        const m = resolvedMeshes[i];
        const meshObj = (m && m.isMesh) ? m : null;
        const faces = (m && m.brepFaces) || (m && m.userData && m.userData.brepFaces) || [];
        for (let f = 0; f < faces.length; f++) {
          const bf = faces[f];
          if (bf.surfaceType === 'cylinder' && bf.cylinder) {
            const cyl = bf.cylinder;
            const c = new THREE.Vector3(cyl.center[0], cyl.center[1], cyl.center[2]);
            const axis = new THREE.Vector3(cyl.axis[0], cyl.axis[1], cyl.axis[2]).normalize();
            const isPartialArc = cyl.isFullCircle === false || (typeof cyl.arcSpanDeg === 'number' && cyl.arcSpanDeg < 300);

            if (isPartialArc) {
              if (typeof cyl.arcSpanDeg === 'number' && cyl.arcSpanDeg >= 25) {
                addVertex(c, 'arc_center', 'Arc Center', {
                  type: 'arc_surface',
                  cylinder: cyl,
                  center: cyl.center,
                  radius: cyl.radius,
                  diameter: cyl.diameter || cyl.radius * 2,
                  depth: cyl.depth || 0,
                  axis: cyl.axis,
                  arcSpanDeg: cyl.arcSpanDeg,
                  isHole: Boolean(cyl.isHole),
                  isFullCircle: false,
                  _bodyIndex: i,
                  _mesh: meshObj
                }, i, meshObj);
              }
              continue;
            }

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
          } else if (bf.surfaceType === 'sphere' && bf.sphere && bf.sphere.radius > 0) {
            const sp = bf.sphere;
            const c = new THREE.Vector3(sp.center[0], sp.center[1], sp.center[2]);
            addVertex(c, 'arc_center', 'Sphere Center', {
              type: 'sphere_surface',
              sphere: sp,
              center: sp.center,
              radius: sp.radius,
              diameter: sp.diameter || sp.radius * 2,
              isConcave: Boolean(sp.isConcave),
              _bodyIndex: i,
              _mesh: meshObj
            }, i, meshObj);
          } else if (bf.surfaceType === 'cone' && bf.cone && bf.cone.radiusMax > 0) {
            const cn = bf.cone;
            const ax = new THREE.Vector3(cn.axis[0], cn.axis[1], cn.axis[2]).normalize();
            const ap = new THREE.Vector3(cn.apex[0], cn.apex[1], cn.apex[2]);
            const tanHalf = Math.tan(THREE.MathUtils.degToRad(cn.halfAngleDeg || 45));
            const hMid = tanHalf > 1e-5
              ? ((cn.radiusMin || 0) + cn.radiusMax) / (2 * tanHalf)
              : (cn.height || 0) * 0.5;
            const c = ap.clone().addScaledVector(ax, hMid);
            addVertex(c, 'arc_center', 'Cone Center', {
              type: 'cone_surface',
              cone: cn,
              apex: cn.apex,
              axis: cn.axis,
              center: [c.x, c.y, c.z],
              halfAngleDeg: cn.halfAngleDeg,
              radiusMin: cn.radiusMin || 0,
              radiusMax: cn.radiusMax,
              height: cn.height || 0,
              isHole: Boolean(cn.isHole),
              _bodyIndex: i,
              _mesh: meshObj
            }, i, meshObj);
          }
        }
      }
    }

    modelCadVertices = verts;
    store.set('modelCadVertices', verts, { silent: true });
    return verts;
  }

  // =========================================================================
  // Connected-Component BFS Coplanar Area (Click-Only)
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
    const neighbors = new Int32Array(triCount * 3).fill(-1);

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
          edgeToTri.set(ek, -2);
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
      ? hitFaceIndex : 0;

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

    const loadTriWorld = (/** @type {number} */ tIdx) => {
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
    };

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

      const dot = triNorm.dot(seedNormalWorld);
      if (cur !== seedTri && Math.abs(dot - 1.0) >= (1.0 - COPLANAR_COS_7DEG)) continue;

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
  // Surface Raycasting & Orthographic Parallel-Ray Occlusion Testing
  // =========================================================================
  function findSurfaceTarget(e, options = {}) {
    const mg = _getModelGroup();
    const cam = _getCamera();
    const rend = _getRenderer();
    if (!mg || mg.children.length === 0 || !cam || !rend || !rend.domElement) return null;

    const rect = typeof rend.domElement.getBoundingClientRect === 'function'
      ? rend.domElement.getBoundingClientRect()
      : { left: 0, top: 0, width: 800, height: 600 };
    const rectW = rect.width > 0 ? rect.width : 800;
    const rectH = rect.height > 0 ? rect.height : 600;
    const mouseX = ((e.clientX - rect.left) / rectW) * 2 - 1;
    const mouseY = -((e.clientY - rect.top) / rectH) * 2 + 1;

    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(mouseX, mouseY), cam);

    /** @type {THREE.Mesh[]} */
    const meshes = [];
    mg.traverse((/** @type {any} */ child) => {
      if (child.isMesh && child.name !== 'solidworks_edges' && child.visible) meshes.push(child);
    });
    if (meshes.length === 0) return null;

    const activeSectionPlanes = _getActiveSectionPlanes();
    /** @type {Array<{ mat: any, side: any }>} */
    const savedSides = [];
    if (activeSectionPlanes.length > 0) {
      // Ensure FrontSide meshes expose internal cavities/bores behind active section planes
      for (let i = 0; i < meshes.length; i++) {
        const mat = /** @type {any} */ (meshes[i].material);
        if (mat && !Array.isArray(mat) && mat.side !== THREE.DoubleSide) {
          savedSides.push({ mat, side: mat.side });
          mat.side = THREE.DoubleSide;
        }
      }
    }

    let intersects;
    try {
      intersects = ray.intersectObjects(meshes, false);
    } finally {
      for (let i = 0; i < savedSides.length; i++) {
        savedSides[i].mat.side = savedSides[i].side;
      }
    }
    if (!intersects || intersects.length === 0) return null;

    const bodiesRef = _getModelBodies();
    let hit = null;
    let firstGhostedHit = null;
    for (let i = 0; i < intersects.length; i++) {
      const cand = intersects[i];
      if (_isPointClippedBySection(cand.point)) continue;
      const hitBody = bodiesRef.find((b) => b && b.mesh === cand.object);
      const isGhostedHit = Boolean(hitBody?.isGhosted || cand.object?.userData?.isGhosted);
      if (isGhostedHit) {
        if (!firstGhostedHit) firstGhostedHit = cand;
        continue;
      }
      hit = cand;
      break;
    }
    if (!hit) hit = firstGhostedHit;
    if (!hit) return null;

    let matchedBrepFace = null;
    if (hit.object && hit.object.userData && hit.object.userData.brepFaces) {
      const tIdx = hit.faceIndex;
      matchedBrepFace = hit.object.userData.brepFaces.find((/** @type {any} */ f) =>
        (f.triangles ? f.triangles.includes(tIdx) : (f.first <= tIdx && tIdx <= f.last))
      );
    }

    const localNormal = (matchedBrepFace && matchedBrepFace.surfaceType === 'plane' && Array.isArray(matchedBrepFace.normal))
      ? new THREE.Vector3(matchedBrepFace.normal[0], matchedBrepFace.normal[1], matchedBrepFace.normal[2]).normalize()
      : (hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0));
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
    const worldNormal = localNormal.clone().applyMatrix3(normalMatrix).normalize();

    const scaleFactor = _getUniformScaleFromMatrix(hit.object.matrixWorld);

    if (matchedBrepFace && matchedBrepFace.surfaceType === 'cylinder' && matchedBrepFace.cylinder) {
      const cyl = matchedBrepFace.cylinder;
      const worldCenter = new THREE.Vector3(cyl.center[0], cyl.center[1], cyl.center[2]).applyMatrix4(hit.object.matrixWorld);
      const worldAxis = new THREE.Vector3(cyl.axis[0], cyl.axis[1], cyl.axis[2]).transformDirection(hit.object.matrixWorld).normalize();
      const isPartialArc = cyl.isFullCircle === false || (typeof cyl.arcSpanDeg === 'number' && cyl.arcSpanDeg < 300);

      if (isPartialArc) {
        const wRadius = cyl.radius * scaleFactor;
        const wDiam = (cyl.diameter || cyl.radius * 2) * scaleFactor;
        const spanDeg = typeof cyl.arcSpanDeg === 'number' ? cyl.arcSpanDeg : 0;
        const isHoleWall = Boolean(cyl.isHole);
        const isSlotEnd = Boolean(isHoleWall && spanDeg >= 165 && spanDeg <= 195);
        const arcLen = spanDeg > 0 ? wRadius * (spanDeg * Math.PI / 180) : 0;
        return {
          type: 'arc_surface',
          subType: isSlotEnd ? 'slot_arc' : (isHoleWall ? 'concave_arc' : 'convex_arc'),
          point: hit.point,
          normal: worldNormal,
          localNormal,
          center: worldCenter,
          axis: worldAxis,
          radius: wRadius,
          diameter: wDiam,
          depth: (cyl.depth || 0) * scaleFactor,
          arcSpanDeg: cyl.arcSpanDeg,
          arcLength: arcLen,
          isSlotEnd,
          isFullCircle: false,
          isHole: isHoleWall,
          areaMm2: (matchedBrepFace.areaMm2 || 0) * scaleFactor * scaleFactor,
          faceIndex: hit.faceIndex,
          brepFace: matchedBrepFace,
          mesh: hit.object,
          label: isSlotEnd ? 'Slot End Arc' : (isHoleWall ? 'Fillet / Concave Arc' : 'Fillet / Convex Arc')
        };
      }

      return {
        type: 'cylinder',
        subType: cyl.isHole ? 'hole' : 'shaft',
        point: hit.point,
        normal: worldNormal,
        localNormal,
        center: worldCenter,
        axis: worldAxis,
        radius: cyl.radius * scaleFactor,
        diameter: cyl.diameter * scaleFactor,
        depth: (cyl.depth || 0) * scaleFactor,
        arcSpanDeg: typeof cyl.arcSpanDeg === 'number' ? cyl.arcSpanDeg : 360,
        isFullCircle: true,
        isHole: cyl.isHole,
        areaMm2: (matchedBrepFace.areaMm2 || 0) * scaleFactor * scaleFactor,
        faceIndex: hit.faceIndex,
        brepFace: matchedBrepFace,
        mesh: hit.object,
        label: cyl.isHole ? 'Cylindrical Hole' : 'Cylindrical Shaft'
      };
    }

    if (matchedBrepFace && matchedBrepFace.surfaceType === 'cone' && matchedBrepFace.cone) {
      const cn = matchedBrepFace.cone;
      const worldApex = new THREE.Vector3(cn.apex[0], cn.apex[1], cn.apex[2]).applyMatrix4(hit.object.matrixWorld);
      const worldAxis = new THREE.Vector3(cn.axis[0], cn.axis[1], cn.axis[2]).transformDirection(hit.object.matrixWorld).normalize();
      const halfAngleDeg = Number(cn.halfAngleDeg) || 45;
      const includedAngleDeg = halfAngleDeg * 2;
      const radiusMin = Math.max(0, (Number(cn.radiusMin) || 0) * scaleFactor);
      const radiusMax = Math.max(radiusMin, (Number(cn.radiusMax) || 0) * scaleFactor);
      const height = Math.max(0, (Number(cn.height) || 0) * scaleFactor);
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(halfAngleDeg));
      const hMid = tanHalf > 1e-5
        ? (radiusMin + radiusMax) / (2 * tanHalf)
        : height * 0.5;
      const worldCenter = worldApex.clone().addScaledVector(worldAxis, hMid);
      const chamferLeg = Math.max(0, radiusMax - radiusMin);
      const isHole = Boolean(cn.isHole);
      const isCountersink = Boolean(isHole && includedAngleDeg >= 55 && includedAngleDeg <= 135);
      const isChamfer45 = Math.abs(halfAngleDeg - 45) <= 1.5 && height <= radiusMax * 0.6;
      const label = isHole
        ? (isChamfer45 ? 'Hole Chamfer / Countersink' : (isCountersink ? 'Countersink' : 'Internal Cone'))
        : (isChamfer45 ? 'Shaft Chamfer' : 'Conical Taper');
      return {
        type: 'cone_surface',
        subType: isChamfer45 ? 'chamfer_cone' : (isCountersink ? 'countersink' : 'taper'),
        point: hit.point,
        normal: worldNormal,
        localNormal,
        apex: worldApex,
        axis: worldAxis,
        center: worldCenter,
        halfAngleDeg,
        includedAngleDeg,
        radiusMin,
        radiusMax,
        diameterMin: radiusMin * 2,
        diameterMax: radiusMax * 2,
        height,
        chamferLeg,
        isHole,
        isCountersink,
        isChamfer45,
        areaMm2: (matchedBrepFace.areaMm2 || 0) * scaleFactor * scaleFactor,
        faceIndex: hit.faceIndex,
        brepFace: matchedBrepFace,
        mesh: hit.object,
        label
      };
    }

    if (matchedBrepFace && matchedBrepFace.surfaceType === 'sphere' && matchedBrepFace.sphere) {
      const sp = matchedBrepFace.sphere;
      const worldCenter = new THREE.Vector3(sp.center[0], sp.center[1], sp.center[2]).applyMatrix4(hit.object.matrixWorld);
      const radius = (Number(sp.radius) || 0) * scaleFactor;
      const isConcave = Boolean(sp.isConcave);
      return {
        type: 'sphere_surface',
        subType: isConcave ? 'concave_sphere' : 'convex_sphere',
        point: hit.point,
        normal: worldNormal,
        localNormal,
        center: worldCenter,
        radius,
        diameter: radius * 2,
        isConcave,
        areaMm2: (matchedBrepFace.areaMm2 || 0) * scaleFactor * scaleFactor,
        faceIndex: hit.faceIndex,
        brepFace: matchedBrepFace,
        mesh: hit.object,
        label: isConcave ? 'Spherical Corner Fillet' : 'Sphere / Ball End'
      };
    }

    if (matchedBrepFace && matchedBrepFace.surfaceType === 'plane' && matchedBrepFace.chamfer) {
      const ch = matchedBrepFace.chamfer;
      const wPMin = Array.isArray(ch.pMinWidth)
        ? new THREE.Vector3(ch.pMinWidth[0], ch.pMinWidth[1], ch.pMinWidth[2]).applyMatrix4(hit.object.matrixWorld)
        : hit.point.clone();
      const wPMax = Array.isArray(ch.pMaxWidth)
        ? new THREE.Vector3(ch.pMaxWidth[0], ch.pMaxWidth[1], ch.pMaxWidth[2]).applyMatrix4(hit.object.matrixWorld)
        : hit.point.clone();
      const wCenter = Array.isArray(ch.center)
        ? new THREE.Vector3(ch.center[0], ch.center[1], ch.center[2]).applyMatrix4(hit.object.matrixWorld)
        : wPMin.clone().lerp(wPMax, 0.5);
      const wEdgeDir = Array.isArray(ch.edgeDir)
        ? new THREE.Vector3(ch.edgeDir[0], ch.edgeDir[1], ch.edgeDir[2]).transformDirection(hit.object.matrixWorld).normalize()
        : null;
      const wWidthDir = Array.isArray(ch.widthDir)
        ? new THREE.Vector3(ch.widthDir[0], ch.widthDir[1], ch.widthDir[2]).transformDirection(hit.object.matrixWorld).normalize()
        : null;
      const scaledBevel = (Number(ch.bevelWidth) || 0) * scaleFactor;
      const scaledLen = (Number(ch.stripLength) || 0) * scaleFactor;
      const chamferArea = (typeof matchedBrepFace.areaMm2 === 'number' && matchedBrepFace.areaMm2 > 0)
        ? matchedBrepFace.areaMm2 * scaleFactor * scaleFactor
        : scaledBevel * scaledLen;
      return {
        type: 'chamfer_surface',
        subType: 'chamfer',
        point: hit.point,
        normal: worldNormal,
        localNormal,
        areaMm2: chamferArea,
        chamfer: {
          leg1: (Number(ch.leg1) || 0) * scaleFactor,
          leg2: (Number(ch.leg2) || 0) * scaleFactor,
          size: (Number(ch.size) || 0) * scaleFactor,
          bevelWidth: scaledBevel,
          stripLength: scaledLen,
          angleDeg: Number(ch.angleDeg) || 45,
          thetaADeg: Number(ch.thetaADeg) || 45,
          thetaBDeg: Number(ch.thetaBDeg) || 45,
          parentAngleDeg: Number(ch.parentAngleDeg) || 90,
          isSymmetric45: Boolean(ch.isSymmetric45),
          edgeDir: wEdgeDir,
          widthDir: wWidthDir,
          pMinWidth: wPMin,
          pMaxWidth: wPMax,
          center: wCenter
        },
        faceIndex: hit.faceIndex,
        brepFace: matchedBrepFace,
        mesh: hit.object,
        label: 'Planar Chamfer'
      };
    }

    let areaMm2 = 0;
    if (matchedBrepFace && typeof matchedBrepFace.areaMm2 === 'number' && matchedBrepFace.areaMm2 > 0) {
      areaMm2 = matchedBrepFace.areaMm2 * scaleFactor * scaleFactor;
    } else if (options.computeArea === true && hit.face && hit.object && hit.faceIndex !== undefined) {
      areaMm2 = computeCoplanarArea(hit.object, hit.faceIndex, localNormal, hit.point);
    }

    const isFreeform = Boolean(matchedBrepFace && matchedBrepFace.surfaceType === 'freeform');
    return {
      type: 'surface',
      subType: isFreeform ? 'freeform' : 'planar',
      point: hit.point,
      normal: worldNormal,
      localNormal,
      areaMm2,
      faceIndex: hit.faceIndex,
      brepFace: matchedBrepFace,
      mesh: hit.object,
      label: isFreeform ? 'Curved / Freeform Face' : 'Planar Face'
    };
  }

  /**
   * Tests whether a 3D world point is occluded from the camera by an opaque mesh.
   * Uses parallel rays along `-camDir` for OrthographicCamera (never diverging from camera.position),
   * and respects ALL active section clipping planes.
   * @param {THREE.Vector3} point
   */
  function isPointOccluded(point) {
    const mg = _getModelGroup();
    const cam = _getCamera();
    if (!mg || mg.children.length === 0 || !cam || !point) return false;
    if (_isPointClippedBySection(point)) return true;

    /** @type {THREE.Mesh[]} */
    const meshes = [];
    mg.traverse((/** @type {any} */ child) => {
      if (child.isMesh && child.name !== 'solidworks_edges' && child.visible &&
          (!child.material || !child.material.transparent)) {
        meshes.push(child);
      }
    });
    if (meshes.length === 0) return false;

    const modelRadius = _getModelBoundingRadius();

    /** @type {THREE.Raycaster} */
    let ray;
    if (cam.isOrthographicCamera) {
      const camDir = new THREE.Vector3();
      if (typeof cam.getWorldDirection === 'function') {
        cam.getWorldDirection(camDir);
      } else {
        camDir.set(0, 0, -1).applyQuaternion(cam.quaternion || new THREE.Quaternion());
      }
      if (camDir.lengthSq() < 1e-12) camDir.set(0, 0, -1);
      camDir.normalize();

      // Cast parallel ray from point back toward the orthographic camera plane along -camDir
      const toCamDir = camDir.clone().negate();
      const pullback = Math.max(modelRadius * 0.001, 0.02);
      const origin = point.clone().addScaledVector(toCamDir, pullback);
      const maxDist = Math.max(
        Math.abs((cam.far ?? 2000) - (cam.near ?? 0.1)),
        modelRadius * 10,
        1000
      );
      ray = new THREE.Raycaster(origin, toCamDir, 0, maxDist);
    } else {
      const origin = cam.position.clone();
      const dir = point.clone().sub(origin);
      const targetDist = dir.length();
      if (targetDist < 0.05) return false;
      dir.normalize();

      const pullback = Math.min(targetDist * 0.4, Math.max(modelRadius * 0.001, 0.02));
      const camNear = typeof cam.near === 'number' ? cam.near : 0.1;
      const rayFar = Math.max(camNear + 1e-4, targetDist - pullback);
      if (rayFar <= camNear + 1e-4) return false;

      ray = new THREE.Raycaster(origin, dir, camNear, rayFar);
    }

    const hits = ray.intersectObjects(meshes, false);
    if (!hits || hits.length === 0) return false;

    for (let i = 0; i < hits.length; i++) {
      if (!_isPointClippedBySection(hits[i].point)) {
        return true;
      }
    }
    return false;
  }

  // =========================================================================
  // Precision Multi-Priority Snapping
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
    const edgeFeatures = _getModelEdgeFeatures();

    // Wall Thickness probe MUST snap directly to surfaces (never fail on a vertex/edge with no face normal)
    if (isWallThicknessMode) {
      const wallSurface = findSurfaceTarget(e, { computeArea: false });
      if (!wallSurface) return null;
      return wallSurface;
    }

    const rawFilter = String(store.get('measureSnapFilter') || 'auto').toLowerCase();
    const snapFilter = (rawFilter === 'vertex' || rawFilter === 'edge' || rawFilter === 'face') ? rawFilter : 'auto';
    const allowVertex = snapFilter === 'auto' || snapFilter === 'vertex';
    const allowEdge = snapFilter === 'auto' || snapFilter === 'edge';
    const allowFace = snapFilter === 'auto' || snapFilter === 'face';

    // Priority 1: CAD Vertex / Endpoint / Corner / Center (9px in auto, 14px in vertex filter)
    if (allowVertex) {
      let bestVertex = null;
      let bestWorldPt = null;
      let minVertexDist = snapFilter === 'vertex' ? 14 : 9;

      for (let i = 0; i < modelCadVertices.length; i++) {
        const v = modelCadVertices[i];
        if (_isFeatureHidden(v)) continue;
        const worldPt = _transformPointByItem(v.point, v);
        if (!worldPt || _isPointClippedBySection(worldPt)) continue;

        const proj = worldPt.clone().project(cam);
        if (proj.z > 1 || proj.z < -1) continue;
        const px = (proj.x * 0.5 + 0.5) * rect.width + rect.left;
        const py = (-proj.y * 0.5 + 0.5) * rect.height + rect.top;
        const dist = Math.hypot(mouseX - px, mouseY - py);
        if (dist < minVertexDist) {
          const isSolidCenter =
            (v.subType === 'center' && v.feature && v.feature.isHole === false) ||
            (v.subType === 'arc_center' && v.feature && (v.feature.type === 'sphere_surface' || v.feature.isHole === false));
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
      if (snapFilter === 'vertex') return null;
    }

    // Priority 2: CAD Edge, Open Arc Polyline, or Oblique Circle Perimeter
    if (allowEdge) {
      let bestFeature = null;
      let bestEdgeDist = Infinity;
      let bestEdgePoint = null;
      let bestFeatureMesh = null;
      const curveMaxDist = snapFilter === 'edge' ? 14 : 11;
      const lineMaxDist = snapFilter === 'edge' ? 14 : 9;

      for (let i = 0; i < edgeFeatures.length; i++) {
        const feat = edgeFeatures[i];
        if (_isFeatureHidden(feat)) continue;
        const featMat = _getFeatureMatrixWorld(feat);

        if (feat.type === 'circle' || feat.type === 'arc') {
          const isClosed = feat.type === 'circle';
          const rimPts = [];
          if (feat.points && feat.points.length >= (isClosed ? 9 : 6)) {
            const pCount = Math.floor(feat.points.length / 3);
            const step = pCount > 48 ? Math.floor(pCount / 48) : 1;
            for (let k = 0; k < pCount; k += step) {
              const wp = new THREE.Vector3(feat.points[k * 3], feat.points[k * 3 + 1], feat.points[k * 3 + 2]);
              if (featMat) wp.applyMatrix4(featMat);
              rimPts.push(wp);
            }
            if (!isClosed && (pCount - 1) % step !== 0) {
              const lastIdx = pCount - 1;
              const wpLast = new THREE.Vector3(feat.points[lastIdx * 3], feat.points[lastIdx * 3 + 1], feat.points[lastIdx * 3 + 2]);
              if (featMat) wpLast.applyMatrix4(featMat);
              rimPts.push(wpLast);
            }
          } else if (isClosed && feat.center && feat.radius > 0) {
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

          if (rimPts.length < (isClosed ? 3 : 2)) continue;

          let localMinDist = Math.min(bestEdgeDist, curveMaxDist);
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

          const segCount = isClosed ? rimPts.length : rimPts.length - 1;
          for (let k = 0; k < segCount; k++) {
            const kNext = isClosed ? (k + 1) % rimPts.length : k + 1;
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

          if (closestRimPt && localMinDist < Math.min(bestEdgeDist, curveMaxDist) && !isPointOccluded(closestRimPt)) {
            bestEdgeDist = localMinDist;
            bestFeature = feat;
            bestEdgePoint = isClosed
              ? (_transformPointByItem(feat.center, feat) || closestRimPt)
              : closestRimPt;
            bestFeatureMesh = _getFeatureMesh(feat);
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
          if (seg.dist < Math.min(bestEdgeDist, lineMaxDist)) {
            const edgePt = wStart.clone().lerp(wEnd, seg.t);
            if (!_isPointClippedBySection(edgePt) && !isPointOccluded(edgePt)) {
              bestEdgeDist = seg.dist;
              bestFeature = feat;
              bestEdgePoint = edgePt;
              bestFeatureMesh = _getFeatureMesh(feat);
            }
          }
        }
      }

      if (bestFeature) {
        // Smart Narrow-Feature Face Yield: if pointer is >5.5px from a straight line over a specialized CAD face, pick the face
        if (snapFilter === 'auto' && bestFeature.type === 'line' && bestEdgeDist > 5.5) {
          const yieldFace = findSurfaceTarget(e, { computeArea: false });
          if (
            yieldFace &&
            (yieldFace.type === 'chamfer_surface' ||
              yieldFace.type === 'arc_surface' ||
              yieldFace.type === 'cone_surface' ||
              yieldFace.type === 'sphere_surface' ||
              yieldFace.type === 'cylinder')
          ) {
            return yieldFace;
          }
        }

        if (bestFeature.type === 'circle' && !bestFeature.cylinder) {
          const bodies = _getModelBodies();
          const cCenter = new THREE.Vector3(bestFeature.center[0], bestFeature.center[1], bestFeature.center[2]);
          const cRadius = bestFeature.radius;
          for (let b = 0; b < bodies.length; b++) {
            const faces = (bodies[b].data && bodies[b].data.brepFaces) ||
              (bodies[b].mesh && bodies[b].mesh.userData && bodies[b].mesh.userData.brepFaces) || [];
            for (let f = 0; f < faces.length; f++) {
              if (faces[f].surfaceType === 'cylinder' && faces[f].cylinder) {
                const cyl = faces[f].cylinder;
                if (Math.abs(cyl.radius - cRadius) <= Math.max(0.2, cRadius * 0.1)) {
                  const cylC = new THREE.Vector3(cyl.center[0], cyl.center[1], cyl.center[2]);
                  const cylA = new THREE.Vector3(cyl.axis[0], cyl.axis[1], cyl.axis[2]).normalize();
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

        if (bestFeature.type === 'arc') {
          const featMat = _getFeatureMatrixWorld(bestFeature);
          const scaleW = _getUniformScaleFromMatrix(featMat);
          const rW = (Number(bestFeature.radius) || 0) * scaleW;
          const spanDeg = Number(bestFeature.arcSpanDeg) || 0;
          const isHoleArc = Boolean(bestFeature.isConcave || bestFeature.isHole);
          const isSlotEnd = Boolean(bestFeature.isSlotEnd || (isHoleArc && spanDeg >= 165 && spanDeg <= 195));
          return {
            type: 'arc',
            feature: bestFeature,
            point: bestEdgePoint,
            center: Array.isArray(bestFeature.center) ? _transformPointByItem(bestFeature.center, bestFeature) : null,
            normal: Array.isArray(bestFeature.normal) ? _transformDirectionByItem(bestFeature.normal, bestFeature) : null,
            radius: rW,
            diameter: rW * 2,
            arcSpanDeg: spanDeg,
            arcLength: (Number(bestFeature.arcLength) || (rW * spanDeg * Math.PI / 180)) * (bestFeature.arcLength ? scaleW : 1),
            isHole: isHoleArc,
            isConcave: Boolean(bestFeature.isConcave),
            isSlotEnd,
            mesh: bestFeatureMesh
          };
        }

        return {
          type: bestFeature.type,
          feature: bestFeature,
          point: bestEdgePoint,
          mesh: bestFeatureMesh
        };
      }
      if (snapFilter === 'edge') return null;
    }

    // Priority 3: Fallback Surface Raycast (no coplanar BFS on hover)
    if (allowFace) {
      const snapSurface = findSurfaceTarget(e, { computeArea: false });
      if (snapSurface) {
        if (
          snapSurface.type === 'cylinder' ||
          snapSurface.type === 'arc_surface' ||
          snapSurface.type === 'cone_surface' ||
          snapSurface.type === 'sphere_surface' ||
          snapSurface.type === 'chamfer_surface'
        ) {
          return snapSurface;
        }
        return {
          type: 'point',
          subType: 'surface',
          surfaceKind: snapSurface.subType || 'planar',
          point: snapSurface.point.clone(),
          normal: snapSurface.normal,
          localNormal: snapSurface.localNormal,
          areaMm2: snapSurface.areaMm2,
          faceIndex: snapSurface.faceIndex,
          brepFace: snapSurface.brepFace,
          mesh: snapSurface.mesh,
          label: snapSurface.label || 'Planar Face'
        };
      }
    }

    return null;
  }

  // =========================================================================
  // 3D Overlay Drawing Helpers (Engineering Orange + Ortho Scaling)
  // =========================================================================
  function updateHoverEdgeGeometry(feat) {
    const hoverMesh = _ensureHoverEdgeMesh();
    if (!hoverMesh) return;
    if (!feat) {
      hoverMesh.visible = false;
      return;
    }
    const mat = _getFeatureMatrixWorld(feat);
    const pts = [];
    if (feat.points && feat.points.length >= 6) {
      const pCount = feat.points.length / 3;
      for (let i = 0; i < pCount; i++) {
        const p = new THREE.Vector3(feat.points[i * 3], feat.points[i * 3 + 1], feat.points[i * 3 + 2]);
        if (mat) p.applyMatrix4(mat);
        pts.push(p);
      }
      if (feat.type === 'circle' && pts.length > 1) pts.push(pts[0].clone());
    } else if (feat.type === 'line' && feat.start && feat.end) {
      const s = _transformPointByItem(feat.start, feat);
      const e = _transformPointByItem(feat.end, feat);
      if (s && e) pts.push(s, e);
    } else if ((feat.type === 'circle' || feat.type === 'cylinder') && feat.center && feat.radius > 0) {
      const cW = feat.isWorldSpace ? _toVector3(feat.center) : _transformPointByItem(feat.center, feat);
      const nW = feat.isWorldSpace ? _toVector3(feat.normal || feat.axis || [0, 0, 1]).normalize() : _transformDirectionByItem(feat.normal || feat.axis || [0, 0, 1], feat);
      const rW = feat.radius * (feat.isWorldSpace ? 1.0 : _getUniformScaleFromMatrix(mat));
      const uVec = (Math.abs(nW.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(nW).normalize();
      const vVec = new THREE.Vector3().crossVectors(nW, uVec).normalize();
      for (let k = 0; k <= 36; k++) {
        const ang = (k / 36) * Math.PI * 2;
        pts.push(cW.clone().addScaledVector(uVec, Math.cos(ang) * rW).addScaledVector(vVec, Math.sin(ang) * rW));
      }
    }
    if (pts.length < 2) {
      hoverMesh.visible = false;
      return;
    }
    if (hoverMesh.material && hoverMesh.material.color) {
      const isCurveFeat = feat.type === 'circle' || feat.type === 'cylinder' || feat.type === 'arc';
      hoverMesh.material.color.setHex(isCurveFeat ? MEASURE_COLORS.accentHex : MEASURE_COLORS.primaryHex);
    }
    if (hoverMesh.geometry) hoverMesh.geometry.dispose();
    hoverMesh.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    hoverMesh.visible = true;
  }

  /** @param {any} feat @param {number} [colorHex] */
  function drawCircleRing(feat, colorHex = MEASURE_COLORS.primaryHex) {
    const mg = _getMeasureGroup();
    if (!mg || !feat) return null;
    if (!feat.points || feat.points.length < 6) {
      if (feat.center && feat.radius > 0) {
        const mat = _getFeatureMatrixWorld(feat);
        const cW = _transformPointByItem(feat.center, feat);
        const nW = _transformDirectionByItem(feat.normal || [0, 0, 1], feat);
        const rW = feat.radius * _getUniformScaleFromMatrix(mat);
        return draw3DCircleRing(cW, nW, rW, colorHex);
      }
      return null;
    }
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

  /** @param {any} center @param {any} axis @param {number} radius @param {number} [colorHex] */
  function draw3DCircleRing(center, axis, radius, colorHex = MEASURE_COLORS.primaryHex) {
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
      pts.push(c.clone()
        .addScaledVector(u, Math.cos(theta) * radius)
        .addScaledVector(v, Math.sin(theta) * radius));
    }
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 997;
    line.name = 'measure_element';
    mg.add(line);
    return line;
  }

  /** @param {any} center @param {any} axis @param {number} halfLen @param {number} [colorHex] */
  function drawCylinderAxisLine(center, axis, halfLen, colorHex = MEASURE_COLORS.primaryHex) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return null;
    const c = _toVector3(center);
    const a = _toVector3(axis).normalize();
    const worldPerPx = computeWorldPerPixel(cam, c, _getViewportHeight(), _getModelDistance());
    const effectiveHalf = Math.max(halfLen, worldPerPx * 28);
    const p1 = c.clone().addScaledVector(a, -effectiveHalf);
    const p2 = c.clone().addScaledVector(a, effectiveHalf);

    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const mat = new THREE.LineDashedMaterial({
      color: colorHex,
      dashSize: Math.max(worldPerPx * 6, 1e-4),
      gapSize: Math.max(worldPerPx * 4, 1e-4),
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

  /** @param {any} pt @param {number} [colorHex] */
  function drawPointPin(pt, colorHex = MEASURE_COLORS.primaryHex) {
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

    const worldPerPx = computeWorldPerPixel(cam, p, _getViewportHeight(), _getModelDistance());
    const r = Math.max(worldPerPx * 7.5, 1e-4);
    pin.scale.set(r, r, r);

    mg.add(pin);
    _requestRender();
    return pin;
  }

  /**
   * Draw orthogonal ΔX (#e05656), ΔY (#3eb86f), ΔZ (#4a9eed) dashed component triad legs
   * connecting Point 1 -> Point 2 along axes when delta > 1e-2.
   * @param {any} p1 @param {any} p2
   */
  function drawAxisComponentTriad(p1, p2) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return [];
    const v1 = _toVector3(p1);
    const v2 = _toVector3(p2);
    if (!v1 || !v2) return [];

    const dx = Math.abs(v2.x - v1.x);
    const dy = Math.abs(v2.y - v1.y);
    const dz = Math.abs(v2.z - v1.z);
    const mid = v1.clone().add(v2).multiplyScalar(0.5);
    const worldPerPx = computeWorldPerPixel(cam, mid, _getViewportHeight(), _getModelDistance());
    const dashSize = Math.max(worldPerPx * 6, 1e-4);
    const gapSize = Math.max(worldPerPx * 4, 1e-4);

    const pX = new THREE.Vector3(v2.x, v1.y, v1.z);
    const pXY = new THREE.Vector3(v2.x, v2.y, v1.z);
    const legs = [
      { delta: dx, a: v1, b: pX, color: 0xe05656, axis: 'x' },
      { delta: dy, a: pX, b: pXY, color: 0x3eb86f, axis: 'y' },
      { delta: dz, a: pXY, b: v2, color: 0x4a9eed, axis: 'z' }
    ];

    const created = [];
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      if (leg.delta <= 1e-2) continue;
      const geom = new THREE.BufferGeometry().setFromPoints([leg.a, leg.b]);
      const mat = new THREE.LineDashedMaterial({
        color: leg.color,
        dashSize,
        gapSize,
        linewidth: 1,
        transparent: true,
        opacity: 0.72,
        depthTest: false
      });
      const line = new THREE.Line(geom, mat);
      if (typeof line.computeLineDistances === 'function') line.computeLineDistances();
      line.renderOrder = 997;
      line.name = 'measure_element';
      line.userData = { triadAxis: leg.axis };
      mg.add(line);
      created.push(line);
    }
    return created;
  }

  /**
   * Draw a crisp 3D surface normal indicator shaft + arrowhead at a planar face contact point.
   * @param {any} pt @param {any} normal @param {number} [colorHex]
   */
  function drawNormalIndicator(pt, normal, colorHex = MEASURE_COLORS.primaryHex) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return null;
    const p = _toVector3(pt);
    const n = _toVector3(normal);
    if (!p || !n || n.lengthSq() < 1e-12) return null;
    n.normalize();

    const worldPerPx = computeWorldPerPixel(cam, p, _getViewportHeight(), _getModelDistance());
    const len = Math.max(worldPerPx * 32, 1e-3);
    const tip = p.clone().addScaledVector(n, len);
    const headLen = len * 0.28;
    const headW = len * 0.14;

    const u = (Math.abs(n.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(n).normalize();
    const v = new THREE.Vector3().crossVectors(n, u).normalize();
    const back = tip.clone().addScaledVector(n, -headLen);

    const pts = [
      p, tip,
      tip, back.clone().addScaledVector(u, headW),
      tip, back.clone().addScaledVector(u, -headW),
      tip, back.clone().addScaledVector(v, headW),
      tip, back.clone().addScaledVector(v, -headW)
    ];
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      linewidth: 2,
      transparent: true,
      opacity: 0.96,
      depthTest: false
    });
    const indicator = new THREE.LineSegments(geom, mat);
    indicator.renderOrder = 999;
    indicator.name = 'measure_element';
    mg.add(indicator);
    return indicator;
  }

  function drawCADDimensionLine(startPt, endPt, len, label) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return null;
    const vA = _toVector3(startPt);
    const vB = _toVector3(endPt);
    const lineDir = vB.clone().sub(vA);
    const lineLen = lineDir.length();
    if (lineLen < 1e-4) {
      const sprite = _createSafeTextSprite(label || _formatDim(len), vA);
      if (sprite) {
        sprite.position.copy(vA);
        sprite.renderOrder = 1000;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
      return { worldPerPx: computeWorldPerPixel(cam, vA, _getViewportHeight(), _getModelDistance()) };
    }
    lineDir.normalize();

    const camUp = cam ? cam.up : new THREE.Vector3(0, 1, 0);
    let camDir;
    if (cam && cam.isOrthographicCamera) {
      camDir = new THREE.Vector3();
      if (typeof cam.getWorldDirection === 'function') cam.getWorldDirection(camDir);
      else camDir.set(0, 0, -1).applyQuaternion(cam.quaternion || new THREE.Quaternion());
      camDir.negate().normalize();
    } else {
      const camPos = cam ? cam.position : new THREE.Vector3(0, 0, 100);
      camDir = camPos.clone().sub(vA).normalize();
    }

    let normal = new THREE.Vector3().crossVectors(lineDir, camDir).normalize();
    if (normal.lengthSq() < 0.1) normal = camUp.clone().normalize();

    const worldPerPx = computeWorldPerPixel(cam, vA, _getViewportHeight(), _getModelDistance());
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
      color: MEASURE_COLORS.primaryHex,
      linewidth: 2,
      depthTest: false,
      transparent: true,
      opacity: 0.95
    });
    const dimLines = new THREE.LineSegments(lineGeom, lineMat);
    dimLines.renderOrder = 998;
    dimLines.name = 'measure_element';
    dimLines.userData.worldPerPx = worldPerPx;
    mg.add(dimLines);

    const edgeGeom = new THREE.BufferGeometry().setFromPoints([vA, vB]);
    const edgeMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
    const edgeLine = new THREE.Line(edgeGeom, edgeMat);
    edgeLine.renderOrder = 997;
    edgeLine.name = 'measure_element';
    mg.add(edgeLine);

    const mid = dA.clone().add(dB).multiplyScalar(0.5);
    const sprite = _createSafeTextSprite(label || _formatDim(len), mid);
    if (sprite) {
      sprite.position.copy(mid).addScaledVector(offsetVec, 0.22);
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }

    _requestRender();
    return { dimLines, edgeLine, worldPerPx, offsetDist };
  }

  function drawCADCircleAnnotation(centerPt, radius, diameter, axis = null) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return null;
    const c = _toVector3(centerPt);
    const worldPerPx = computeWorldPerPixel(cam, c, _getViewportHeight(), _getModelDistance());
    const crossSize = Math.max(radius * 1.2, worldPerPx * 10);

    let cxVec = new THREE.Vector3(1, 0, 0);
    let cyVec = new THREE.Vector3(0, 1, 0);
    if (axis) {
      const a = _toVector3(axis);
      if (a && a.lengthSq() > 1e-10) {
        a.normalize();
        cxVec = (Math.abs(a.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(a).normalize();
        cyVec = new THREE.Vector3().crossVectors(a, cxVec).normalize();
      }
    }

    const points = [
      c.clone().addScaledVector(cxVec, -crossSize), c.clone().addScaledVector(cxVec, crossSize),
      c.clone().addScaledVector(cyVec, -crossSize), c.clone().addScaledVector(cyVec, crossSize)
    ];

    const camUp = cam ? cam.up.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const camRight = (cam && cam.quaternion)
      ? new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).normalize()
      : new THREE.Vector3(1, 0, 0);
    const camUpScreen = (cam && cam.quaternion)
      ? new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).normalize()
      : camUp;

    const leaderOffset = camUpScreen.clone().add(camRight).normalize()
      .multiplyScalar(Math.max(radius * 1.4, worldPerPx * 22));
    const leaderEnd = c.clone().add(leaderOffset);
    const leaderKnee = leaderEnd.clone().addScaledVector(camRight, worldPerPx * 26);

    points.push(c, leaderEnd, leaderEnd, leaderKnee);

    const geom = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.accentHex, linewidth: 2, depthTest: false });
    const leaderLine = new THREE.LineSegments(geom, mat);
    leaderLine.renderOrder = 998;
    leaderLine.name = 'measure_element';
    leaderLine.userData.worldPerPx = worldPerPx;
    mg.add(leaderLine);

    const sprite = _createSafeTextSprite(_formatCircleDim(diameter, radius), leaderKnee);
    if (sprite) {
      sprite.position.copy(leaderKnee).addScaledVector(camUpScreen, worldPerPx * 12);
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }

    _requestRender();
    return { leaderLine, worldPerPx, leaderEnd, leaderKnee };
  }

  /**
   * Draw an open 3D arc polyline without closing the loop (last -> 0).
   * @param {any} arcFeat
   * @param {number} [colorHex]
   */
  function drawArcCurve(arcFeat, colorHex = MEASURE_COLORS.accentHex) {
    const mg = _getMeasureGroup();
    if (!mg || !arcFeat) return null;
    const pts = [];
    const matWorld = arcFeat.isWorldSpace ? null : _getFeatureMatrixWorld(arcFeat);
    if (arcFeat.points && arcFeat.points.length >= 6) {
      const pCount = Math.floor(arcFeat.points.length / 3);
      for (let i = 0; i < pCount; i++) {
        const p = new THREE.Vector3(arcFeat.points[i * 3], arcFeat.points[i * 3 + 1], arcFeat.points[i * 3 + 2]);
        if (matWorld) p.applyMatrix4(matWorld);
        pts.push(p);
      }
    } else if (arcFeat.center && arcFeat.radius > 0 && (arcFeat.arcSpanDeg || 0) > 0) {
      const c = arcFeat.isWorldSpace ? _toVector3(arcFeat.center) : _transformPointByItem(arcFeat.center, arcFeat);
      const a = arcFeat.isWorldSpace
        ? _toVector3(arcFeat.axis || arcFeat.normal || [0, 0, 1]).normalize()
        : _transformDirectionByItem(arcFeat.axis || arcFeat.normal || [0, 0, 1], arcFeat);
      const r = arcFeat.radius * (arcFeat.isWorldSpace ? 1 : _getUniformScaleFromMatrix(matWorld));
      const spanRad = THREE.MathUtils.degToRad(Math.min(359, Number(arcFeat.arcSpanDeg) || 90));
      const refDir = arcFeat.point
        ? _toVector3(arcFeat.point).sub(c).addScaledVector(a, -_toVector3(arcFeat.point).sub(c).dot(a))
        : (Math.abs(a.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(a);
      if (refDir.lengthSq() < 1e-10) {
        refDir.set(Math.abs(a.x) < 0.8 ? 1 : 0, Math.abs(a.x) < 0.8 ? 0 : 1, 0).cross(a);
      }
      refDir.normalize();
      const vVec = new THREE.Vector3().crossVectors(a, refDir).normalize();
      const segs = Math.max(12, Math.round((arcFeat.arcSpanDeg || 90) / 5));
      for (let i = 0; i <= segs; i++) {
        const ang = -spanRad * 0.5 + (i / segs) * spanRad;
        pts.push(c.clone().addScaledVector(refDir, Math.cos(ang) * r).addScaledVector(vVec, Math.sin(ang) * r));
      }
    }
    if (pts.length < 2) return null;
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 997;
    line.name = 'measure_element';
    mg.add(line);
    return line;
  }

  /**
   * Draw a crisp radius leader line from center to rim point with optional text sprite.
   * @param {THREE.Vector3} centerPt
   * @param {THREE.Vector3} rimPt
   * @param {string} labelText
   * @param {number} [colorHex]
   */
  function drawRadiusLeader(centerPt, rimPt, labelText, colorHex = MEASURE_COLORS.accentHex) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg || !centerPt || !rimPt) return null;
    const c = _toVector3(centerPt);
    const p = _toVector3(rimPt);
    const geom = new THREE.BufferGeometry().setFromPoints([c, p]);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 998;
    line.name = 'measure_element';
    line.userData.isRadiusLeader = true;
    mg.add(line);

    const mid = c.clone().lerp(p, 0.55);
    const sprite = _createSafeTextSprite(labelText, mid);
    if (sprite) {
      const worldPerPx = computeWorldPerPixel(cam, mid, _getViewportHeight(), _getModelDistance());
      const camUpScreen = (cam && cam.quaternion)
        ? new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).normalize()
        : new THREE.Vector3(0, 1, 0);
      sprite.position.copy(mid).addScaledVector(camUpScreen, worldPerPx * 14);
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }
    return { line, sprite };
  }

  /**
   * Draw chamfer bevel width leader line between pMinWidth and pMaxWidth + label sprite.
   */
  function drawChamferBevelLeader(pMin, pMax, normal, labelText, colorHex = MEASURE_COLORS.accentHex) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg || !pMin || !pMax) return null;
    const a = _toVector3(pMin);
    const b = _toVector3(pMax);
    drawPointPin(a, colorHex);
    drawPointPin(b, colorHex);
    const geom = new THREE.BufferGeometry().setFromPoints([a, b]);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 998;
    line.name = 'measure_element';
    mg.add(line);
    const mid = a.clone().lerp(b, 0.5);
    if (normal) drawNormalIndicator(mid, normal, MEASURE_COLORS.primaryHex);
    const sprite = _createSafeTextSprite(labelText, mid);
    if (sprite) {
      const worldPerPx = computeWorldPerPixel(cam, mid, _getViewportHeight(), _getModelDistance());
      const offsetDir = normal ? _toVector3(normal).normalize() : new THREE.Vector3(0, 1, 0);
      sprite.position.copy(mid).addScaledVector(offsetDir, worldPerPx * 24);
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }
    return { line, sprite };
  }

  /**
   * Draw cone axis + top/bottom radius rings + label sprite.
   */
  function drawConeAnnotation(coneSnap, colorHex = MEASURE_COLORS.accentHex) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg || !coneSnap) return null;
    const axis = coneSnap.axis ? _toVector3(coneSnap.axis).normalize() : new THREE.Vector3(0, 0, 1);
    const apex = coneSnap.apex ? _toVector3(coneSnap.apex) : null;
    const center = coneSnap.center ? _toVector3(coneSnap.center) : _toVector3(coneSnap.point);
    const rMax = Number(coneSnap.radiusMax) || 0;
    const rMin = Number(coneSnap.radiusMin) || 0;
    const height = Number(coneSnap.height) || 0;
    const halfDeg = Number(coneSnap.halfAngleDeg) || 45;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(halfDeg));

    drawPointPin(center, colorHex);
    drawCylinderAxisLine(center, axis, Math.max(height * 0.75, rMax * 1.1), colorHex);
    if (apex && tanHalf > 1e-5) {
      const cMax = apex.clone().addScaledVector(axis, rMax / tanHalf);
      const cMin = apex.clone().addScaledVector(axis, rMin / tanHalf);
      if (rMax > 1e-4) draw3DCircleRing(cMax, axis, rMax, colorHex);
      if (rMin > 1e-4) draw3DCircleRing(cMin, axis, rMin, MEASURE_COLORS.primaryHex);
    } else {
      if (rMax > 1e-4) draw3DCircleRing(center.clone().addScaledVector(axis, height * 0.5), axis, rMax, colorHex);
      if (rMin > 1e-4) draw3DCircleRing(center.clone().addScaledVector(axis, -height * 0.5), axis, rMin, MEASURE_COLORS.primaryHex);
    }
    const label = coneSnap.isChamfer45
      ? `C ${_formatDim(coneSnap.chamferLeg)} x 45°`
      : `∠ ${(halfDeg * 2).toFixed(1)}°`;
    const sprite = _createSafeTextSprite(label, center);
    if (sprite) {
      const worldPerPx = computeWorldPerPixel(cam, center, _getViewportHeight(), _getModelDistance());
      sprite.position.copy(center).addScaledVector(axis, Math.max(height * 0.65, worldPerPx * 22));
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }
    return true;
  }

  /**
   * Draw sphere center pin + equatorial ring + radius leader line.
   */
  function drawSphereAnnotation(center, radius, hitPoint, colorHex = MEASURE_COLORS.accentHex) {
    const mg = _getMeasureGroup();
    if (!mg || !center || !(radius > 0)) return null;
    const c = _toVector3(center);
    drawPointPin(c, colorHex);
    const cam = _getCamera();
    const eqAxis = cam && cam.quaternion
      ? new THREE.Vector3(0, 0, 1).applyQuaternion(cam.quaternion).normalize()
      : new THREE.Vector3(0, 1, 0);
    draw3DCircleRing(c, eqAxis, radius, colorHex);
    const rimDir = hitPoint && _toVector3(hitPoint).distanceToSquared(c) > 1e-8
      ? _toVector3(hitPoint).sub(c).normalize()
      : new THREE.Vector3(1, 0, 0);
    const rimPt = c.clone().addScaledVector(rimDir, radius);
    drawRadiusLeader(c, rimPt, `R ${_formatDim(radius)}`, colorHex);
    return true;
  }

  // =========================================================================
  // Zero-GC Reusable Rubberband Line & Live Midpoint Preview Sprite
  // =========================================================================
  function _ensureRubberband() {
    if (!reusableRubberbandLine) {
      reusableRubberbandGeom = new THREE.BufferGeometry();
      reusableRubberbandGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      reusableRubberbandMat = new THREE.LineDashedMaterial({
        color: MEASURE_COLORS.primaryHex,
        dashSize: Math.max(_getModelDistance() * 0.02, 0.5),
        gapSize: Math.max(_getModelDistance() * 0.015, 0.35),
        depthTest: false
      });
      reusableRubberbandLine = new THREE.Line(reusableRubberbandGeom, reusableRubberbandMat);
      reusableRubberbandLine.renderOrder = 998;
      reusableRubberbandLine.name = 'rubberband';
      reusableRubberbandLine.visible = false;
    }
    const mg = _getMeasureGroup();
    if (mg && reusableRubberbandLine.parent !== mg) {
      mg.add(reusableRubberbandLine);
    }
    return reusableRubberbandLine;
  }

  function _ensureLivePreviewSprite(text, anchorPt) {
    const cam = _getCamera();
    const mg = _getMeasureGroup();
    if (!cam || !mg || typeof document === 'undefined' || typeof document.createElement !== 'function') return null;

    if (!livePreviewSprite) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 768;
        canvas.height = 192;
        const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (!ctx || typeof ctx.quadraticCurveTo !== 'function') return null;
        livePreviewCanvas = canvas;
        livePreviewCtx = ctx;
        _drawPillOnCanvas(ctx, 768, 192, text, MEASURE_COLORS.primaryStrokeRgba);
        livePreviewTex = new THREE.CanvasTexture(canvas);
        livePreviewTex.minFilter = THREE.LinearFilter;
        const mat = new THREE.SpriteMaterial({ map: livePreviewTex, depthTest: false, transparent: true });
        livePreviewSprite = new THREE.Sprite(mat);
        livePreviewSprite.name = 'rubberband_label';
        livePreviewSprite.renderOrder = 1001;
        livePreviewSprite.userData = { isScreenScaledSprite: true, pixelHeight: 28, aspect: 4.0 };
        livePreviewLastText = String(text ?? '');
      } catch (_) {
        return null;
      }
    }

    if (livePreviewSprite.parent !== mg) {
      mg.add(livePreviewSprite);
    }

    const str = String(text ?? '');
    if (str !== livePreviewLastText && livePreviewCtx && livePreviewCanvas && livePreviewTex) {
      _drawPillOnCanvas(livePreviewCtx, livePreviewCanvas.width, livePreviewCanvas.height, str, MEASURE_COLORS.primaryStrokeRgba);
      livePreviewTex.needsUpdate = true;
      livePreviewLastText = str;
    }

    const worldPerPx = computeWorldPerPixel(cam, anchorPt, _getViewportHeight(), _getModelDistance());
    const sh = worldPerPx * 28;
    livePreviewSprite.scale.set(sh * 4.0, sh, 1);
    livePreviewSprite.position.copy(anchorPt);
    livePreviewSprite.visible = true;
    return livePreviewSprite;
  }

  function updateRubberband(p1, currentPt, liveText = null) {
    const a = _toVector3(p1);
    const b = _toVector3(currentPt);
    if (!a || !b) return;

    const line = _ensureRubberband();
    const posAttr = /** @type {THREE.BufferAttribute} */ (reusableRubberbandGeom.attributes.position);
    const arr = /** @type {Float32Array} */ (posAttr.array);
    arr[0] = a.x; arr[1] = a.y; arr[2] = a.z;
    arr[3] = b.x; arr[4] = b.y; arr[5] = b.z;
    posAttr.needsUpdate = true;
    reusableRubberbandGeom.computeBoundingSphere();

    const mid = a.clone().add(b).multiplyScalar(0.5);
    const cam = _getCamera();
    const worldPerPx = computeWorldPerPixel(cam, mid, _getViewportHeight(), Math.max(a.distanceTo(b), _getModelDistance()));
    reusableRubberbandMat.dashSize = Math.max(worldPerPx * 8, 1e-4);
    reusableRubberbandMat.gapSize = Math.max(worldPerPx * 5, 1e-4);
    if (typeof line.computeLineDistances === 'function') line.computeLineDistances();
    line.visible = true;

    if (liveText) {
      _ensureLivePreviewSprite(liveText, mid);
    } else if (livePreviewSprite) {
      livePreviewSprite.visible = false;
    }
  }

  function removeRubberband() {
    if (reusableRubberbandLine) {
      reusableRubberbandLine.visible = false;
    }
    if (livePreviewSprite) {
      livePreviewSprite.visible = false;
    }
  }

  // =========================================================================
  // Entity Classification & World-Space Feature Accessors
  // =========================================================================
  function getEntityOriginPoint(entity) {
    if (!entity) return null;
    if ((entity.type === 'point' || entity.subType === 'arc_center' || entity.subType === 'center') && entity.point && entity.type !== 'arc' && entity.type !== 'circle') {
      return entity.point.clone();
    }
    if (entity.type === 'line' && entity.feature) {
      const s = _transformPointByItem(entity.feature.start, entity.feature);
      const e = _transformPointByItem(entity.feature.end, entity.feature);
      return s && e ? s.add(e).multiplyScalar(0.5) : null;
    }
    if ((entity.type === 'circle' || entity.type === 'arc') && entity.feature) {
      return entity.center
        ? _toVector3(entity.center)
        : (entity.feature.center ? _transformPointByItem(entity.feature.center, entity.feature) : (entity.point ? entity.point.clone() : null));
    }
    if (entity.type === 'cylinder' || entity.type === 'arc_surface' || entity.type === 'cone_surface' || entity.type === 'sphere_surface') {
      return entity.center ? _toVector3(entity.center) : (entity.point ? entity.point.clone() : null);
    }
    return entity.point ? entity.point.clone() : null;
  }

  function isHoleEntity(ent) {
    if (!ent) return false;
    if (ent.type === 'circle' || ent.type === 'cylinder') return true;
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
        center, radius, diameter, depth, axis,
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
        center: c, radius: r, diameter: d, depth, axis: a,
        isHole: feat.isHole !== undefined ? feat.isHole : true,
        feature: feat
      };
    }
    return null;
  }

  function isCircularOrAxialEntity(ent) {
    if (!ent) return false;
    if (
      ent.type === 'circle' ||
      ent.type === 'cylinder' ||
      ent.type === 'arc' ||
      ent.type === 'arc_surface' ||
      ent.type === 'cone_surface' ||
      ent.type === 'sphere_surface'
    ) {
      return true;
    }
    if (ent.subType === 'hole' || ent.subType === 'center' || ent.subType === 'arc_center') return true;
    if (ent.feature && (
      ent.feature.type === 'circle' ||
      ent.feature.type === 'cylinder' ||
      ent.feature.type === 'arc' ||
      ent.feature.type === 'arc_surface' ||
      ent.feature.type === 'cone_surface' ||
      ent.feature.type === 'sphere_surface'
    )) {
      return true;
    }
    return false;
  }

  function getCircularOrAxialInfo(ent) {
    if (!ent) return null;
    if (ent.type === 'circle' || ent.type === 'cylinder' || ent.subType === 'center' || ent.subType === 'hole') {
      const h = getHoleInfo(ent);
      if (!h) return null;
      return {
        center: h.center,
        axis: h.axis,
        radius: h.radius,
        diameter: h.diameter,
        depth: h.depth || 0,
        isHole: h.isHole,
        isSphere: false,
        isSlotEnd: false,
        arcSpanDeg: 360,
        kind: ent.type === 'cylinder' ? 'cylinder' : 'circle',
        feature: h.feature
      };
    }
    if (ent.type === 'arc') {
      const feat = ent.feature || {};
      const mat = _getFeatureMatrixWorld(feat);
      const scale = _getUniformScaleFromMatrix(mat);
      const center = ent.center
        ? _toVector3(ent.center)
        : (Array.isArray(feat.center) ? _transformPointByItem(feat.center, feat) : _toVector3(ent.point));
      const axis = ent.normal
        ? _toVector3(ent.normal).normalize()
        : (Array.isArray(feat.normal) ? _transformDirectionByItem(feat.normal, feat) : new THREE.Vector3(0, 0, 1));
      const radius = typeof ent.radius === 'number' ? ent.radius : (Number(feat.radius) || 0) * scale;
      const diameter = typeof ent.diameter === 'number' ? ent.diameter : radius * 2;
      const arcSpanDeg = typeof ent.arcSpanDeg === 'number' ? ent.arcSpanDeg : (Number(feat.arcSpanDeg) || 0);
      const isHole = Boolean(ent.isConcave || feat.isConcave || (ent.isHole !== undefined ? ent.isHole : feat.isHole));
      const isSlotEnd = Boolean(ent.isSlotEnd || feat.isSlotEnd || (isHole && arcSpanDeg >= 165 && arcSpanDeg <= 195));
      const arcLength = typeof ent.arcLength === 'number'
        ? ent.arcLength
        : (Number(feat.arcLength) ? Number(feat.arcLength) * scale : radius * arcSpanDeg * Math.PI / 180);
      return {
        center, axis, radius, diameter, depth: 0,
        arcSpanDeg, arcLength, isHole, isSphere: false, isSlotEnd,
        kind: 'arc', feature: feat
      };
    }
    if (ent.type === 'arc_surface') {
      const radius = Number(ent.radius) || 0;
      const arcSpanDeg = Number(ent.arcSpanDeg) || 0;
      const isHole = Boolean(ent.isHole);
      const isSlotEnd = Boolean(ent.isSlotEnd || (isHole && arcSpanDeg >= 165 && arcSpanDeg <= 195));
      return {
        center: ent.center ? _toVector3(ent.center) : _toVector3(ent.point),
        axis: ent.axis ? _toVector3(ent.axis).normalize() : new THREE.Vector3(0, 0, 1),
        radius,
        diameter: Number(ent.diameter) || radius * 2,
        depth: Number(ent.depth) || 0,
        arcSpanDeg,
        arcLength: Number(ent.arcLength) || (radius * arcSpanDeg * Math.PI / 180),
        isHole,
        isSphere: false,
        isSlotEnd,
        kind: 'arc_surface',
        feature: ent
      };
    }
    if (ent.type === 'cone_surface') {
      const rMax = Number(ent.radiusMax) || Number(ent.radius) || 0;
      return {
        center: ent.center ? _toVector3(ent.center) : _toVector3(ent.point),
        axis: ent.axis ? _toVector3(ent.axis).normalize() : new THREE.Vector3(0, 0, 1),
        radius: rMax,
        diameter: Number(ent.diameterMax) || rMax * 2,
        depth: Number(ent.height) || 0,
        isHole: Boolean(ent.isHole),
        isSphere: false,
        isSlotEnd: false,
        arcSpanDeg: 360,
        kind: 'cone_surface',
        feature: ent
      };
    }
    if (ent.type === 'sphere_surface') {
      const r = Number(ent.radius) || 0;
      return {
        center: ent.center ? _toVector3(ent.center) : _toVector3(ent.point),
        axis: null,
        radius: r,
        diameter: Number(ent.diameter) || r * 2,
        depth: 0,
        isHole: Boolean(ent.isConcave),
        isSphere: true,
        isSlotEnd: false,
        arcSpanDeg: 360,
        kind: 'sphere_surface',
        feature: ent
      };
    }
    if (ent.subType === 'arc_center' && ent.feature) {
      const feat = ent.feature;
      const mat = _getFeatureMatrixWorld(ent);
      const scale = _getUniformScaleFromMatrix(mat);
      const isSphere = feat.type === 'sphere_surface';
      const rRaw = feat.radiusMax || feat.radius || (feat.cylinder ? feat.cylinder.radius : 0);
      const r = (Number(rRaw) || 0) * scale;
      const spanDeg = Number(feat.arcSpanDeg) || (feat.cylinder ? Number(feat.cylinder.arcSpanDeg) : 0) || 0;
      const isHole = Boolean(feat.isHole || feat.isConcave);
      const axisVec = isSphere ? null : _transformDirectionByItem(feat.axis || feat.normal || [0, 0, 1], ent);
      return {
        center: ent.point ? ent.point.clone() : _transformPointByItem(feat.center || [0, 0, 0], ent),
        axis: axisVec,
        radius: r,
        diameter: r * 2,
        depth: (Number(feat.height || feat.depth) || 0) * scale,
        arcSpanDeg: spanDeg,
        isHole,
        isSphere,
        isSlotEnd: Boolean(feat.isSlotEnd || (isHole && spanDeg >= 165 && spanDeg <= 195)),
        kind: feat.type || 'arc_center',
        feature: feat
      };
    }
    return null;
  }

  function isSurfaceTarget(t) {
    return !!(
      t &&
      (t.type === 'surface' || t.type === 'chamfer_surface' || t.subType === 'surface') &&
      t.type !== 'cylinder' &&
      t.type !== 'arc_surface' &&
      t.type !== 'cone_surface' &&
      t.type !== 'sphere_surface'
    );
  }

  function isPurePointTarget(t) {
    return !!(
      t &&
      (t.type === 'point' || t.type === 'corner' || t.type === 'midpoint' || t.type === 'center' || t.subType === 'arc_center') &&
      t.subType !== 'surface' &&
      t.type !== 'surface' &&
      t.type !== 'chamfer_surface' &&
      t.type !== 'cylinder' &&
      t.type !== 'arc_surface' &&
      t.type !== 'cone_surface' &&
      t.type !== 'sphere_surface'
    );
  }

  function isPointTarget(t) {
    return !!(
      t &&
      (t.type === 'point' || t.type === 'corner' || t.type === 'midpoint' || t.type === 'center' || t.subType === 'arc_center' || t.subType === 'surface' || t.type === 'surface' || t.type === 'chamfer_surface') &&
      t.type !== 'cylinder' &&
      t.type !== 'arc_surface' &&
      t.type !== 'cone_surface' &&
      t.type !== 'sphere_surface'
    );
  }

  // =========================================================================
  // Canonical Pin Formatting & Multi-Dimension Pinning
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
        return canonical.depthMm > 0 ? `${base} | D ${_formatDim(canonical.depthMm)}` : base;
      }
      case 'arc':
        return `R ${_formatDim(canonical.radiusMm)} (Ø ${_formatDim(canonical.diameterMm)})`;
      case 'chamfer':
        return canonical.isSymmetric45
          ? `C ${_formatDim(canonical.sizeMm)} x 45°`
          : `${_formatDim(canonical.leg1Mm)} x ${_formatDim(canonical.leg2Mm)} (${Number(canonical.angleDeg).toFixed(1)}°)`;
      case 'cone':
        return canonical.isChamfer45
          ? `C ${_formatDim(canonical.chamferLegMm)} x 45° (${Number(canonical.includedAngleDeg).toFixed(1)}°)`
          : `∠ ${Number(canonical.includedAngleDeg).toFixed(1)}° (Ø${_formatDim(canonical.diameterMaxMm)} / Ø${_formatDim(canonical.diameterMinMm)})`;
      case 'sphere':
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
      if (pin.badgeValueEl) {
        pin.badgeValueEl.textContent = updatedText;
      } else if (pin.badgeEl) {
        pin.badgeEl.innerText = updatedText;
      }
    }
    // Also refresh active unpinned measurement readout in #measure-card on unitChanged
    if (lastActiveMeasurement && lastActiveMeasurement.canonical && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const updatedActive = _formatCanonicalPinText(lastActiveMeasurement.canonical, lastActiveMeasurement.valueText);
      lastActiveMeasurement.valueText = updatedActive;
      currentMeasuredValue = updatedActive;
      store.set('currentMeasuredValue', updatedActive, { silent: true });
      const distEl = document.getElementById('measure-dist');
      if (distEl) distEl.innerText = updatedActive;
      const deltasEl = document.getElementById('measure-deltas');
      if (deltasEl && lastActiveMeasurement.canonical.kind === 'length' && lastActiveMeasurement.points?.length >= 2) {
        const p1 = lastActiveMeasurement.points[0];
        const p2 = lastActiveMeasurement.points[1];
        deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">\u0394X:</span> ${_formatCoord(Math.abs(p2.x - p1.x))} &nbsp;|&nbsp; <span style="color:${MEASURE_COLORS.axisYCss}">\u0394Y:</span> ${_formatCoord(Math.abs(p2.y - p1.y))} &nbsp;|&nbsp; <span style="color:${MEASURE_COLORS.axisZCss}">\u0394Z:</span> ${_formatCoord(Math.abs(p2.z - p1.z))}`;
      }
    }
    _renderPinnedListDom();
    if (isBoundingEnvelopeActive) _rebuildBoundingEnvelope();
    _requestRender();
  }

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

  function _rescaleScreenScaledObjects() {
    const cam = _getCamera();
    if (!cam) return;
    const winH = _getViewportHeight();
    const fallbackDist = _getModelDistance();

    const snapInd = _getSnapIndicator();
    if (snapInd && snapInd.visible) {
      const wpp = computeWorldPerPixel(cam, snapInd.position, winH, fallbackDist);
      const s = Math.max(wpp * 6, 1e-4);
      snapInd.scale.set(s, s, s);
      if (snapInd.userData?.haloMesh && cam.quaternion) {
        snapInd.userData.haloMesh.quaternion.copy(cam.quaternion);
      }
      if (snapInd.userData?.crosshairMesh && cam.quaternion) {
        snapInd.userData.crosshairMesh.quaternion.copy(cam.quaternion);
      }
    }

    const mg = _getMeasureGroup();
    if (mg && typeof mg.traverse === 'function') {
      mg.traverse((/** @type {any} */ obj) => {
        if (!obj || !obj.visible || !obj.userData) return;
        if (obj.userData.isScreenScaled) {
          const wpp = computeWorldPerPixel(cam, obj.position, winH, fallbackDist);
          const r = Math.max(wpp * (obj.userData.screenPixelRadius || 7.5), 1e-4);
          obj.scale.set(r, r, r);
        } else if (obj.userData.isScreenScaledSprite) {
          const wpp = computeWorldPerPixel(cam, obj.position, winH, fallbackDist);
          const sh = wpp * (obj.userData.pixelHeight || 34);
          const asp = obj.userData.aspect || 4.0;
          obj.scale.set(sh * asp, sh, 1);
        }
      });
    }
  }

  function _onControlsChange() {
    updatePinnedBadgePositions();
    _rescaleScreenScaledObjects();
  }

  function _ensureControlsHook() {
    const ctrl = _getControls();
    if (ctrl && typeof ctrl.addEventListener === 'function' && hookedControls !== ctrl) {
      if (controlsListenersCleanup) {
        controlsListenersCleanup();
        controlsListenersCleanup = null;
      }
      ctrl.addEventListener('change', _onControlsChange);
      hookedControls = ctrl;
      controlsChangeHooked = true;
      controlsListenersCleanup = () => {
        ctrl.removeEventListener?.('change', _onControlsChange);
        if (hookedControls === ctrl) hookedControls = null;
        controlsChangeHooked = false;
      };
    }
    if (!resizeListenerCleanup && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', _onControlsChange);
      resizeListenerCleanup = () => {
        window.removeEventListener?.('resize', _onControlsChange);
      };
    }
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
    let containerLeft = rect.left;
    let containerTop = rect.top;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const cont = document.getElementById('canvas-container');
      if (cont && typeof cont.getBoundingClientRect === 'function') {
        const cr = cont.getBoundingClientRect();
        if (cr && cr.width > 0 && cr.height > 0) {
          containerLeft = cr.left;
          containerTop = cr.top;
        }
      }
    }
    const offsetLeft = rect.left - containerLeft;
    const offsetTop = rect.top - containerTop;

    for (let i = 0; i < pinnedMeasurements.length; i++) {
      const pin = pinnedMeasurements[i];
      if (!pin.anchorPoint) continue;
      let x = 0, y = 0, visible = false;
      if (cam) {
        const proj = pin.anchorPoint.clone().project(cam);
        x = (proj.x * 0.5 + 0.5) * rect.width + offsetLeft;
        y = (-proj.y * 0.5 + 0.5) * rect.height + offsetTop;
        visible = proj.z >= -1 && proj.z <= 1 && x >= -40 && x <= rect.width + 40 && y >= -40 && y <= rect.height + 40;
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

    listEl.innerHTML = pinnedMeasurements.map((pin) => `
      <div class="measure-pin-item" data-pin-id="${escapeHtml(pin.id)}">
        <button type="button" class="measure-pin-focus-btn measure-pin-meta" data-pin-id="${escapeHtml(pin.id)}" title="Zoom to dimension">
          <span class="measure-pin-title">${escapeHtml(pin.title || 'Dimension')}</span>
          <span class="measure-pin-value">${escapeHtml(pin.valueText || '')}</span>
        </button>
        <button type="button" class="measure-pin-remove" data-pin-id="${escapeHtml(pin.id)}" title="Remove pin" aria-label="Remove pin">&times;</button>
      </div>
    `).join('');

    if (typeof listEl.querySelectorAll === 'function') {
      listEl.querySelectorAll('.measure-pin-focus-btn').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const id = btn.getAttribute('data-pin-id');
          if (id) focusPinnedMeasurement(id);
        });
      });
      listEl.querySelectorAll('.measure-pin-remove').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const id = btn.getAttribute('data-pin-id');
          if (id) removePinnedMeasurement(id);
        });
      });
    }
  }

  function _isLightThemeActive() {
    if (store.get('theme') === 'light') return true;
    if (typeof document === 'undefined') return false;
    const docEl = document.documentElement;
    if (docEl && typeof docEl.getAttribute === 'function' && docEl.getAttribute('data-theme') === 'light') {
      return true;
    }
    if (document.body && document.body.classList && typeof document.body.classList.contains === 'function' &&
        document.body.classList.contains('theme-light')) {
      return true;
    }
    return false;
  }

  function _createPinBadgeElement(pin) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || typeof document.createElement !== 'function') return null;
    const container = document.getElementById('canvas-container');
    if (!container || typeof container.appendChild !== 'function') return null;
    const badge = document.createElement('div');
    badge.className = 'measure-pin-badge';
    badge.setAttribute('data-pin-id', pin.id);
    if (badge.style) {
      badge.style.position = 'absolute';
      badge.style.pointerEvents = 'auto';
      badge.style.transform = 'translate(-50%, -120%)';
    }

    const labelText = pin.valueText || pin.title || '';
    if (typeof badge.appendChild === 'function') {
      const valueSpan = document.createElement('span');
      valueSpan.className = 'measure-pin-badge-val';
      valueSpan.textContent = labelText;
      badge.appendChild(valueSpan);
      pin.badgeValueEl = valueSpan;

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'measure-pin-badge-close';
      closeBtn.title = 'Remove pinned dimension';
      closeBtn.textContent = '\u00d7';
      if (typeof closeBtn.addEventListener === 'function') {
        closeBtn.addEventListener('pointerdown', (ev) => ev?.stopPropagation?.());
        closeBtn.addEventListener('pointerup', (ev) => ev?.stopPropagation?.());
        closeBtn.addEventListener('click', (ev) => {
          ev?.stopPropagation?.();
          removePinnedMeasurement(pin.id);
        });
      }
      badge.appendChild(closeBtn);
    } else {
      badge.innerText = labelText;
    }

    if (typeof badge.addEventListener === 'function') {
      badge.addEventListener('pointerdown', (ev) => ev?.stopPropagation?.());
      badge.addEventListener('pointerup', (ev) => ev?.stopPropagation?.());
      badge.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        const txt = pin.valueText || '';
        if (txt) {
          const sentIpc = _postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: txt });
          if (!sentIpc && typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(txt).catch(() => {});
          }
          _showToast(`Copied pinned dimension: ${txt}`);
        }
      });
    }

    container.appendChild(badge);
    return badge;
  }

  function pinMeasurement(customData) {
    const src = customData || lastActiveMeasurement;
    if (!src) return null;

    const points = Array.isArray(src.points) ? src.points.map(_toVector3).filter(Boolean) : [];
    let anchor = _toVector3(src.anchorPoint);
    if (!anchor) {
      if (points.length >= 2) anchor = points[0].clone().add(points[1]).multiplyScalar(0.5);
      else if (points.length === 1) anchor = points[0].clone();
      else anchor = new THREE.Vector3();
    }

    const id = `pin-${++pinCounter}`;
    const colorHex = src.color !== undefined ? src.color : MEASURE_COLORS.accentHex;
    const canonical = src.canonical
      ? Object.assign({}, src.canonical)
      : (typeof src.distanceMm === 'number'
        ? { kind: 'length', distanceMm: src.distanceMm, prefix: src.prefix || '' }
        : null);

    const valueText = src.valueText ||
      (canonical ? _formatCanonicalPinText(canonical, '') : currentMeasuredValue || '');
    const title = src.title || 'Pinned Dimension';

    const pinGroup = new THREE.Group();
    pinGroup.name = `pinned_measure_${id}`;
    pinGroup.userData = { pinId: id };

    const cam = _getCamera();
    const worldPerPx = computeWorldPerPixel(cam, anchor, _getViewportHeight(), _getModelDistance());
    const pinRadius = Math.max(worldPerPx * 6.5, 1e-4);

    const sharedGeom = _getSharedPinSphereGeom();
    for (let i = 0; i < points.length; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
      const marker = new THREE.Mesh(sharedGeom, mat);
      marker.position.copy(points[i]);
      marker.scale.set(pinRadius, pinRadius, pinRadius);
      marker.renderOrder = 999;
      marker.userData = { isScreenScaled: true, screenPixelRadius: 6.5 };
      pinGroup.add(marker);
    }

    if (points.length >= 2) {
      const lineGeom = new THREE.BufferGeometry().setFromPoints(points);
      const lineMat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
      const line = new THREE.Line(lineGeom, lineMat);
      line.renderOrder = 998;
      pinGroup.add(line);
    }

    // No redundant 3D Sprite on pinned measurements; interactive DOM .measure-pin-badge owns the label cleanly.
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
    const idx = pinnedMeasurements.findIndex((p) => p.id === id);
    if (idx === -1) return false;
    const pin = pinnedMeasurements[idx];
    if (pin.group && pin.group.parent) pin.group.parent.remove(pin.group);
    _disposeObject3D(pin.group);
    if (pin.badgeEl && pin.badgeEl.parentNode) pin.badgeEl.parentNode.removeChild(pin.badgeEl);
    pinnedMeasurements.splice(idx, 1);
    _renderPinnedListDom();
    _requestRender();
    return true;
  }

  function clearPinnedMeasurements() {
    for (let i = 0; i < pinnedMeasurements.length; i++) {
      const pin = pinnedMeasurements[i];
      if (pin.group && pin.group.parent) pin.group.parent.remove(pin.group);
      _disposeObject3D(pin.group);
      if (pin.badgeEl && pin.badgeEl.parentNode) pin.badgeEl.parentNode.removeChild(pin.badgeEl);
    }
    pinnedMeasurements = [];
    // Also scrub any stray/orphaned DOM pin badges
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      const badges = document.querySelectorAll('.measure-pin-badge');
      for (let i = 0; i < badges.length; i++) {
        if (badges[i] && badges[i].parentNode) {
          badges[i].parentNode.removeChild(badges[i]);
        }
      }
    }
    _renderPinnedListDom();
    _requestRender();
  }

  function getPinnedMeasurements() {
    return pinnedMeasurements.map((p) => ({
      id: p.id,
      type: p.type,
      title: p.title,
      valueText: p.valueText,
      distanceMm: p.distanceMm,
      canonical: p.canonical ? Object.assign({}, p.canonical) : null,
      points: p.points.map((pt) => pt.clone()),
      anchorPoint: p.anchorPoint.clone(),
      color: p.color,
      screenPos: p.screenPos ? Object.assign({}, p.screenPos) : null
    }));
  }

  /**
   * Export all pinned dimensions as a CSV or Markdown table string and copy via host-first IPC.
   * @param {'csv' | 'markdown'} [format='markdown']
   * @returns {string}
   */
  function exportPinnedDimensions(format = 'markdown') {
    const normalized = String(format || 'markdown').toLowerCase() === 'csv' ? 'csv' : 'markdown';
    const unit = _getActiveUnit();
    const meta = getUnitMeta(unit);

    const escapeCsv = (val) => {
      const str = String(val ?? '');
      return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };

    let output = '';
    if (normalized === 'csv') {
      const rows = [`ID,Title,Value,Type,Distance_${meta.label},AnchorX_${meta.label},AnchorY_${meta.label},AnchorZ_${meta.label}`];
      for (let i = 0; i < pinnedMeasurements.length; i++) {
        const p = pinnedMeasurements[i];
        const distVal = typeof p.distanceMm === 'number' && Number.isFinite(p.distanceMm)
          ? (p.distanceMm * meta.factor).toFixed(meta.decimals)
          : '';
        const a = p.anchorPoint || new THREE.Vector3();
        rows.push([
          escapeCsv(p.id),
          escapeCsv(p.title || 'Dimension'),
          escapeCsv(p.valueText || ''),
          escapeCsv(p.type || 'distance'),
          escapeCsv(distVal),
          (a.x * meta.factor).toFixed(meta.decimals),
          (a.y * meta.factor).toFixed(meta.decimals),
          (a.z * meta.factor).toFixed(meta.decimals)
        ].join(','));
      }
      output = rows.join('\n');
    } else {
      const rows = [
        `| ID | Title | Value | Type | Anchor (${meta.label}) |`,
        '| --- | --- | --- | --- | --- |'
      ];
      for (let i = 0; i < pinnedMeasurements.length; i++) {
        const p = pinnedMeasurements[i];
        const a = p.anchorPoint || new THREE.Vector3();
        const anchorStr = `(${(a.x * meta.factor).toFixed(meta.decimals)}, ${(a.y * meta.factor).toFixed(meta.decimals)}, ${(a.z * meta.factor).toFixed(meta.decimals)})`;
        const safeTitle = String(p.title || 'Dimension').replace(/\|/g, '\\|');
        const safeValue = String(p.valueText || '').replace(/\|/g, '\\|');
        rows.push(`| ${p.id} | ${safeTitle} | ${safeValue} | ${p.type || 'distance'} | ${anchorStr} |`);
      }
      output = rows.join('\n');
    }

    if (pinnedMeasurements.length > 0) {
      if (normalized === 'csv') {
        const sentSave = _postHost({ type: 'SAVE_FILE', action: 'SAVE_FILE', format: 'csv', fileName: 'dimensions.csv', content: output });
        if (!sentSave) {
          _postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: output });
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(output).catch(() => {});
          }
        }
      } else {
        const sentIpc = _postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: output });
        if (!sentIpc && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(output).catch(() => {});
        }
      }
      _showToast(`Exported ${pinnedMeasurements.length} pinned dimension(s) (${normalized.toUpperCase()})`);
    } else {
      _showToast('No pinned dimensions to export');
    }

    return output;
  }

  /**
   * Tween camera smoothly to focus on a pinned dimension by ID.
   * @param {string} pinId
   * @returns {boolean}
   */
  function focusPinnedMeasurement(pinId) {
    const pin = pinnedMeasurements.find((p) => p.id === pinId);
    if (!pin) return false;

    const box = new THREE.Box3();
    for (let i = 0; i < pin.points.length; i++) {
      box.expandByPoint(pin.points[i]);
    }
    if (pin.anchorPoint) box.expandByPoint(pin.anchorPoint);
    if (box.isEmpty()) return false;

    const center = pin.anchorPoint ? pin.anchorPoint.clone() : box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 6);
    box.expandByScalar(span * 0.65);

    const cam = _getCamera();
    const controls = _getControls();
    if (cam) {
      const viewDir = (controls && controls.target)
        ? cam.position.clone().sub(controls.target)
        : new THREE.Vector3(1, 0.85, 1);
      if (viewDir.lengthSq() < 1e-6) viewDir.set(1, 0.85, 1);
      viewDir.normalize();

      const dist = (deps.cameraFraming && typeof deps.cameraFraming.computeSafeCameraDistance === 'function')
        ? deps.cameraFraming.computeSafeCameraDistance(box, 1.55)
        : Math.max(span * 2.6, _getModelDistance() * 0.35, 14);
      const targetPos = center.clone().addScaledVector(viewDir, dist);

      if (deps.cameraFraming && typeof deps.cameraFraming.tweenCamera === 'function') {
        deps.cameraFraming.tweenCamera(targetPos, center, cam.up.clone(), 300);
      } else {
        cam.position.copy(targetPos);
        if (controls && controls.target) {
          controls.target.copy(center);
          if (typeof controls.update === 'function') controls.update();
        } else if (typeof cam.lookAt === 'function') {
          cam.lookAt(center);
        }
      }
    }

    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.measure-pin-item').forEach((el) => {
        el.classList.toggle('active', el.getAttribute('data-pin-id') === pinId);
      });
    }
    _requestRender();
    return true;
  }

  // =========================================================================
  // BVH Helpers, Wall Thickness & Minimum Body Clearance
  // =========================================================================
  function _ensureGeometryBVH(mesh) {
    if (!mesh || !mesh.geometry) return null;
    const geom = /** @type {any} */ (mesh.geometry);
    if (geom.boundsTree) return geom.boundsTree;
    try {
      geom.boundsTree = new MeshBVH(geom);
      return geom.boundsTree;
    } catch (_) {
      return null;
    }
  }

  function _collectCandidateMeshes(targetMesh) {
    if (targetMesh) return [targetMesh];
    const mg = _getModelGroup();
    /** @type {THREE.Mesh[]} */
    const meshes = [];
    if (mg && typeof mg.traverse === 'function') {
      mg.traverse((/** @type {any} */ child) => {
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
      const btnAngle = document.getElementById('btn-measure-angle') || document.getElementById('btn-measure-angle3pt');
      const btnArc = document.getElementById('btn-measure-arc');
      if (btnWall) btnWall.classList.toggle('active', isWallThicknessMode);
      if (btnClear) btnClear.classList.toggle('active', isClearanceMode);
      if (btnAngle) btnAngle.classList.toggle('active', isThreePointAngleMode);
      if (btnArc) btnArc.classList.toggle('active', isArcRadiusMode);
    }
  }

  /** @returns {'wall' | 'clearance' | 'angle' | 'arc' | null} */
  function getActiveSubMode() {
    if (isWallThicknessMode) return 'wall';
    if (isClearanceMode) return 'clearance';
    if (isThreePointAngleMode) return 'angle';
    if (isArcRadiusMode) return 'arc';
    return null;
  }

  function exitSubMode() {
    _resetSubModes(null);
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      if (titleEl) titleEl.innerText = 'Smart Measure';
      if (distEl) distEl.innerText = 'Select Point, Edge, or Hole';
    }
    return null;
  }

  function toggleWallThicknessMode(enable) {
    isWallThicknessMode = (enable !== undefined) ? Boolean(enable) : !isWallThicknessMode;
    if (isWallThicknessMode) {
      _resetSubModes('wall');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const titleEl = document.getElementById('measure-card-title');
        const distEl = document.getElementById('measure-dist');
        if (titleEl) titleEl.innerText = 'Wall Thickness Probe';
        if (distEl) distEl.innerText = 'Click any surface to probe thickness';
      }
    } else {
      exitSubMode();
    }
    return isWallThicknessMode;
  }

  function measureWallThickness(hitPoint, faceNormal, targetMesh = null) {
    const entry = _toVector3(hitPoint);
    const nVec = _toVector3(faceNormal);
    if (!entry || !nVec || nVec.lengthSq() < 1e-12) return null;

    // Delegate to shared WallThickness v2 5-ray opposing-normal probe when available
    if (deps.wallThicknessEngine && typeof deps.wallThicknessEngine.probeWallThicknessRay === 'function' && targetMesh) {
      const wtProbe = deps.wallThicknessEngine.probeWallThicknessRay(entry, nVec, targetMesh);
      if (wtProbe && wtProbe.hit && typeof wtProbe.thicknessMm === 'number' && wtProbe.thicknessMm > 0) {
        return {
          thicknessMm: wtProbe.thicknessMm,
          entryPoint: entry.clone(),
          exitPoint: wtProbe.exitPoint ? wtProbe.exitPoint.clone() : entry.clone().addScaledVector(nVec.clone().normalize(), -wtProbe.thicknessMm),
          mesh: targetMesh
        };
      }
    }

    const normal = nVec.clone().normalize();
    const inwardDir = normal.clone().negate();
    const meshes = _collectCandidateMeshes(targetMesh);
    if (meshes.length === 0) return null;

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
        const mat = /** @type {any} */ (mesh.material);
        const origSide = mat ? mat.side : THREE.FrontSide;
        if (mat) mat.side = THREE.DoubleSide;
        const hits = raycaster.intersectObject(mesh, false);
        if (mat) mat.side = origSide;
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
      drawPointPin(entry, MEASURE_COLORS.accentHex);
      drawPointPin(bestExitPoint, MEASURE_COLORS.accentHex);
      drawCADDimensionLine(entry, bestExitPoint, bestDist, `Wall: ${_formatDim(bestDist)}`);
    }

    const valueText = `Wall: ${_formatDim(bestDist)}`;
    currentMeasuredValue = valueText;
    store.set('currentMeasuredValue', valueText, { silent: true });
    lastActiveMeasurement = {
      type: 'wall-thickness',
      title: 'Wall Thickness',
      valueText,
      distanceMm: bestDist,
      canonical: { kind: 'length', distanceMm: bestDist, prefix: 'Wall' },
      points: [entry.clone(), bestExitPoint.clone()],
      anchorPoint: entry.clone().add(bestExitPoint).multiplyScalar(0.5),
      color: MEASURE_COLORS.accentHex
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = 'Wall Thickness';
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
    isClearanceMode = (enable !== undefined) ? Boolean(enable) : !isClearanceMode;
    clearanceSelectedMeshes = [];
    if (isClearanceMode) {
      const visBodies = _getModelBodies().filter((b) => b && !b.isHidden && (!b.mesh || b.mesh.visible !== false));
      if (visBodies.length < 2) {
        _showToast('Min Clearance requires 2+ visible bodies');
      }
      _resetSubModes('clearance');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const titleEl = document.getElementById('measure-card-title');
        const distEl = document.getElementById('measure-dist');
        if (titleEl) titleEl.innerText = 'Min Body Clearance';
        if (distEl) distEl.innerText = 'Click 1st body/mesh';
      }
    } else {
      exitSubMode();
    }
    return isClearanceMode;
  }

  function _sampleWorldSurfacePoints(mesh, maxSamples = 2500) {
    const geom = mesh.geometry;
    const pos = geom && geom.attributes ? geom.attributes.position : null;
    if (!pos || pos.count === 0) return [];

    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    /** @type {THREE.Vector3[]} */
    const pts = [];
    const seen = new Set();

    const pushUnique = (/** @type {THREE.Vector3} */ v) => {
      const k = `${Math.round(v.x * 1e3)}_${Math.round(v.y * 1e3)}_${Math.round(v.z * 1e3)}`;
      if (!seen.has(k)) {
        seen.add(k);
        pts.push(v);
      }
    };

    const vStride = Math.max(1, Math.floor(pos.count / maxSamples));
    for (let i = 0; i < pos.count; i += vStride) {
      pushUnique(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
    }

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
        const cp = bvhB.closestPointToPoint(vertsA[i].clone().applyMatrix4(invB), target);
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
        const cp = bvhA.closestPointToPoint(vertsB[i].clone().applyMatrix4(invA), target);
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
        drawPointPin(bestPointA, MEASURE_COLORS.secondaryHex);
        drawPointPin(bestPointB, MEASURE_COLORS.secondaryHex);
      }
      const mid = bestPointA.clone().add(bestPointB).multiplyScalar(0.5);
      const worldPerPx = computeWorldPerPixel(cam, mid, _getViewportHeight(), Math.max(bestDist, _getModelDistance()));
      const geom = new THREE.BufferGeometry().setFromPoints([bestPointA, bestPointB]);
      const mat = new THREE.LineDashedMaterial({
        color: MEASURE_COLORS.secondaryHex,
        dashSize: Math.max(worldPerPx * 8, 1e-4),
        gapSize: Math.max(worldPerPx * 5, 1e-4),
        linewidth: 2,
        depthTest: false
      });
      const clearanceLine = new THREE.Line(geom, mat);
      if (typeof clearanceLine.computeLineDistances === 'function') clearanceLine.computeLineDistances();
      clearanceLine.renderOrder = 999;
      clearanceLine.name = 'measure_element';
      mg.add(clearanceLine);

      const sprite = _createSafeTextSprite(`Clearance: ${_formatDim(bestDist)}`, mid);
      if (sprite) {
        sprite.position.copy(mid);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `Clearance: ${_formatDim(bestDist)}`;
    currentMeasuredValue = valueText;
    store.set('currentMeasuredValue', valueText, { silent: true });
    lastActiveMeasurement = {
      type: 'min-clearance',
      title: 'Min Clearance',
      valueText,
      distanceMm: bestDist,
      canonical: { kind: 'length', distanceMm: bestDist, prefix: 'Clearance' },
      points: [bestPointA.clone(), bestPointB.clone()],
      anchorPoint: bestPointA.clone().add(bestPointB).multiplyScalar(0.5),
      color: MEASURE_COLORS.secondaryHex
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = 'Min Body Clearance';
      if (distEl) distEl.innerText = _formatDim(bestDist);
      if (deltasEl) deltasEl.innerText = `${meshA.name || 'Body A'} <-> ${meshB.name || 'Body B'}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return { distanceMm: bestDist, pointA: bestPointA, pointB: bestPointB };
  }

  // =========================================================================
  // Pro Inspection Tool 1: 3-Point Angle Measurement
  // =========================================================================
  function toggleThreePointAngleMode(enable) {
    isThreePointAngleMode = (enable !== undefined) ? Boolean(enable) : !isThreePointAngleMode;
    threePointBuffer = [];
    if (isThreePointAngleMode) {
      _resetSubModes('angle3pt');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const titleEl = document.getElementById('measure-card-title');
        const distEl = document.getElementById('measure-dist');
        if (titleEl) titleEl.innerText = '3-Point Angle';
        if (distEl) distEl.innerText = 'Click Point 1 (Leg A)';
      }
    } else {
      exitSubMode();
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
      drawPointPin(A, MEASURE_COLORS.primaryHex);
      drawPointPin(B, MEASURE_COLORS.accentHex);
      drawPointPin(C, MEASURE_COLORS.secondaryHex);

      const legsGeom = new THREE.BufferGeometry().setFromPoints([A, B, B, C]);
      const legsMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
      const legsLine = new THREE.LineSegments(legsGeom, legsMat);
      legsLine.renderOrder = 998;
      legsLine.name = 'measure_element';
      mg.add(legsLine);

      const arcRadius = Math.min(len1, len2) * 0.35;
      const planeNormal = new THREE.Vector3().crossVectors(u1, u2);
      const arcPts = [];
      const bisector = u1.clone().add(u2);
      if (bisector.lengthSq() < 1e-8) {
        bisector.set(-u1.y, u1.x, u1.z);
        if (bisector.lengthSq() < 1e-8) bisector.set(0, 1, 0);
      }
      bisector.normalize();
      let midArcPt = B.clone().addScaledVector(bisector, arcRadius);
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
        const arcMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.accentHex, linewidth: 2, depthTest: false });
        const arcLine = new THREE.Line(arcGeom, arcMat);
        arcLine.renderOrder = 999;
        arcLine.name = 'measure_element';
        mg.add(arcLine);

        // Translucent 3D arc sector fill
        const sectorPositions = [];
        for (let i = 0; i < arcPts.length - 1; i++) {
          sectorPositions.push(
            B.x, B.y, B.z,
            arcPts[i].x, arcPts[i].y, arcPts[i].z,
            arcPts[i + 1].x, arcPts[i + 1].y, arcPts[i + 1].z
          );
        }
        if (sectorPositions.length >= 9) {
          const sectorGeom = new THREE.BufferGeometry();
          sectorGeom.setAttribute('position', new THREE.Float32BufferAttribute(sectorPositions, 3));
          const sectorMat = new THREE.MeshBasicMaterial({
            color: MEASURE_COLORS.accentHex,
            transparent: true,
            opacity: 0.18,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false
          });
          const sectorMesh = new THREE.Mesh(sectorGeom, sectorMat);
          sectorMesh.renderOrder = 997;
          sectorMesh.name = 'measure_element';
          mg.add(sectorMesh);
        }
      }

      const sprite = _createSafeTextSprite(`∠ ${angleDeg.toFixed(2)}°`, midArcPt);
      if (sprite) {
        sprite.position.copy(midArcPt);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `∠ ${angleDeg.toFixed(2)}°`;
    currentMeasuredValue = valueText;
    store.set('currentMeasuredValue', valueText, { silent: true });
    lastActiveMeasurement = {
      type: 'three-point-angle',
      title: '3-Point Angle',
      valueText,
      distanceMm: null,
      canonical: { kind: 'angle', angleDeg },
      points: [A.clone(), B.clone(), C.clone()],
      anchorPoint: B.clone(),
      color: MEASURE_COLORS.accentHex
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = '3-Point Angle';
      if (distEl) distEl.innerText = `${angleDeg.toFixed(2)}°`;
      if (deltasEl) deltasEl.innerText = `Supplement: ${supplementDeg.toFixed(2)}° | Legs: ${_formatDim(len1)}, ${_formatDim(len2)}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return { angleDeg, angleRad, supplementDeg, leg1Mm: len1, leg2Mm: len2, vertex: B.clone() };
  }

  // =========================================================================
  // Pro Inspection Tool 2: Partial Arc / Fillet Radius (3-Point Circumcircle)
  // =========================================================================
  function toggleArcRadiusMode(enable) {
    isArcRadiusMode = (enable !== undefined) ? Boolean(enable) : !isArcRadiusMode;
    arcPointBuffer = [];
    if (isArcRadiusMode) {
      _resetSubModes('arc3pt');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const titleEl = document.getElementById('measure-card-title');
        const distEl = document.getElementById('measure-dist');
        if (titleEl) titleEl.innerText = 'Partial Arc / Fillet Radius';
        if (distEl) distEl.innerText = 'Click Point 1 on arc';
      }
    } else {
      exitSubMode();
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
      _showToast('Points are collinear - select 3 non-collinear points on the arc');
      return null;
    }

    const term1 = new THREE.Vector3().crossVectors(abCross, a).multiplyScalar(b.lengthSq());
    const term2 = new THREE.Vector3().crossVectors(b, abCross).multiplyScalar(a.lengthSq());
    const offset = term1.add(term2).divideScalar(2.0 * crossLenSq);

    const center = A.clone().add(offset);
    const radiusMm = offset.length();
    const diameterMm = radiusMm * 2.0;
    const normal = abCross.clone().normalize();

    const u = A.clone().sub(center).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    const angleOf = (/** @type {THREE.Vector3} */ pt) => {
      const rel = pt.clone().sub(center);
      let ang = Math.atan2(rel.dot(v), rel.dot(u));
      if (ang < 0) ang += Math.PI * 2;
      return ang;
    };
    const angB = angleOf(B);
    const angC = angleOf(C);
    const sweepRad = (angB <= angC) ? angC : (Math.PI * 2 - angC);
    const sweepDir = (angB <= angC) ? 1 : -1;
    const arcAngleDeg = THREE.MathUtils.radToDeg(sweepRad);
    const arcLengthMm = radiusMm * sweepRad;

    const mg = _getMeasureGroup();
    if (mg) {
      clearMeasurement(false);
      drawPointPin(A, MEASURE_COLORS.primaryHex);
      drawPointPin(B, MEASURE_COLORS.primaryHex);
      drawPointPin(C, MEASURE_COLORS.primaryHex);
      drawPointPin(center, MEASURE_COLORS.accentHex);

      const segs = 36;
      const arcPts = [];
      for (let i = 0; i <= segs; i++) {
        const theta = sweepDir * (i / segs) * sweepRad;
        arcPts.push(center.clone().addScaledVector(u, Math.cos(theta) * radiusMm).addScaledVector(v, Math.sin(theta) * radiusMm));
      }
      const arcGeom = new THREE.BufferGeometry().setFromPoints(arcPts);
      const arcMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.accentHex, linewidth: 2, depthTest: false });
      const arcLine = new THREE.Line(arcGeom, arcMat);
      arcLine.renderOrder = 998;
      arcLine.name = 'measure_element';
      mg.add(arcLine);

      const worldPerPx = computeWorldPerPixel(_getCamera(), B, _getViewportHeight(), Math.max(radiusMm, _getModelDistance()));
      const radGeom = new THREE.BufferGeometry().setFromPoints([center, B]);
      const radMat = new THREE.LineDashedMaterial({
        color: MEASURE_COLORS.primaryHex,
        dashSize: Math.max(worldPerPx * 6, 1e-4),
        gapSize: Math.max(worldPerPx * 4, 1e-4),
        depthTest: false
      });
      const radLine = new THREE.Line(radGeom, radMat);
      if (typeof radLine.computeLineDistances === 'function') radLine.computeLineDistances();
      radLine.renderOrder = 998;
      radLine.name = 'measure_element';
      mg.add(radLine);

      const sprite = _createSafeTextSprite(`R ${_formatDim(radiusMm)} (Ø ${_formatDim(diameterMm)})`, B);
      if (sprite) {
        sprite.position.copy(B);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `R ${_formatDim(radiusMm)} (Ø ${_formatDim(diameterMm)})`;
    currentMeasuredValue = valueText;
    store.set('currentMeasuredValue', valueText, { silent: true });
    lastActiveMeasurement = {
      type: 'partial-arc',
      title: 'Partial Arc / Fillet',
      valueText,
      distanceMm: radiusMm,
      canonical: { kind: 'arc', radiusMm, diameterMm, arcAngleDeg, arcLengthMm },
      points: [center.clone(), B.clone()],
      anchorPoint: B.clone(),
      color: MEASURE_COLORS.accentHex
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = 'Partial Arc / Fillet Radius';
      if (distEl) distEl.innerText = `R ${_formatDim(radiusMm)}`;
      if (deltasEl) deltasEl.innerText = `Diameter: Ø ${_formatDim(diameterMm)} | Sweep: ${arcAngleDeg.toFixed(1)}° | Arc: ${_formatDim(arcLengthMm)}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return { radiusMm, diameterMm, center, normal, arcAngleDeg, arcLengthMm };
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
      modelGrp.traverse((/** @type {any} */ child) => {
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
        color: MEASURE_COLORS.primaryHex,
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

      const lblX = _createSafeTextSprite(`X: ${_formatDim(size.x)}`, new THREE.Vector3(center.x, box.min.y, box.max.z));
      if (lblX) { lblX.position.set(center.x, box.min.y, box.max.z); lblX.renderOrder = 1000; boundingEnvelopeGroup.add(lblX); }
      const lblY = _createSafeTextSprite(`Y: ${_formatDim(size.y)}`, new THREE.Vector3(box.max.x, center.y, box.max.z));
      if (lblY) { lblY.position.set(box.max.x, center.y, box.max.z); lblY.renderOrder = 1000; boundingEnvelopeGroup.add(lblY); }
      const lblZ = _createSafeTextSprite(`Z: ${_formatDim(size.z)}`, new THREE.Vector3(box.max.x, box.min.y, center.z));
      if (lblZ) { lblZ.position.set(box.max.x, box.min.y, center.z); lblZ.renderOrder = 1000; boundingEnvelopeGroup.add(lblZ); }

      mg.add(boundingEnvelopeGroup);
    }

    return boundingEnvelopeBounds;
  }

  function toggleBoundingEnvelope(enable) {
    isBoundingEnvelopeActive = (enable !== undefined) ? Boolean(enable) : !isBoundingEnvelopeActive;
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

  function getBoundingEnvelopeBounds() {
    return boundingEnvelopeBounds ? Object.assign({}, boundingEnvelopeBounds) : null;
  }

  // =========================================================================
  // Unified Click Dispatcher
  // =========================================================================
  function _isChainableEntity(s) {
    return !!(s && (s.type === 'line' || s.type === 'arc' || s.type === 'circle'));
  }

  function _getChainEntityKey(s) {
    if (!s) return '';
    if (s.type === 'line' && s.feature) {
      const a = _transformPointByItem(s.feature.start, s.feature);
      const b = _transformPointByItem(s.feature.end, s.feature);
      if (a && b) {
        const ka = `${Math.round(a.x * 100)}_${Math.round(a.y * 100)}_${Math.round(a.z * 100)}`;
        const kb = `${Math.round(b.x * 100)}_${Math.round(b.y * 100)}_${Math.round(b.z * 100)}`;
        return ka < kb ? `line:${ka}|${kb}` : `line:${kb}|${ka}`;
      }
    }
    if ((s.type === 'arc' || s.type === 'circle') && s.feature) {
      const info = getCircularOrAxialInfo(s);
      if (info && info.center) {
        return `${s.type}:${Math.round(info.center.x * 100)}_${Math.round(info.center.y * 100)}_${Math.round(info.center.z * 100)}:${Math.round(info.radius * 100)}:${Math.round((info.arcSpanDeg || 360) * 10)}`;
      }
    }
    return '';
  }

  function _getChainSegmentLengthAndEndpoints(s) {
    if (!s) return { lengthMm: 0, start: null, end: null, isClosed: false };
    if (s.type === 'line' && s.feature) {
      const a = _transformPointByItem(s.feature.start, s.feature);
      const b = _transformPointByItem(s.feature.end, s.feature);
      return { lengthMm: a && b ? a.distanceTo(b) : 0, start: a, end: b, isClosed: false };
    }
    if (s.type === 'arc') {
      const info = getCircularOrAxialInfo(s);
      const feat = s.feature || {};
      const mat = _getFeatureMatrixWorld(feat);
      const scale = _getUniformScaleFromMatrix(mat);
      const len = feat.arcLength
        ? Number(feat.arcLength) * scale
        : (info ? info.radius * (info.arcSpanDeg * Math.PI / 180) : 0);
      const st = Array.isArray(feat.start) ? _transformPointByItem(feat.start, feat) : null;
      const en = Array.isArray(feat.end) ? _transformPointByItem(feat.end, feat) : null;
      return { lengthMm: len, start: st, end: en, isClosed: false };
    }
    if (s.type === 'circle') {
      const info = getCircularOrAxialInfo(s);
      const len = info ? Math.PI * 2 * info.radius : 0;
      return { lengthMm: len, start: null, end: null, isClosed: true };
    }
    return { lengthMm: 0, start: null, end: null, isClosed: false };
  }

  function handleUnifiedClick(snap, opts = {}) {
    if (!snap) return;
    const shiftKey = Boolean(opts && opts.shiftKey);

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

    if (isClearanceMode) {
      const targetMesh = snap.mesh || _getFeatureMesh(snap);
      if (!targetMesh) return;
      if (clearanceSelectedMeshes.length === 0) {
        clearMeasurement(false);
        clearanceSelectedMeshes.push(targetMesh);
        if (snap.point) drawPointPin(snap.point, MEASURE_COLORS.secondaryHex);
        const distEl = typeof document !== 'undefined' && document.getElementById('measure-dist');
        if (distEl) distEl.innerText = 'Click 2nd body/mesh';
        _requestRender();
        return;
      }
      if (targetMesh !== clearanceSelectedMeshes[0]) {
        const mA = clearanceSelectedMeshes[0];
        clearanceSelectedMeshes = [];
        measureMinClearance(mA, targetMesh);
      }
      return;
    }

    if (isThreePointAngleMode) {
      const pt = getEntityOriginPoint(snap) || snap.point;
      if (!pt) return;
      if (threePointBuffer.length === 0) clearMeasurement(false);
      threePointBuffer.push(pt.clone());
      drawPointPin(pt, threePointBuffer.length === 2 ? MEASURE_COLORS.accentHex : MEASURE_COLORS.primaryHex);
      const angleMg = _getMeasureGroup();
      if (threePointBuffer.length === 2 && angleMg) {
        const legGeom = new THREE.BufferGeometry().setFromPoints([threePointBuffer[0], threePointBuffer[1]]);
        const legMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
        const legLine = new THREE.Line(legGeom, legMat);
        legLine.renderOrder = 998;
        legLine.name = 'measure_element';
        angleMg.add(legLine);
      }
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
      _requestRender();
      return;
    }

    if (isArcRadiusMode) {
      const pt = getEntityOriginPoint(snap) || snap.point;
      if (!pt) return;
      if (arcPointBuffer.length === 0) clearMeasurement(false);
      arcPointBuffer.push(pt.clone());
      drawPointPin(pt, MEASURE_COLORS.primaryHex);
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
      _requestRender();
      return;
    }

    const card = typeof document !== 'undefined' ? document.getElementById('measure-card') : null;
    const distEl = typeof document !== 'undefined' ? document.getElementById('measure-dist') : null;
    const deltasEl = typeof document !== 'undefined' ? document.getElementById('measure-deltas') : null;
    const extraEl = typeof document !== 'undefined' ? document.getElementById('measure-extra') : null;
    const angleEl = typeof document !== 'undefined' ? document.getElementById('measure-angle') : null;
    const titleEl = typeof document !== 'undefined' ? document.getElementById('measure-card-title') : null;

    if (card) card.style.display = 'flex';
    const mg = _getMeasureGroup();
    const cam = _getCamera();

    // Shift + Click Multi-Edge / Arc Chain Cumulative Length
    if (shiftKey && _isChainableEntity(snap)) {
      const nextChain = chainEntities.slice();
      if (nextChain.length === 0 && selectedCadEntities.length === 1 && _isChainableEntity(selectedCadEntities[0])) {
        nextChain.push(selectedCadEntities[0]);
      }
      const snapKey = _getChainEntityKey(snap);
      const alreadyAdded = nextChain.some((ent) =>
        (ent.feature && snap.feature && ent.feature === snap.feature) ||
        (snapKey && _getChainEntityKey(ent) === snapKey)
      );
      if (!alreadyAdded) nextChain.push(snap);

      _clearActiveMeasurementInternal(false, false, { keepChain: true });
      chainEntities = nextChain;
      selectedCadEntities = [];
      store.set('selectedCadEntities', [], { silent: true });

      let totalLenMm = 0;
      let lineCount = 0;
      let arcCount = 0;
      let openCount = 0;
      /** @type {Map<string, number>} */
      const vertexDeg = new Map();
      /** @type {THREE.Vector3[]} */
      const allPts = [];

      const qKey = (p) => `${Math.round(p.x * 10)}_${Math.round(p.y * 10)}_${Math.round(p.z * 10)}`;

      for (let i = 0; i < chainEntities.length; i++) {
        const seg = chainEntities[i];
        const segInfo = _getChainSegmentLengthAndEndpoints(seg);
        totalLenMm += segInfo.lengthMm;
        if (seg.type === 'line') {
          lineCount++;
          if (segInfo.start && segInfo.end && mg) {
            const geom = new THREE.BufferGeometry().setFromPoints([segInfo.start, segInfo.end]);
            const mat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
            const lineMesh = new THREE.Line(geom, mat);
            lineMesh.renderOrder = 997;
            lineMesh.name = 'measure_element';
            mg.add(lineMesh);
            drawPointPin(segInfo.start, MEASURE_COLORS.primaryHex);
            drawPointPin(segInfo.end, MEASURE_COLORS.primaryHex);
          }
        } else if (seg.type === 'arc') {
          arcCount++;
          const info = getCircularOrAxialInfo(seg);
          drawArcCurve(seg.feature || seg, MEASURE_COLORS.accentHex);
          if (info && info.center) drawPointPin(info.center, MEASURE_COLORS.accentHex);
        } else if (seg.type === 'circle') {
          arcCount++;
          const info = getCircularOrAxialInfo(seg);
          if (seg.feature) {
            const ring = drawCircleRing(seg.feature, MEASURE_COLORS.accentHex);
            if (!ring && info && info.radius > 0) draw3DCircleRing(info.center, info.axis, info.radius, MEASURE_COLORS.accentHex);
          } else if (info && info.radius > 0) {
            draw3DCircleRing(info.center, info.axis, info.radius, MEASURE_COLORS.accentHex);
          }
        }
        if (!segInfo.isClosed && segInfo.start && segInfo.end) {
          openCount++;
          const ka = qKey(segInfo.start);
          const kb = qKey(segInfo.end);
          vertexDeg.set(ka, (vertexDeg.get(ka) || 0) + 1);
          vertexDeg.set(kb, (vertexDeg.get(kb) || 0) + 1);
          allPts.push(segInfo.start.clone(), segInfo.end.clone());
        } else if (seg.point) {
          allPts.push(_toVector3(seg.point));
        }
      }

      let isClosedLoop = false;
      if (openCount >= 2 && vertexDeg.size > 0) {
        isClosedLoop = true;
        for (const deg of vertexDeg.values()) {
          if (deg < 2 || deg % 2 !== 0) {
            isClosedLoop = false;
            break;
          }
        }
      } else if (openCount === 0 && chainEntities.length === 1 && chainEntities[0].type === 'circle') {
        isClosedLoop = true;
      }

      const chainTitle = isClosedLoop ? 'Closed Perimeter Chain' : 'Chain Length (Multi-Edge)';
      const valTxt = `Total: ${_formatDim(totalLenMm)}`;
      if (titleEl) titleEl.innerText = chainTitle;
      if (distEl) distEl.innerText = valTxt;
      if (deltasEl) {
        deltasEl.innerHTML = `${chainEntities.length} segment${chainEntities.length === 1 ? '' : 's'} (${lineCount} line${lineCount === 1 ? '' : 's'}, ${arcCount} arc${arcCount === 1 ? '' : 's'})`;
      }
      if (extraEl) {
        extraEl.innerHTML = 'Hold Shift + Click more edges to accumulate length; Click normally to reset';
        extraEl.style.display = 'block';
      }
      if (angleEl) angleEl.style.display = 'none';

      currentMeasuredValue = valTxt;
      store.set('currentMeasuredValue', valTxt, { silent: true });
      const anchor = allPts.length > 0
        ? allPts.reduce((acc, p) => acc.add(p), new THREE.Vector3()).multiplyScalar(1 / allPts.length)
        : new THREE.Vector3();
      lastActiveMeasurement = {
        type: 'chain',
        title: chainTitle,
        valueText: valTxt,
        distanceMm: totalLenMm,
        canonical: { kind: 'length', distanceMm: totalLenMm, prefix: 'Chain' },
        points: allPts.slice(0, 2),
        anchorPoint: anchor
      };
      _requestRender();
      return;
    }

    // Normal (non-shift) click clears any active multi-edge chain
    chainEntities = [];

    // First-Click Single-Entity Inspection
    if (selectedCadEntities.length === 0) {
      clearMeasurement(false);
      selectedCadEntities.push(snap);
      store.set('selectedCadEntities', selectedCadEntities, { silent: true });

      if (snap.type === 'line' && snap.feature) {
        const feat = snap.feature;
        const wStart = _transformPointByItem(feat.start, feat);
        const wEnd = _transformPointByItem(feat.end, feat);
        const edgeLen = wStart.distanceTo(wEnd);
        drawCADDimensionLine(wStart, wEnd, edgeLen);

        const dx = Math.abs(wEnd.x - wStart.x);
        const dy = Math.abs(wEnd.y - wStart.y);
        const dz = Math.abs(wEnd.z - wStart.z);

        if (titleEl) titleEl.innerText = 'Straight Edge';
        if (distEl) distEl.innerText = _formatDim(edgeLen);
        if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:${MEASURE_COLORS.axisYCss}">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:${MEASURE_COLORS.axisZCss}">ΔZ:</span> ${_formatCoord(dz)}`;
        if (extraEl) {
          extraEl.innerHTML = `<span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Point, Edge, Hole, or Face (Shift+Click to chain)</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        const valTxt = _formatDim(edgeLen);
        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
        lastActiveMeasurement = {
          type: 'line',
          title: 'Straight Edge',
          valueText: valTxt,
          distanceMm: edgeLen,
          canonical: { kind: 'length', distanceMm: edgeLen, prefix: '' },
          points: [wStart.clone(), wEnd.clone()],
          anchorPoint: wStart.clone().add(wEnd).multiplyScalar(0.5)
        };
      } else if (snap.type === 'arc' || snap.type === 'arc_surface') {
        const info = getCircularOrAxialInfo(snap);
        const rad = info ? info.radius : (Number(snap.radius) || 0);
        const diam = rad * 2;
        const sweep = info ? info.arcSpanDeg : (Number(snap.arcSpanDeg) || 0);
        const arcLen = info ? info.arcLength : (rad * sweep * Math.PI / 180);
        const center = info && info.center ? info.center : _toVector3(snap.point);
        const isHoleArc = info ? info.isHole : Boolean(snap.isHole);
        const isSlotEnd = info ? info.isSlotEnd : Boolean(snap.isSlotEnd || (isHoleArc && sweep >= 165 && sweep <= 195));
        const defaultTitle = isSlotEnd
          ? 'Slot End Arc'
          : (isHoleArc ? 'Internal Fillet Radius' : 'External Round / Arc');
        const kind = snap.label || defaultTitle;
        const valTxt = `R ${_formatDim(rad)} (Ø ${_formatDim(diam)})`;

        drawArcCurve(snap.feature && snap.feature.points ? snap.feature : snap, MEASURE_COLORS.accentHex);
        drawPointPin(center, MEASURE_COLORS.accentHex);
        const featMid = snap.feature && Array.isArray(snap.feature.midpoint)
          ? _transformPointByItem(snap.feature.midpoint, snap.feature)
          : (snap.point ? _toVector3(snap.point) : center.clone().add(new THREE.Vector3(rad, 0, 0)));
        const rimDir = featMid.clone().sub(center);
        const rimPt = rimDir.lengthSq() > 1e-10
          ? center.clone().addScaledVector(rimDir.normalize(), rad)
          : center.clone().add(new THREE.Vector3(rad, 0, 0));
        drawRadiusLeader(center, rimPt, `R ${_formatDim(rad)}`, MEASURE_COLORS.accentHex);

        if (titleEl) titleEl.innerText = kind;
        if (distEl) distEl.innerText = valTxt;
        if (deltasEl) {
          deltasEl.innerHTML = `Sweep: <strong>${Math.round(sweep)}&deg;</strong> &nbsp;|&nbsp; Arc Len: <strong>${_formatDim(arcLen)}</strong>`;
        }
        if (extraEl) {
          extraEl.innerHTML = `Center: (${_formatCoord(center.x)}, ${_formatCoord(center.y)}, ${_formatCoord(center.z)})<br><span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Arc, Hole, Edge, or Face for Pitch / Min / Max</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
        lastActiveMeasurement = {
          type: 'arc',
          title: kind,
          valueText: valTxt,
          distanceMm: rad,
          canonical: { kind: 'arc', radiusMm: rad, diameterMm: diam, arcLengthMm: arcLen, arcSpanDeg: sweep },
          points: [center.clone(), rimPt.clone()],
          anchorPoint: center.clone()
        };
      } else if (snap.type === 'chamfer_surface' && snap.chamfer) {
        const ch = snap.chamfer;
        const valTxt = ch.isSymmetric45
          ? `C ${_formatDim(ch.size)} x 45°`
          : `${_formatDim(ch.leg1)} x ${_formatDim(ch.leg2)} (${Number(ch.angleDeg).toFixed(1)}°)`;
        const areaVal = Number(snap.areaMm2) || (ch.bevelWidth * ch.stripLength) || 0;
        drawChamferBevelLeader(ch.pMinWidth, ch.pMaxWidth, snap.normal, valTxt, MEASURE_COLORS.accentHex);

        if (titleEl) titleEl.innerText = 'Planar Chamfer';
        if (distEl) distEl.innerText = valTxt;
        if (deltasEl) {
          deltasEl.innerHTML = `Bevel Width: <strong>${_formatDim(ch.bevelWidth)}</strong> &nbsp;|&nbsp; Length: <strong>${_formatDim(ch.stripLength)}</strong>`;
        }
        if (extraEl) {
          extraEl.innerHTML = `Corner Angle: <strong>${Number(ch.parentAngleDeg).toFixed(1)}&deg;</strong> &nbsp;|&nbsp; Area: <strong>${_formatArea(areaVal)}</strong><br><span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Face for Dihedral Angle or Distance</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
        lastActiveMeasurement = {
          type: 'chamfer',
          title: 'Planar Chamfer',
          valueText: valTxt,
          distanceMm: ch.size,
          canonical: {
            kind: 'chamfer',
            sizeMm: ch.size,
            leg1Mm: ch.leg1,
            leg2Mm: ch.leg2,
            bevelWidthMm: ch.bevelWidth,
            angleDeg: ch.angleDeg,
            isSymmetric45: Boolean(ch.isSymmetric45)
          },
          points: [
            ch.pMinWidth ? _toVector3(ch.pMinWidth) : snap.point.clone(),
            ch.pMaxWidth ? _toVector3(ch.pMaxWidth) : snap.point.clone()
          ],
          anchorPoint: ch.center ? _toVector3(ch.center) : snap.point.clone()
        };
      } else if (snap.type === 'cone_surface') {
        const halfDeg = Number(snap.halfAngleDeg) || 45;
        const incDeg = Number(snap.includedAngleDeg) || halfDeg * 2;
        const rMax = Number(snap.radiusMax) || 0;
        const rMin = Number(snap.radiusMin) || 0;
        const dMax = Number(snap.diameterMax) || rMax * 2;
        const dMin = Number(snap.diameterMin) || rMin * 2;
        const height = Number(snap.height) || 0;
        const chamferLeg = typeof snap.chamferLeg === 'number' ? snap.chamferLeg : Math.max(0, rMax - rMin);
        const isHole = Boolean(snap.isHole);
        const isChamfer45 = Boolean(snap.isChamfer45);
        const isCountersink = Boolean(snap.isCountersink);
        const kind = isHole
          ? (isChamfer45 ? 'Hole Chamfer / Countersink' : (isCountersink ? 'Countersink' : 'Internal Cone'))
          : (isChamfer45 ? 'Shaft Chamfer' : 'Conical Taper');
        const valTxt = isChamfer45
          ? `C ${_formatDim(chamferLeg)} x 45° (${incDeg.toFixed(1)}°)`
          : `∠ ${incDeg.toFixed(1)}° (Half: ${halfDeg.toFixed(1)}°)`;
        const center = snap.center ? _toVector3(snap.center) : _toVector3(snap.point);

        drawConeAnnotation(snap, MEASURE_COLORS.accentHex);

        if (titleEl) titleEl.innerText = kind;
        if (distEl) distEl.innerText = valTxt;
        if (deltasEl) {
          deltasEl.innerHTML = `Ø Max: <strong>${_formatDim(dMax)}</strong> &nbsp;|&nbsp; Ø Min: <strong>${_formatDim(dMin)}</strong> &nbsp;|&nbsp; Depth: <strong>${_formatDim(height)}</strong>`;
        }
        if (extraEl) {
          extraEl.innerHTML = `Radial Leg C: <strong>${_formatDim(chamferLeg)}</strong> &nbsp;|&nbsp; Center: (${_formatCoord(center.x)}, ${_formatCoord(center.y)}, ${_formatCoord(center.z)})`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
        lastActiveMeasurement = {
          type: 'cone',
          title: kind,
          valueText: valTxt,
          distanceMm: height,
          canonical: {
            kind: 'cone',
            includedAngleDeg: incDeg,
            halfAngleDeg: halfDeg,
            diameterMaxMm: dMax,
            diameterMinMm: dMin,
            heightMm: height,
            chamferLegMm: chamferLeg,
            isChamfer45
          },
          points: [center.clone()],
          anchorPoint: center.clone()
        };
      } else if (snap.type === 'sphere_surface') {
        const r = Number(snap.radius) || 0;
        const d = Number(snap.diameter) || r * 2;
        const isConcave = Boolean(snap.isConcave);
        const center = snap.center ? _toVector3(snap.center) : _toVector3(snap.point);
        const kind = isConcave ? 'Spherical Corner Fillet' : 'Sphere / Ball End';
        const valTxt = `R ${_formatDim(r)} (Ø ${_formatDim(d)})`;

        drawSphereAnnotation(center, r, snap.point, MEASURE_COLORS.accentHex);

        if (titleEl) titleEl.innerText = kind;
        if (distEl) distEl.innerText = valTxt;
        if (deltasEl) {
          deltasEl.innerHTML = `Center: (${_formatCoord(center.x)}, ${_formatCoord(center.y)}, ${_formatCoord(center.z)})`;
        }
        if (extraEl) {
          extraEl.innerHTML = `<span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Sphere, Hole, Edge, or Face for Center / Min / Max</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
        lastActiveMeasurement = {
          type: 'sphere',
          title: kind,
          valueText: valTxt,
          distanceMm: r,
          canonical: { kind: 'sphere', radiusMm: r, diameterMm: d },
          points: [center.clone()],
          anchorPoint: center.clone()
        };
      } else if (isHoleEntity(snap)) {
        const hInfo = getHoleInfo(snap);
        drawPointPin(hInfo.center, MEASURE_COLORS.accentHex);
        drawCADCircleAnnotation(hInfo.center, hInfo.radius, hInfo.diameter, hInfo.axis);
        if (snap.type === 'circle' && snap.feature) {
          const ring = drawCircleRing(snap.feature, MEASURE_COLORS.accentHex);
          if (!ring && hInfo.radius > 0) draw3DCircleRing(hInfo.center, hInfo.axis, hInfo.radius, MEASURE_COLORS.accentHex);
        } else if (hInfo.radius > 0) {
          draw3DCircleRing(hInfo.center, hInfo.axis, hInfo.radius, MEASURE_COLORS.accentHex);
        }
        drawCylinderAxisLine(hInfo.center, hInfo.axis, Math.max(hInfo.depth * 0.6, hInfo.radius * 1.5), MEASURE_COLORS.accentHex);

        const kind = hInfo.isHole ? 'Cylindrical Hole' : 'Cylindrical Shaft';
        const depthStr = hInfo.depth > 0 ? ` &nbsp;|&nbsp; Depth: <strong>${_formatDim(hInfo.depth)}</strong>` : '';
        if (titleEl) titleEl.innerText = kind;
        if (distEl) distEl.innerText = `Ø ${_formatDim(hInfo.diameter)}`;
        if (deltasEl) deltasEl.innerHTML = `Radius (R): <strong>${_formatDim(hInfo.radius)}</strong>${depthStr}`;
        if (extraEl) {
          extraEl.innerHTML = `Center: (${_formatCoord(hInfo.center.x)}, ${_formatCoord(hInfo.center.y)}, ${_formatCoord(hInfo.center.z)})<br><span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Hole, Edge, or Face for dual dimension</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        const valTxt = _formatCircleDim(hInfo.diameter, hInfo.radius);
        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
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
        drawPointPin(snap.point, MEASURE_COLORS.primaryHex);

        if (isSurfaceTarget(snap)) {
          const isFreeform = Boolean(
            (snap.brepFace && snap.brepFace.surfaceType === 'freeform') ||
            snap.surfaceKind === 'freeform' ||
            snap.subType === 'freeform'
          );
          if (!isFreeform && !(snap.areaMm2 > 0) && snap.mesh && snap.faceIndex !== undefined) {
            const locNorm = snap.localNormal || snap.normal;
            snap.areaMm2 = computeCoplanarArea(snap.mesh, snap.faceIndex, locNorm, snap.point);
          }

          const n = snap.normal ? snap.normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
          drawNormalIndicator(snap.point, n, MEASURE_COLORS.primaryHex);
          let orient = '';
          const upAxisKey = String(store.get('effectiveUpAxis') || 'Y').toUpperCase();
          const upSign = store.get('upAxisFlipped') ? -1 : 1;
          if (Math.abs(n.z) > 0.85) {
            if (upAxisKey === 'Z') orient = n.z * upSign > 0 ? 'Top (+Z)' : 'Bottom (-Z)';
            else orient = n.z > 0 ? 'Front (+Z)' : 'Back (-Z)';
          } else if (Math.abs(n.y) > 0.85) {
            if (upAxisKey === 'Y') orient = n.y * upSign > 0 ? 'Top (+Y)' : 'Bottom (-Y)';
            else orient = n.y > 0 ? 'Front (+Y)' : 'Back (-Y)';
          } else if (Math.abs(n.x) > 0.85) {
            if (upAxisKey === 'X') orient = n.x * upSign > 0 ? 'Top (+X)' : 'Bottom (-X)';
            else orient = n.x > 0 ? 'Right (+X)' : 'Left (-X)';
          } else {
            orient = `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;
          }

          const areaVal = snap.areaMm2 || 0;
          const areaStr = areaVal > 0.01 ? _formatArea(areaVal) : (isFreeform ? 'Curved / Freeform Surface' : 'Solid Face');
          const faceBadgeText = areaVal > 0.01 ? `Area: ${_formatArea(areaVal)}` : (isFreeform ? 'Freeform Face' : `Face (${orient})`);

          const faceSprite = _createSafeTextSprite(faceBadgeText, snap.point);
          if (faceSprite && mg) {
            const worldPerPx = computeWorldPerPixel(cam, snap.point, _getViewportHeight(), _getModelDistance());
            faceSprite.position.copy(snap.point).addScaledVector(n, worldPerPx * 26);
            faceSprite.renderOrder = 1000;
            faceSprite.name = 'measure_element';
            mg.add(faceSprite);
          }

          if (titleEl) titleEl.innerText = isFreeform ? 'Curved / Freeform Surface' : 'Planar Face Selected';
          if (distEl) distEl.innerText = areaVal > 0.01 ? `Area: ${areaStr}` : (isFreeform ? 'Curved / Freeform Surface' : 'Planar Surface');
          if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.primaryCss}">Orientation:</span> <strong>${orient}</strong> &nbsp;|&nbsp; <span style="color:${MEASURE_COLORS.mutedCss}">Center: (${_formatCoord(snap.point.x)}, ${_formatCoord(snap.point.y)}, ${_formatCoord(snap.point.z)})</span>`;
          if (extraEl) {
            extraEl.innerHTML = isFreeform
              ? 'Tip: Use 3-Pt Arc sub-mode for local curvature radius'
              : `<span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Select 2nd entity (Point, Edge, Hole, or Face) to measure distance or angle.</span>`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';

          currentMeasuredValue = faceBadgeText;
          store.set('currentMeasuredValue', faceBadgeText, { silent: true });
          lastActiveMeasurement = {
            type: 'surface',
            title: isFreeform ? 'Curved / Freeform Surface' : 'Planar Face',
            valueText: faceBadgeText,
            distanceMm: null,
            areaMm2: areaVal,
            canonical: { kind: 'area', areaMm2: areaVal, orient },
            points: [snap.point.clone()],
            anchorPoint: snap.point.clone()
          };
        } else {
          const sub = snap.subType === 'midpoint'
            ? 'Midpoint'
            : (snap.subType === 'center' ? 'Hole Center' : (snap.subType === 'arc_center' ? 'Arc Center' : 'Point'));
          const coordText = `(${_formatCoord(snap.point.x)}, ${_formatCoord(snap.point.y)}, ${_formatCoord(snap.point.z)})`;
          if (titleEl) titleEl.innerText = `${sub} 1 Selected`;
          if (distEl) distEl.innerText = coordText;
          if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.primaryCss}; font-weight:600;">Click 2nd Point, Edge, or Hole to measure distance</span>`;
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';

          currentMeasuredValue = coordText;
          store.set('currentMeasuredValue', coordText, { silent: true });
          lastActiveMeasurement = {
            type: 'point',
            title: sub,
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

    // Second-Click Dual-Entity Precision Measurement
    if (selectedCadEntities.length === 1) {
      const e1 = selectedCadEntities[0];
      const e2 = snap;

      if (isPointTarget(e1) && isPointTarget(e2) && !isCircularOrAxialEntity(e1) && !isCircularOrAxialEntity(e2) && e1.point && e2.point && e1.point.distanceTo(e2.point) < 0.001) {
        return;
      }

      clearMeasurement(false);
      /** @type {THREE.Vector3[]|null} */
      let pinPoints = null;
      /** @type {any} */
      let pinCanonical = null;
      /** @type {number|null} */
      let pinDistanceMm = null;
      let valTxt = '';

      const isCirc1 = isCircularOrAxialEntity(e1);
      const isCirc2 = isCircularOrAxialEntity(e2);

      // 1. Circular/Arc/Hole/Cone/Sphere + Circular/Arc/Hole/Cone/Sphere
      if (isCirc1 && isCirc2) {
        const h1 = getCircularOrAxialInfo(e1);
        const h2 = getCircularOrAxialInfo(e2);
        const c1 = h1.center;
        const c2 = h2.center;
        const cDist = c1.distanceTo(c2);

        const drawCircEntity = (ent, info, color) => {
          drawPointPin(info.center, color);
          if (info.isSphere) {
            if (info.radius > 0) drawSphereAnnotation(info.center, info.radius, ent.point, color);
          } else if (ent.type === 'circle' && ent.feature) {
            const ring = drawCircleRing(ent.feature, color);
            if (!ring && info.radius > 0) draw3DCircleRing(info.center, info.axis, info.radius, color);
          } else if (ent.type === 'arc' || ent.type === 'arc_surface') {
            drawArcCurve(ent.feature && ent.feature.points ? ent.feature : ent, color);
          } else if (info.radius > 0 && info.axis) {
            draw3DCircleRing(info.center, info.axis, info.radius, color);
          }
        };
        drawCircEntity(e1, h1, MEASURE_COLORS.primaryHex);
        drawCircEntity(e2, h2, MEASURE_COLORS.secondaryHex);

        const dx = Math.abs(c2.x - c1.x);
        const dy = Math.abs(c2.y - c1.y);
        const dz = Math.abs(c2.z - c1.z);

        const bothHaveAxis = Boolean(h1.axis && h2.axis && !h1.isSphere && !h2.isSphere);
        const axisDot = bothHaveAxis ? Math.max(0, Math.min(1, Math.abs(h1.axis.dot(h2.axis)))) : 1;
        const diffVec = c2.clone().sub(c1);
        const axialOffset = bothHaveAxis ? Math.abs(diffVec.dot(h1.axis)) : 0;
        const radialOffset = bothHaveAxis
          ? diffVec.clone().addScaledVector(h1.axis, -diffVec.dot(h1.axis)).length()
          : cDist;

        pinPoints = [c1.clone(), c2.clone()];

        const bothFullHoles =
          (h1.kind === 'circle' || h1.kind === 'cylinder') &&
          (h2.kind === 'circle' || h2.kind === 'cylinder') &&
          isHoleEntity(e1) && isHoleEntity(e2);
        const isArc1 = h1.kind === 'arc' || h1.kind === 'arc_surface';
        const isArc2 = h2.kind === 'arc' || h2.kind === 'arc_surface';
        const sameRad2pct = h1.radius > 0 && h2.radius > 0 &&
          Math.abs(h1.radius - h2.radius) <= 0.02 * Math.max(h1.radius, h2.radius);
        const isSlotLike1 = h1.isSlotEnd || (h1.arcSpanDeg >= 165 && h1.arcSpanDeg <= 195);
        const isSlotLike2 = h2.isSlotEnd || (h2.arcSpanDeg >= 165 && h2.arcSpanDeg <= 195);
        const isSlotPair = isArc1 && isArc2 && isSlotLike1 && isSlotLike2 &&
          sameRad2pct && (!bothHaveAxis || (axisDot > 0.985 && axialOffset < Math.max(0.5, 0.2 * Math.max(h1.radius, h2.radius))));

        if (bothFullHoles && axisDot > 0.95 && radialOffset < 0.15 && Math.abs(h1.radius - h2.radius) < 0.15 && axialOffset > 0.1) {
          drawCADDimensionLine(c1, c2, axialOffset, `Depth: ${_formatDim(axialOffset)}`);
          drawAxisComponentTriad(c1, c2);
          if (titleEl) titleEl.innerText = 'Through-Hole Depth & Diameter';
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
        } else if (isSlotPair) {
          const overallLen = cDist + h1.radius + h2.radius;
          const minInnerGap = Math.max(0, cDist - h1.radius - h2.radius);
          const slotWidth = h1.radius * 2;
          drawCADDimensionLine(c1, c2, cDist, `Pitch: ${_formatDim(cDist)}`);
          drawAxisComponentTriad(c1, c2);
          if (titleEl) titleEl.innerText = 'Slot Pitch & Overall Length';
          if (distEl) distEl.innerText = `Pitch: ${_formatDim(cDist)} | Overall: ${_formatDim(overallLen)}`;
          if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:${MEASURE_COLORS.axisYCss}">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:${MEASURE_COLORS.axisZCss}">ΔZ:</span> ${_formatCoord(dz)}`;
          if (extraEl) {
            extraEl.innerHTML = `<strong>Overall Length (Max):</strong> ${_formatDim(overallLen)} &nbsp;|&nbsp; <strong>Slot Width:</strong> ${_formatDim(slotWidth)} &nbsp;|&nbsp; <strong>Min Inner Gap:</strong> ${_formatDim(minInnerGap)}`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Pitch: ${_formatDim(cDist)} | Overall: ${_formatDim(overallLen)}`;
          pinDistanceMm = cDist;
          pinCanonical = { kind: 'length', distanceMm: cDist, prefix: 'Pitch' };
        } else {
          const minDist = Math.max(0, cDist - h1.radius - h2.radius);
          const maxDist = cDist + h1.radius + h2.radius;
          drawCADDimensionLine(c1, c2, cDist, `Pitch: ${_formatDim(cDist)}`);
          drawAxisComponentTriad(c1, c2);
          let extraNotes = '';
          if (bothHaveAxis && axisDot > 0.96 && axialOffset > 0.05) {
            extraNotes += ` &nbsp;|&nbsp; Planar Pitch: <strong>${_formatDim(radialOffset)}</strong> &nbsp;|&nbsp; Axial Offset: <strong>${_formatDim(axialOffset)}</strong>`;
          }
          if (bothHaveAxis && axisDot < 0.985) {
            const axisAngleDeg = THREE.MathUtils.radToDeg(Math.acos(axisDot));
            extraNotes += ` &nbsp;|&nbsp; Axis Angle: <strong>∠ ${axisAngleDeg.toFixed(1)}&deg;</strong>`;
          }
          if (titleEl) titleEl.innerText = bothFullHoles ? 'Center-to-Center Holes (Pitch)' : 'Center-to-Center Distance (Pitch)';
          if (distEl) distEl.innerText = `Pitch: ${_formatDim(cDist)}`;
          if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:${MEASURE_COLORS.axisYCss}">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:${MEASURE_COLORS.axisZCss}">ΔZ:</span> ${_formatCoord(dz)}`;
          if (extraEl) {
            extraEl.innerHTML = `<strong>Min Gap:</strong> ${_formatDim(minDist)} &nbsp;|&nbsp; <strong>Max Span:</strong> ${_formatDim(maxDist)}${extraNotes}<br><span style="color:${MEASURE_COLORS.mutedCss}">Entity 1: Ø ${_formatDim(h1.diameter)} &nbsp;|&nbsp; Entity 2: Ø ${_formatDim(h2.diameter)}</span>`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Pitch: ${_formatDim(cDist)}`;
          pinDistanceMm = cDist;
          pinCanonical = { kind: 'length', distanceMm: cDist, prefix: 'Pitch' };
        }
      }
      // 2. Circular/Arc/Hole/Cone/Sphere + Planar Face / Chamfer
      else if ((isCirc1 && isSurfaceTarget(e2)) || (isSurfaceTarget(e1) && isCirc2)) {
        const hEnt = isCirc1 ? e1 : e2;
        const sEnt = isCirc1 ? e2 : e1;
        const hInfo = getCircularOrAxialInfo(hEnt);
        const c = hInfo.center;
        const sPt = sEnt.point;
        const n = sEnt.normal.clone().normalize();
        const diff = c.clone().sub(sPt);
        const perpDist = Math.abs(diff.dot(n));
        const proj = c.clone().addScaledVector(n, -diff.dot(n));

        drawPointPin(proj, MEASURE_COLORS.primaryHex);
        drawPointPin(c, MEASURE_COLORS.secondaryHex);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, MEASURE_COLORS.secondaryHex);
        else if (hEnt.type === 'arc' || hEnt.type === 'arc_surface') drawArcCurve(hEnt.feature && hEnt.feature.points ? hEnt.feature : hEnt, MEASURE_COLORS.secondaryHex);
        else if (!hInfo.isSphere && hInfo.axis) draw3DCircleRing(c, hInfo.axis, hInfo.radius, MEASURE_COLORS.secondaryHex);

        drawCADDimensionLine(proj, c, perpDist, `Center: ${_formatDim(perpDist)}`);
        drawAxisComponentTriad(proj, c);

        const axisDotN = hInfo.axis && !hInfo.isSphere ? Math.min(1, Math.abs(hInfo.axis.dot(n))) : 0;
        const showMinMax = hInfo.isSphere || axisDotN < 0.08;
        const isPerp = !hInfo.isSphere && axisDotN > 0.98;
        const minDist = Math.max(0, perpDist - hInfo.radius);
        const maxDist = perpDist + hInfo.radius;

        if (titleEl) titleEl.innerText = isPerp ? 'Hole Center to Face (Axial)' : 'Center to Face Distance';
        if (distEl) {
          distEl.innerText = showMinMax
            ? `Center: ${_formatDim(perpDist)} | Min: ${_formatDim(minDist)}`
            : `Distance: ${_formatDim(perpDist)}`;
        }
        if (deltasEl) {
          deltasEl.innerHTML = showMinMax
            ? `Center: <strong>${_formatDim(perpDist)}</strong> &nbsp;|&nbsp; Min: <strong>${_formatDim(minDist)}</strong> &nbsp;|&nbsp; Max: <strong>${_formatDim(maxDist)}</strong>`
            : `Perpendicular distance from Ø ${_formatDim(hInfo.diameter)} to Face`;
        }
        if (extraEl) {
          if (!hInfo.isSphere && !showMinMax && !isPerp) {
            const axisToFaceDeg = THREE.MathUtils.radToDeg(Math.asin(axisDotN));
            extraEl.innerHTML = `Axis-to-Face Angle: <strong>∠ ${axisToFaceDeg.toFixed(1)}&deg;</strong> &nbsp;|&nbsp; Surface Normal: [${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;
          } else {
            extraEl.innerHTML = `Surface Normal: [${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;
          }
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = `Normal: ${_formatDim(perpDist)}`;
        pinPoints = [proj.clone(), c.clone()];
        pinDistanceMm = perpDist;
        pinCanonical = { kind: 'length', distanceMm: perpDist, prefix: 'Normal' };
      }
      // 3. Circular/Arc/Hole/Cone/Sphere + Straight Edge
      else if ((isCirc1 && e2.type === 'line') || (e1.type === 'line' && isCirc2)) {
        const hEnt = isCirc1 ? e1 : e2;
        const lEnt = isCirc1 ? e2 : e1;
        const hInfo = getCircularOrAxialInfo(hEnt);
        const c = hInfo.center;
        const s = _transformPointByItem(lEnt.feature.start, lEnt.feature);
        const end = _transformPointByItem(lEnt.feature.end, lEnt.feature);
        const segVec = end.clone().sub(s);
        const segLenSq = segVec.lengthSq();
        const tClamped = segLenSq > 1e-12 ? Math.max(0, Math.min(1, c.clone().sub(s).dot(segVec) / segLenSq)) : 0;
        const proj = s.clone().addScaledVector(segVec, tClamped);
        const distToLine = c.distanceTo(proj);
        const minDist = Math.max(0, distToLine - hInfo.radius);
        const maxDist = distToLine + hInfo.radius;

        drawPointPin(proj, MEASURE_COLORS.primaryHex);
        drawPointPin(c, MEASURE_COLORS.secondaryHex);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, MEASURE_COLORS.secondaryHex);
        else if (hEnt.type === 'arc' || hEnt.type === 'arc_surface') drawArcCurve(hEnt.feature && hEnt.feature.points ? hEnt.feature : hEnt, MEASURE_COLORS.secondaryHex);
        else if (!hInfo.isSphere && hInfo.axis) draw3DCircleRing(c, hInfo.axis, hInfo.radius, MEASURE_COLORS.secondaryHex);

        if (mg) {
          const lineGeom = new THREE.BufferGeometry().setFromPoints([s, end]);
          const lineMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
          const lineMesh = new THREE.Line(lineGeom, lineMat);
          lineMesh.renderOrder = 997;
          lineMesh.name = 'measure_element';
          mg.add(lineMesh);
        }

        drawCADDimensionLine(proj, c, distToLine, `Center: ${_formatDim(distToLine)}`);
        drawAxisComponentTriad(proj, c);
        if (titleEl) titleEl.innerText = 'Center to Edge Distance';
        if (distEl) distEl.innerText = `Center: ${_formatDim(distToLine)}`;
        if (deltasEl) deltasEl.innerHTML = `Min: <strong>${_formatDim(minDist)}</strong> &nbsp;|&nbsp; Max: <strong>${_formatDim(maxDist)}</strong>`;
        if (extraEl) {
          extraEl.innerHTML = `Entity Ø ${_formatDim(hInfo.diameter)} (R ${_formatDim(hInfo.radius)}) to Edge segment`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(distToLine);
        pinPoints = [proj.clone(), c.clone()];
        pinDistanceMm = distToLine;
        pinCanonical = { kind: 'length', distanceMm: distToLine, prefix: '' };
      }
      // 4. Circular/Arc/Hole/Cone/Sphere + Pure Point
      else if ((isCirc1 && isPurePointTarget(e2)) || (isPurePointTarget(e1) && isCirc2)) {
        const hEnt = isCirc1 ? e1 : e2;
        const pEnt = isCirc1 ? e2 : e1;
        const hInfo = getCircularOrAxialInfo(hEnt);
        const c = hInfo.center;
        const pt = pEnt.point;
        const cDist = pt.distanceTo(c);
        const minDist = Math.max(0, cDist - hInfo.radius);
        const maxDist = cDist + hInfo.radius;

        drawPointPin(pt, MEASURE_COLORS.primaryHex);
        drawPointPin(c, MEASURE_COLORS.secondaryHex);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, MEASURE_COLORS.secondaryHex);
        else if (!hInfo.isSphere && hInfo.axis) draw3DCircleRing(c, hInfo.axis, hInfo.radius, MEASURE_COLORS.secondaryHex);

        drawCADDimensionLine(pt, c, cDist, `Dist: ${_formatDim(cDist)}`);
        drawAxisComponentTriad(pt, c);
        if (titleEl) titleEl.innerText = 'Point to Center Distance';
        if (distEl) distEl.innerText = `${_formatDim(cDist)} (Center)`;
        if (deltasEl) deltasEl.innerHTML = `Min: <strong>${_formatDim(minDist)}</strong> &nbsp;|&nbsp; Max: <strong>${_formatDim(maxDist)}</strong>`;
        if (extraEl) {
          extraEl.innerHTML = `Diameter: Ø ${_formatDim(hInfo.diameter)} (R ${_formatDim(hInfo.radius)})`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(cDist);
        pinPoints = [pt.clone(), c.clone()];
        pinDistanceMm = cDist;
        pinCanonical = { kind: 'length', distanceMm: cDist, prefix: '' };
      }
      // 5. Surface / Chamfer + Surface / Chamfer (Parallel Distance or Dihedral Angle)
      else if (isSurfaceTarget(e1) && isSurfaceTarget(e2)) {
        const n1 = e1.normal.clone().normalize();
        const n2 = e2.normal.clone().normalize();
        const absDot = Math.max(0, Math.min(1, Math.abs(n1.dot(n2))));

        if (absDot > 0.999) {
          const diff = e2.point.clone().sub(e1.point);
          const signedGap = diff.dot(n1);
          const gap = Math.abs(signedGap);
          const proj2 = e2.point.clone().addScaledVector(n1, -signedGap);
          drawPointPin(proj2, MEASURE_COLORS.primaryHex);
          drawPointPin(e2.point, MEASURE_COLORS.secondaryHex);
          drawCADDimensionLine(proj2, e2.point, gap, `Parallel: ${_formatDim(gap)}`);
          drawAxisComponentTriad(proj2, e2.point);

          if (titleEl) titleEl.innerText = 'Parallel Faces Distance';
          if (distEl) distEl.innerText = `Parallel: ${_formatDim(gap)}`;
          if (deltasEl) deltasEl.innerHTML = `<span class="measure-parallel-badge">Parallel Faces (||)</span> &nbsp;Plane-to-Plane: <strong>${_formatDim(gap)}</strong>`;
          if (extraEl) {
            extraEl.innerHTML = `Normal Alignment: ${(absDot * 100).toFixed(2)}%`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Parallel: ${_formatDim(gap)}`;
          pinPoints = [proj2.clone(), e2.point.clone()];
          pinDistanceMm = gap;
          pinCanonical = { kind: 'length', distanceMm: gap, prefix: 'Parallel' };
        } else {
          drawPointPin(e1.point, MEASURE_COLORS.primaryHex);
          drawPointPin(e2.point, MEASURE_COLORS.secondaryHex);
          const deg = THREE.MathUtils.radToDeg(Math.acos(absDot));
          const supplDeg = 180 - deg;
          const directDist = e1.point.distanceTo(e2.point);
          drawCADDimensionLine(e1.point, e2.point, 0, `∠ ${deg.toFixed(1)}°`);

          if (titleEl) titleEl.innerText = 'Face-to-Face Dihedral Angle';
          if (distEl) distEl.innerText = `Angle: ${deg.toFixed(1)}° (${supplDeg.toFixed(1)}° suppl)`;
          if (deltasEl) deltasEl.innerHTML = `Normal 1: [${n1.x.toFixed(2)}, ${n1.y.toFixed(2)}, ${n1.z.toFixed(2)}]<br>Normal 2: [${n2.x.toFixed(2)}, ${n2.y.toFixed(2)}, ${n2.z.toFixed(2)}]`;
          if (extraEl) {
            extraEl.innerHTML = `Direct Click Distance: <strong>${_formatDim(directDist)}</strong>`;
            extraEl.style.display = 'block';
          }
          if (angleEl) {
            angleEl.innerText = `Dihedral: ${deg.toFixed(1)}° / ${supplDeg.toFixed(1)}°`;
            angleEl.style.display = 'inline-flex';
          }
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

        drawPointPin(sPt, MEASURE_COLORS.primaryHex);
        drawPointPin(pt, MEASURE_COLORS.secondaryHex);
        drawPointPin(projPt, MEASURE_COLORS.accentHex);
        drawCADDimensionLine(projPt, pt, perpDist, `Normal: ${_formatDim(perpDist)}`);
        drawAxisComponentTriad(projPt, pt);

        if (titleEl) titleEl.innerText = 'Point to Face Measurement';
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
      // 7. Surface / Chamfer + Straight Edge (Parallel distance OR Angle + Min/Max)
      else if ((isSurfaceTarget(e1) && e2.type === 'line') || (e1.type === 'line' && isSurfaceTarget(e2))) {
        const sEnt = isSurfaceTarget(e1) ? e1 : e2;
        const lEnt = isSurfaceTarget(e1) ? e2 : e1;
        const sPt = sEnt.point;
        const n = sEnt.normal.clone().normalize();
        const start = _transformPointByItem(lEnt.feature.start, lEnt.feature);
        const end = _transformPointByItem(lEnt.feature.end, lEnt.feature);
        const edgeDir = end.clone().sub(start).normalize();
        const sinAngle = Math.min(1, Math.abs(edgeDir.dot(n)));
        const dStartSigned = start.clone().sub(sPt).dot(n);
        const dEndSigned = end.clone().sub(sPt).dot(n);
        const dStart = Math.abs(dStartSigned);
        const dEnd = Math.abs(dEndSigned);

        if (sinAngle < 0.015) {
          const midEdge = start.clone().add(end).multiplyScalar(0.5);
          const diff = midEdge.clone().sub(sPt);
          const perpDist = Math.abs(diff.dot(n));
          const projEdgeMid = midEdge.clone().addScaledVector(n, -diff.dot(n));
          const dx = Math.abs(midEdge.x - projEdgeMid.x);
          const dy = Math.abs(midEdge.y - projEdgeMid.y);
          const dz = Math.abs(midEdge.z - projEdgeMid.z);

          drawPointPin(projEdgeMid, MEASURE_COLORS.primaryHex);
          drawPointPin(midEdge, MEASURE_COLORS.secondaryHex);
          drawCADDimensionLine(projEdgeMid, midEdge, perpDist, `Normal: ${_formatDim(perpDist)}`);
          drawAxisComponentTriad(projEdgeMid, midEdge);

          if (titleEl) titleEl.innerText = 'Parallel Edge-to-Face Distance';
          if (distEl) distEl.innerText = `Distance: ${_formatDim(perpDist)}`;
          if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:${MEASURE_COLORS.axisYCss}">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:${MEASURE_COLORS.axisZCss}">ΔZ:</span> ${_formatCoord(dz)}`;
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Normal: ${_formatDim(perpDist)}`;
          pinPoints = [projEdgeMid.clone(), midEdge.clone()];
          pinDistanceMm = perpDist;
          pinCanonical = { kind: 'length', distanceMm: perpDist, prefix: 'Normal' };
        } else {
          const angleDeg = THREE.MathUtils.radToDeg(Math.asin(sinAngle));
          const minD = Math.min(dStart, dEnd);
          const maxD = Math.max(dStart, dEnd);
          const closestEnd = dStart <= dEnd ? start : end;
          const closestSigned = dStart <= dEnd ? dStartSigned : dEndSigned;
          const projClosest = closestEnd.clone().addScaledVector(n, -closestSigned);
          const labelTxt = `∠ ${angleDeg.toFixed(1)}° | Min: ${_formatDim(minD)}`;

          drawPointPin(projClosest, MEASURE_COLORS.primaryHex);
          drawPointPin(closestEnd, MEASURE_COLORS.secondaryHex);
          drawCADDimensionLine(projClosest, closestEnd, minD, labelTxt);
          if (minD > 1e-2) drawAxisComponentTriad(projClosest, closestEnd);

          if (titleEl) titleEl.innerText = 'Edge-to-Face Angle & Distance';
          if (distEl) distEl.innerText = labelTxt;
          if (deltasEl) deltasEl.innerHTML = `Min: <strong>${_formatDim(minD)}</strong> &nbsp;|&nbsp; Max: <strong>${_formatDim(maxD)}</strong>`;
          if (extraEl) {
            extraEl.innerHTML = `Angle to Plane: <strong>∠ ${angleDeg.toFixed(1)}&deg;</strong> &nbsp;|&nbsp; Supplement: ${(180 - angleDeg).toFixed(1)}&deg;`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = labelTxt;
          pinPoints = [projClosest.clone(), closestEnd.clone()];
          pinDistanceMm = minD;
          pinCanonical = { kind: 'angle', angleDeg, distanceMm: minD };
        }
      }
      // 8. Pure Point + Pure Point
      else if (isPurePointTarget(e1) && isPurePointTarget(e2)) {
        const p1 = e1.point;
        const p2 = e2.point;
        const dist = p1.distanceTo(p2);
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        const dz = Math.abs(p2.z - p1.z);

        drawPointPin(p1, MEASURE_COLORS.primaryHex);
        drawPointPin(p2, MEASURE_COLORS.secondaryHex);
        drawCADDimensionLine(p1, p2, dist);
        drawAxisComponentTriad(p1, p2);

        if (titleEl) titleEl.innerText = 'Point-to-Point Distance';
        if (distEl) distEl.innerText = _formatDim(dist);
        if (deltasEl) deltasEl.innerHTML = `<span style="color:${MEASURE_COLORS.axisXCss}">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:${MEASURE_COLORS.axisYCss}">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:${MEASURE_COLORS.axisZCss}">ΔZ:</span> ${_formatCoord(dz)}`;
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(dist);
        pinPoints = [p1.clone(), p2.clone()];
        pinDistanceMm = dist;
        pinCanonical = { kind: 'length', distanceMm: dist, prefix: '' };
      }
      // 9. Pure Point + Line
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

        drawPointPin(proj, MEASURE_COLORS.secondaryHex);
        drawPointPin(pt, MEASURE_COLORS.primaryHex);
        if (mg) {
          const geom = new THREE.BufferGeometry().setFromPoints([s, end]);
          const lineMat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
          const lineMesh = new THREE.Line(geom, lineMat);
          lineMesh.renderOrder = 997;
          lineMesh.name = 'measure_element';
          mg.add(lineMesh);
        }

        drawCADDimensionLine(proj, pt, distToLine, `Dist: ${_formatDim(distToLine)}`);
        drawAxisComponentTriad(proj, pt);
        if (titleEl) titleEl.innerText = 'Point to Edge Distance';
        if (distEl) distEl.innerText = _formatDim(distToLine);
        if (deltasEl) deltasEl.innerText = 'Closest distance from Point to Edge segment';
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(distToLine);
        pinPoints = [proj.clone(), pt.clone()];
        pinDistanceMm = distToLine;
        pinCanonical = { kind: 'length', distanceMm: distToLine, prefix: '' };
      }
      // 10. Line + Line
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
            const mat = new THREE.LineBasicMaterial({ color: MEASURE_COLORS.primaryHex, linewidth: 2, depthTest: false });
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

          drawPointPin(perpStart, MEASURE_COLORS.primaryHex);
          drawPointPin(perpEnd, MEASURE_COLORS.secondaryHex);
          drawCADDimensionLine(perpStart, perpEnd, normalDist, `Dist: ${_formatDim(normalDist)}`);
          drawAxisComponentTriad(perpStart, perpEnd);
          if (titleEl) titleEl.innerText = 'Parallel Edges Distance';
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
          const skew = closestPointsBetweenSegments(a0, a1, b0, b1);

          drawPointPin(skew.pointA, MEASURE_COLORS.primaryHex);
          drawPointPin(skew.pointB, MEASURE_COLORS.secondaryHex);
          const labelTxt = skew.distance > 1e-3
            ? `∠ ${angleDeg.toFixed(1)}° | Min: ${_formatDim(skew.distance)}`
            : `∠ ${angleDeg.toFixed(1)}°`;
          drawCADDimensionLine(skew.pointA, skew.pointB, skew.distance, labelTxt);
          if (skew.distance > 1e-2) {
            drawAxisComponentTriad(skew.pointA, skew.pointB);
          }

          if (titleEl) titleEl.innerText = 'Skew / Intersecting Edges';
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
        currentMeasuredValue = valTxt;
        store.set('currentMeasuredValue', valTxt, { silent: true });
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

      selectedCadEntities = [];
      store.set('selectedCadEntities', selectedCadEntities, { silent: true });
      _requestRender();
    }
  }

  // =========================================================================
  // Clear, Toggle & Complete Model/Reset Cleanup Lifecycle
  // =========================================================================
  function _clearActiveMeasurementInternal(showNotification, keepActiveUi, clearOpts = {}) {
    selectedCadEntities = [];
    if (!clearOpts || !clearOpts.keepChain) {
      chainEntities = [];
    }
    clearanceSelectedMeshes = [];
    threePointBuffer = [];
    arcPointBuffer = [];
    lastActiveMeasurement = null;
    currentMeasuredValue = '';
    store.patch({
      measurePoints: [],
      selectedCadEntities: [],
      currentHoverTarget: null,
      currentMeasuredValue: ''
    }, { silent: true });

    const hoverMesh = _getHoverEdgeMesh();
    if (hoverMesh) hoverMesh.visible = false;
    const snapInd = _getSnapIndicator();
    if (snapInd) snapInd.visible = false;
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
        const isSnap = (snapInd && child === snapInd);
        const isHover = (hoverMesh && child === hoverMesh);
        const isPinned = (pinnedMeasureGroup && child === pinnedMeasureGroup);
        const isRubberband = (reusableRubberbandLine && child === reusableRubberbandLine);
        const isLivePreview = (livePreviewSprite && child === livePreviewSprite);
        const isEnvelope = (boundingEnvelopeGroup && child === boundingEnvelopeGroup);
        if (!isSnap && !isHover && !isPinned && !isRubberband && !isLivePreview && !isEnvelope) {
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
        const activeSub = getActiveSubMode();
        if (card) card.style.display = 'flex';
        if (activeSub === 'wall') {
          if (titleEl) titleEl.innerText = 'Wall Thickness Probe';
          if (distEl) distEl.innerText = 'Click any surface to probe thickness';
        } else if (activeSub === 'clearance') {
          if (titleEl) titleEl.innerText = 'Min Body Clearance';
          if (distEl) distEl.innerText = 'Click 1st body/mesh';
        } else if (activeSub === 'angle') {
          if (titleEl) titleEl.innerText = '3-Point Angle';
          if (distEl) distEl.innerText = 'Click Point 1 (Leg A)';
        } else if (activeSub === 'arc') {
          if (titleEl) titleEl.innerText = 'Partial Arc / Fillet Radius';
          if (distEl) distEl.innerText = 'Click Point 1 on arc';
        } else {
          if (titleEl) titleEl.innerText = 'Smart Measure';
          if (distEl) distEl.innerText = 'Select Point, Edge, or Hole';
        }
        if (deltasEl) deltasEl.innerText = 'Hover over corners, midpoints, edges, or holes';
        if (extraEl) { extraEl.style.display = 'none'; extraEl.innerHTML = ''; }
        if (angleEl) angleEl.style.display = 'none';

        const btn = document.getElementById('btn-measure');
        if (btn) btn.classList.add('active');
        const container = document.getElementById('canvas-container');
        if (container && container.style) container.style.cursor = 'crosshair';
        if (boundCanvasEl && boundCanvasEl.style) boundCanvasEl.style.cursor = 'crosshair';
        const hintClear = document.getElementById('hint-measure-clear');
        if (hintClear) hintClear.style.display = 'inline';
      }
      if (showNotification) {
        _showToast('Measurement cleared - click to measure again');
      }
    }

    _requestRender();
  }

  function clearActiveMeasurement(showNotification = true) {
    _clearActiveMeasurementInternal(showNotification, _getIsMeasureActive());
  }

  /** @param {any} card */
  function _isMeasureCardDocked(card) {
    if (!card) return false;
    if (typeof card.closest === 'function' && card.closest('.drawer-tab-pane, #inspector-drawer')) {
      return true;
    }
    return false;
  }

  function clearMeasurement(closeCard = true) {
    _clearActiveMeasurementInternal(false, !closeCard && _getIsMeasureActive());
    if (closeCard && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      if (card && !_isMeasureCardDocked(card)) card.style.display = 'none';
    }
  }

  /**
   * Complete per-model cleanup: clears pinned measurements + pinnedMeasureGroup,
   * removes ALL DOM `.measure-pin-badge` overlays, and clears/disposes `boundingEnvelopeGroup`.
   */
  function clearModel() {
    clearPinnedMeasurements();
    if (pinnedMeasureGroup) {
      if (pinnedMeasureGroup.parent) {
        pinnedMeasureGroup.parent.remove(pinnedMeasureGroup);
      }
      _disposeObject3D(pinnedMeasureGroup);
      pinnedMeasureGroup = null;
    }

    isBoundingEnvelopeActive = false;
    _disposeBoundingEnvelope();
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const btnEnv = document.getElementById('btn-measure-envelope');
      if (btnEnv) btnEnv.classList.remove('active');
    }

    _resetSubModes(null);
    modelCadVertices = [];
    store.set('modelCadVertices', [], { silent: true });
    clearMeasurement(true);
    _requestRender();
  }

  /**
   * Full engine reset (clears model overlays, turns off measure mode, resets counters).
   */
  function resetAll() {
    clearModel();
    _setIsMeasureActive(false);
    pinCounter = 0;
  }

  function toggleMeasureMode(enable) {
    const nextActive = (enable !== undefined) ? Boolean(enable) : !_getIsMeasureActive();
    _setIsMeasureActive(nextActive);

    const hasDom = typeof document !== 'undefined' && typeof document.getElementById === 'function';
    const btn = hasDom ? document.getElementById('btn-measure') : null;
    const card = hasDom ? document.getElementById('measure-card') : null;
    const container = hasDom ? document.getElementById('canvas-container') : null;
    const tooltip = hasDom ? document.getElementById('measure-tooltip') : null;
    const hintClear = hasDom ? document.getElementById('hint-measure-clear') : null;

    if (nextActive) {
      _ensureControlsHook();
      _bindCanvasPointerListeners();
      if (btn) btn.classList.add('active');
      if (card) card.style.display = 'flex';
      if (container && container.style) container.style.cursor = 'crosshair';
      if (boundCanvasEl && boundCanvasEl.style) boundCanvasEl.style.cursor = 'crosshair';
      if (hintClear) hintClear.style.display = 'inline';
      _clearActiveMeasurementInternal(false, true);
    } else {
      _resetSubModes(null);
      if (btn) btn.classList.remove('active');
      if (card) {
        if (!_isMeasureCardDocked(card)) {
          card.style.display = 'none';
        } else {
          const titleEl = document.getElementById('measure-card-title');
          const distEl = document.getElementById('measure-dist');
          const deltasEl = document.getElementById('measure-deltas');
          const extraEl = document.getElementById('measure-extra');
          const angleEl = document.getElementById('measure-angle');
          if (titleEl) titleEl.innerText = 'Smart Measure';
          if (distEl) distEl.innerText = 'Select Point, Edge, or Hole';
          if (deltasEl) deltasEl.innerText = 'Hover over corners, midpoints, edges, or holes';
          if (extraEl) { extraEl.style.display = 'none'; extraEl.innerHTML = ''; }
          if (angleEl) angleEl.style.display = 'none';
        }
      }
      if (tooltip && tooltip.style) tooltip.style.display = 'none';
      if (container && container.style) container.style.cursor = 'default';
      if (boundCanvasEl && boundCanvasEl.style) boundCanvasEl.style.cursor = '';
      if (hintClear) hintClear.style.display = 'none';
      _clearActiveMeasurementInternal(false, false);
    }
    return nextActive;
  }

  function _formatHoverTooltipText(snap) {
    if (!snap) return '';
    if (snap.type === 'circle' && snap.feature) {
      const mat = _getFeatureMatrixWorld(snap.feature);
      const rW = (Number(snap.feature.radius) || 0) * _getUniformScaleFromMatrix(mat);
      const dW = rW * 2;
      const prefix = snap.feature.isHole === false ? 'Arc / Boss' : 'Hole';
      return `${prefix} \u00d8 ${_formatDim(dW)}`;
    }
    if (snap.type === 'cylinder') {
      const rW = Number(snap.radius) || 0;
      const dW = Number(snap.diameter) || rW * 2;
      return `${snap.isHole === false ? 'Cylinder' : 'Hole'} \u00d8 ${_formatDim(dW)}`;
    }
    if (snap.type === 'arc' || snap.type === 'arc_surface') {
      const info = getCircularOrAxialInfo(snap);
      const rW = info ? info.radius : (Number(snap.radius) || 0);
      const dW = rW * 2;
      const sweep = info ? info.arcSpanDeg : (Number(snap.arcSpanDeg) || 0);
      const isHoleArc = info ? info.isHole : Boolean(snap.isHole);
      const isSlotEnd = info ? info.isSlotEnd : Boolean(snap.isSlotEnd || (isHoleArc && sweep >= 165 && sweep <= 195));
      const pfx = isSlotEnd ? 'Slot Arc' : (isHoleArc ? 'Fillet Arc' : 'Round Arc');
      return `${pfx} R ${_formatDim(rW)} (\u00d8 ${_formatDim(dW)} \u00b7 ${Math.round(sweep)}\u00b0)`;
    }
    if (snap.type === 'chamfer_surface' && snap.chamfer) {
      const ch = snap.chamfer;
      return ch.isSymmetric45
        ? `Chamfer C ${_formatDim(ch.size)} x 45\u00b0`
        : `Chamfer ${_formatDim(ch.leg1)} x ${_formatDim(ch.leg2)} (${Number(ch.angleDeg).toFixed(1)}\u00b0)`;
    }
    if (snap.type === 'cone_surface') {
      const incDeg = Number(snap.includedAngleDeg) || (Number(snap.halfAngleDeg) || 45) * 2;
      const dMax = Number(snap.diameterMax) || (Number(snap.radiusMax) || 0) * 2;
      const dMin = Number(snap.diameterMin) || (Number(snap.radiusMin) || 0) * 2;
      const cLeg = typeof snap.chamferLeg === 'number' ? snap.chamferLeg : Math.max(0, (dMax - dMin) * 0.5);
      if (snap.isHole) {
        if (snap.isChamfer45) return `Hole Chamfer C ${_formatDim(cLeg)} x 45\u00b0 (\u00d8 ${_formatDim(dMax)})`;
        if (snap.isCountersink) return `Countersink ${incDeg.toFixed(1)}\u00b0 \u00d8${_formatDim(dMax)} / \u00d8${_formatDim(dMin)}`;
        return `Internal Cone ${incDeg.toFixed(1)}\u00b0 (\u00d8${_formatDim(dMax)} / \u00d8${_formatDim(dMin)})`;
      }
      if (snap.isChamfer45) return `Shaft Chamfer C ${_formatDim(cLeg)} x 45\u00b0`;
      return `Cone Taper ${incDeg.toFixed(1)}\u00b0 (\u00d8${_formatDim(dMax)} -> \u00d8${_formatDim(dMin)})`;
    }
    if (snap.type === 'sphere_surface') {
      const rW = Number(snap.radius) || 0;
      const dW = Number(snap.diameter) || rW * 2;
      return `${snap.isConcave ? 'Spherical Fillet' : 'Sphere'} R ${_formatDim(rW)} (\u00d8 ${_formatDim(dW)})`;
    }
    if (snap.subType === 'center') {
      if (snap.feature && (snap.feature.radius > 0 || snap.feature.cylinder)) {
        const mat = _getFeatureMatrixWorld(snap);
        const rRaw = snap.feature.radius || (snap.feature.cylinder ? snap.feature.cylinder.radius : 0);
        const dW = rRaw * 2 * _getUniformScaleFromMatrix(mat);
        const prefix = snap.feature.isHole === false ? 'Shaft' : 'Hole';
        return dW > 0 ? `${prefix} \u00d8 ${_formatDim(dW)}` : `${prefix} Center`;
      }
      return 'Hole Center';
    }
    if (snap.subType === 'arc_center') {
      return snap.label || 'Arc Center';
    }
    if (snap.type === 'line' && snap.feature) {
      const s = _transformPointByItem(snap.feature.start, snap.feature);
      const e = _transformPointByItem(snap.feature.end, snap.feature);
      const len = (s && e) ? s.distanceTo(e) : (Number(snap.feature.length) || 0);
      return `Edge ${_formatDim(len)}`;
    }
    if (snap.subType === 'corner') return 'Corner';
    if (snap.subType === 'midpoint') return 'Midpoint';
    if (snap.subType === 'surface' || snap.type === 'surface') {
      if (snap.surfaceKind === 'freeform' || (snap.brepFace && snap.brepFace.surfaceType === 'freeform')) {
        return 'Curved / Freeform Face';
      }
      return 'Planar Face';
    }
    if (snap.label) return String(snap.label);
    return 'Snap Point';
  }

  function _positionTooltip(tooltip, clientX, clientY) {
    if (!tooltip || !tooltip.style) return;
    const isLight = _isLightThemeActive();
    tooltip.style.background = isLight ? '#F8FAFC' : '#15181E';
    tooltip.style.color = isLight ? '#0F172A' : '#F8FAFC';
    tooltip.style.border = `1px solid ${isLight ? '#EA580C' : '#F97316'}`;
    tooltip.style.boxShadow = isLight ? '0 4px 12px rgba(15, 23, 42, 0.16)' : '0 4px 14px rgba(0, 0, 0, 0.55)';
    tooltip.style.display = 'block';

    const cx = Number(clientX) || 0;
    const cy = Number(clientY) || 0;
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 800;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 600;
    const rect = typeof tooltip.getBoundingClientRect === 'function' ? tooltip.getBoundingClientRect() : null;
    const tipW = Math.max(Number(tooltip.offsetWidth) || (rect && rect.width) || 170, 60);
    const tipH = Math.max(Number(tooltip.offsetHeight) || (rect && rect.height) || 28, 22);
    const pad = 10;

    let left = cx + 14;
    if (left + tipW > vw - pad) {
      left = cx - tipW - 14;
    }
    left = Math.max(pad, Math.min(left, Math.max(pad, vw - tipW - pad)));

    let top = cy + 14;
    if (top + tipH > vh - pad) {
      top = cy - tipH - 14;
    }
    top = Math.max(pad, Math.min(top, Math.max(pad, vh - tipH - pad)));

    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }

  function _hideHoverVisuals() {
    const hoverMesh = _getHoverEdgeMesh();
    if (hoverMesh) hoverMesh.visible = false;
    const snapInd = _getSnapIndicator();
    if (snapInd) snapInd.visible = false;
    removeRubberband();
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const tooltip = document.getElementById('measure-tooltip');
      if (tooltip && tooltip.style) tooltip.style.display = 'none';
    }
    store.set('currentHoverTarget', null, { silent: true });
  }

  function _updateSnapIndicatorVisuals(snap) {
    const snapInd = _ensureSnapIndicator();
    if (!snapInd || !snap.point) return;

    const p = _toVector3(snap.point);
    snapInd.position.copy(p);
    const cam = _getCamera();
    const worldPerPx = computeWorldPerPixel(cam, p, _getViewportHeight(), _getModelDistance());
    const s = Math.max(worldPerPx * 6, 1e-4);
    snapInd.scale.set(s, s, s);

    const isHoleLike =
      snap.type === 'circle' ||
      snap.type === 'cylinder' ||
      snap.type === 'arc' ||
      snap.type === 'arc_surface' ||
      snap.type === 'cone_surface' ||
      snap.type === 'sphere_surface' ||
      snap.subType === 'center' ||
      snap.subType === 'arc_center';
    const isMidpoint = snap.subType === 'midpoint';
    const isSurface = isSurfaceTarget(snap);

    const coreMesh = snapInd.userData?.coreMesh;
    const haloMesh = snapInd.userData?.haloMesh;
    const crosshairMesh = snapInd.userData?.crosshairMesh;
    const normalTickLine = snapInd.userData?.normalTickLine;

    if (coreMesh && coreMesh.material && coreMesh.material.color) {
      if (isHoleLike) coreMesh.material.color.setHex(MEASURE_COLORS.accentHex);
      else if (isMidpoint) coreMesh.material.color.setHex(MEASURE_COLORS.secondaryHex);
      else coreMesh.material.color.setHex(MEASURE_COLORS.primaryHex);
    }
    if (haloMesh) {
      haloMesh.visible = true;
      if (cam?.quaternion && haloMesh.quaternion) haloMesh.quaternion.copy(cam.quaternion);
    }
    if (crosshairMesh) {
      crosshairMesh.visible = isHoleLike;
      if (isHoleLike && cam?.quaternion && crosshairMesh.quaternion) {
        crosshairMesh.quaternion.copy(cam.quaternion);
      }
    }
    if (normalTickLine) {
      if (isSurface && snap.normal && snap.normal.lengthSq() > 1e-12) {
        const n = snap.normal.clone().normalize();
        const zAxis = new THREE.Vector3(0, 0, 1);
        if (n.z < -0.9999) {
          normalTickLine.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
        } else {
          normalTickLine.quaternion.setFromUnitVectors(zAxis, n);
        }
        normalTickLine.visible = true;
      } else {
        normalTickLine.visible = false;
      }
    }
    snapInd.visible = true;

    if (snap.type === 'line' || snap.type === 'arc') {
      if (snap.feature) updateHoverEdgeGeometry(snap.feature);
    } else if (isHoleLike) {
      if (snap.feature && (snap.feature.type === 'circle' || snap.feature.points)) {
        updateHoverEdgeGeometry(snap.feature);
      } else if (snap.type === 'cylinder' && snap.center && snap.radius > 0) {
        updateHoverEdgeGeometry({
          type: 'circle',
          center: snap.center,
          normal: snap.axis || [0, 0, 1],
          radius: snap.radius,
          isWorldSpace: true
        });
      } else {
        const hoverMesh = _getHoverEdgeMesh();
        if (hoverMesh) hoverMesh.visible = false;
      }
    } else {
      const hoverMesh = _getHoverEdgeMesh();
      if (hoverMesh) hoverMesh.visible = false;
    }
  }

  function _bindCanvasPointerListeners() {
    const rend = _getRenderer();
    const el =
      (rend && rend.domElement) ||
      (typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('canvas-container')
        : null);
    if (!el || typeof el.addEventListener !== 'function') return;
    if (boundCanvasEl === el && canvasListenersCleanup) return;
    if (canvasListenersCleanup) {
      canvasListenersCleanup();
      canvasListenersCleanup = null;
    }
    boundCanvasEl = el;

    const onPointerDown = (/** @type {PointerEvent} */ e) => {
      if (!e || e.button !== 0 || !_getIsMeasureActive()) {
        pointerDownState.active = false;
        return;
      }
      pointerDownState.active = true;
      pointerDownState.x = Number(e.clientX) || 0;
      pointerDownState.y = Number(e.clientY) || 0;
      pointerDownState.button = e.button;
    };

    const onPointerMove = (/** @type {PointerEvent} */ e) => {
      if (!e || !_getIsMeasureActive()) {
        _hideHoverVisuals();
        return;
      }
      if (pointerDownState.active) {
        const dx = (Number(e.clientX) || 0) - pointerDownState.x;
        const dy = (Number(e.clientY) || 0) - pointerDownState.y;
        if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) return;
      }

      const snap = findSnapTarget(e);
      store.set('currentHoverTarget', snap || null, { silent: true });

      if (snap) {
        _updateSnapIndicatorVisuals(snap);

        let liveAnchor = null;
        if (selectedCadEntities.length === 1 && !isWallThicknessMode && !isClearanceMode && !isThreePointAngleMode && !isArcRadiusMode) {
          liveAnchor = getEntityOriginPoint(selectedCadEntities[0]);
        } else if (isThreePointAngleMode && threePointBuffer.length > 0) {
          liveAnchor = threePointBuffer[threePointBuffer.length - 1];
        } else if (isArcRadiusMode && arcPointBuffer.length > 0) {
          liveAnchor = arcPointBuffer[arcPointBuffer.length - 1];
        }

        let tooltipText = _formatHoverTooltipText(snap);
        if (selectedCadEntities.length === 1 && isSurfaceTarget(selectedCadEntities[0]) && isSurfaceTarget(snap) && selectedCadEntities[0].normal && snap.normal) {
          const n1 = selectedCadEntities[0].normal.clone().normalize();
          const n2 = snap.normal.clone().normalize();
          const absDot = Math.max(0, Math.min(1, Math.abs(n1.dot(n2))));
          if (absDot > 0.999) {
            const gap = Math.abs(snap.point.clone().sub(selectedCadEntities[0].point).dot(n1));
            tooltipText = `${tooltipText} | || ${_formatDim(gap)}`;
          } else {
            const deg = THREE.MathUtils.radToDeg(Math.acos(absDot));
            tooltipText = `${tooltipText} | \u2220 ${deg.toFixed(1)}\u00b0`;
          }
          if (liveAnchor && snap.point) updateRubberband(liveAnchor, _toVector3(snap.point), tooltipText);
        } else if (liveAnchor && snap.point) {
          const curPt = _toVector3(snap.point);
          const dist = liveAnchor.distanceTo(curPt);
          const dx = Math.abs(curPt.x - liveAnchor.x);
          const dy = Math.abs(curPt.y - liveAnchor.y);
          const dz = Math.abs(curPt.z - liveAnchor.z);
          const liveReadout = `L: ${_formatDim(dist)}`;
          updateRubberband(liveAnchor, curPt, liveReadout);
          tooltipText = `${tooltipText} | L: ${_formatDim(dist)} | \u0394X ${_formatCoord(dx)} \u0394Y ${_formatCoord(dy)} \u0394Z ${_formatCoord(dz)}`;
        } else {
          removeRubberband();
        }

        if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
          const tooltip = document.getElementById('measure-tooltip');
          if (tooltip) {
            tooltip.textContent = tooltipText;
            _positionTooltip(tooltip, e.clientX, e.clientY);
          }
        }
        _requestRender();
      } else {
        _hideHoverVisuals();
        _requestRender();
      }
    };

    const onPointerUp = (/** @type {PointerEvent} */ e) => {
      if (!e || e.button !== 0 || !pointerDownState.active) return;
      const dx = (Number(e.clientX) || 0) - pointerDownState.x;
      const dy = (Number(e.clientY) || 0) - pointerDownState.y;
      const distPx = Math.hypot(dx, dy);
      pointerDownState.active = false;

      if (!_getIsMeasureActive()) return;
      // Enforce < 4px drag threshold so Left-drag=Pan never triggers accidental measure clicks
      if (distPx >= DRAG_THRESHOLD_PX) return;

      const snap = findSnapTarget(e);
      if (snap) {
        handleUnifiedClick(snap, { shiftKey: Boolean(e.shiftKey) });
      } else if (selectedCadEntities.length > 0 || chainEntities.length > 0 || threePointBuffer.length > 0 || arcPointBuffer.length > 0) {
        _clearActiveMeasurementInternal(false, true);
        _showToast('Selection cleared');
      }
    };

    const onPointerLeave = () => {
      pointerDownState.active = false;
      if (_getIsMeasureActive()) {
        _hideHoverVisuals();
        _requestRender();
      }
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointerleave', onPointerLeave);
    el.addEventListener('pointercancel', onPointerLeave);
    canvasListenersCleanup = () => {
      el.removeEventListener?.('pointerdown', onPointerDown);
      el.removeEventListener?.('pointermove', onPointerMove);
      el.removeEventListener?.('pointerup', onPointerUp);
      el.removeEventListener?.('pointerleave', onPointerLeave);
      el.removeEventListener?.('pointercancel', onPointerLeave);
      if (boundCanvasEl === el) boundCanvasEl = null;
    };
  }

  function initMeasureEngine() {
    if (!isInitialized) {
      unsubscribers.push(store.on('unitChanged', refreshPinnedUnits));
      unsubscribers.push(store.on('modelCleared', clearModel));
      unsubscribers.push(store.on('explodeChanged', () => {
        updatePinnedBadgePositions();
        if (isBoundingEnvelopeActive) _rebuildBoundingEnvelope();
      }));
      unsubscribers.push(store.on('visibilityChanged', () => {
        if (isBoundingEnvelopeActive) _rebuildBoundingEnvelope();
      }));
    }
    _ensureControlsHook();
    _bindCanvasPointerListeners();
    _getSharedPinSphereGeom();
    if (_getMeasureGroup()) _ensureRubberband();
    isInitialized = true;
    return true;
  }

  function dispose() {
    resetAll();
    if (canvasListenersCleanup) {
      canvasListenersCleanup();
      canvasListenersCleanup = null;
    }
    if (controlsListenersCleanup) {
      controlsListenersCleanup();
      controlsListenersCleanup = null;
    }
    if (resizeListenerCleanup) {
      resizeListenerCleanup();
      resizeListenerCleanup = null;
    }
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      if (fn) fn();
    }
    const ctrl = _getControls();
    if (controlsChangeHooked && ctrl && typeof ctrl.removeEventListener === 'function') {
      ctrl.removeEventListener('change', _onControlsChange);
      controlsChangeHooked = false;
      hookedControls = null;
    }
    if (reusableRubberbandLine && reusableRubberbandLine.parent) {
      reusableRubberbandLine.parent.remove(reusableRubberbandLine);
    }
    if (reusableRubberbandGeom) { reusableRubberbandGeom.dispose(); reusableRubberbandGeom = null; }
    if (reusableRubberbandMat) { reusableRubberbandMat.dispose(); reusableRubberbandMat = null; }
    reusableRubberbandLine = null;
    if (livePreviewSprite) {
      if (livePreviewSprite.parent) livePreviewSprite.parent.remove(livePreviewSprite);
      if (livePreviewSprite.material) livePreviewSprite.material.dispose();
      livePreviewSprite = null;
    }
    if (livePreviewTex) { livePreviewTex.dispose(); livePreviewTex = null; }
    livePreviewCanvas = null;
    livePreviewCtx = null;
    livePreviewLastText = '';
    if (internalSnapIndicator) {
      if (internalSnapIndicator.parent) internalSnapIndicator.parent.remove(internalSnapIndicator);
      _disposeObject3D(internalSnapIndicator);
      internalSnapIndicator = null;
    }
    if (internalHoverEdgeMesh) {
      if (internalHoverEdgeMesh.parent) internalHoverEdgeMesh.parent.remove(internalHoverEdgeMesh);
      _disposeObject3D(internalHoverEdgeMesh);
      internalHoverEdgeMesh = null;
    }
    if (fallbackMeasureGroup) {
      if (fallbackMeasureGroup.parent) fallbackMeasureGroup.parent.remove(fallbackMeasureGroup);
      _disposeObject3D(fallbackMeasureGroup);
      fallbackMeasureGroup = null;
    }
    if (sharedPinSphereGeom) { sharedPinSphereGeom.dispose(); sharedPinSphereGeom = null; }
    isInitialized = false;
  }

  initMeasureEngine();

  return {
    initMeasureEngine,
    dispose,
    computeWorldPerPixel,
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
    drawAxisComponentTriad,
    drawNormalIndicator,
    drawCADDimensionLine,
    drawCADCircleAnnotation,
    getEntityOriginPoint,
    updateRubberband,
    removeRubberband,
    isHoleEntity,
    getHoleInfo,
    isCircularOrAxialEntity,
    getCircularOrAxialInfo,
    isSurfaceTarget,
    isPurePointTarget,
    isPointTarget,
    handleUnifiedClick,
    copyCurrentMeasurement,
    DRAG_THRESHOLD_PX,
    clearMeasurement,
    clearActiveMeasurement,
    clearModel,
    resetAll,
    getActiveSubMode,
    exitSubMode,
    toggleMeasureMode,
    pinMeasurement,
    removePinnedMeasurement,
    clearPinnedMeasurements,
    clearAllPins: clearPinnedMeasurements,
    getPinnedMeasurements,
    exportPinnedDimensions,
    focusPinnedMeasurement,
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
    getBoundingEnvelopeBounds,
    getPinnedMeasureGroup: () => pinnedMeasureGroup,
    getBoundingEnvelopeGroup: () => boundingEnvelopeGroup,
    _getSnapIndicator,
    _getHoverEdgeMesh,
    isBoundingEnvelopeActive: () => isBoundingEnvelopeActive,
    isThreePointAngleMode: () => isThreePointAngleMode,
    isArcRadiusMode: () => isArcRadiusMode,
    isMeasureActive: () => _getIsMeasureActive(),
    isInitialized: () => isInitialized
  };
}
