/**
 * QuickLook CAD Studio - Dual-Mode CAD Orbit Controller (Three.js 0.187.0)
 *
 * - Right-Click Zero-Pan Guarantee: mouseButtons defaults to
 *   { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null }.
 *   Right-click (button === 2) never rotates, pans, or captures the pointer.
 * - 'free' mode (default): quaternion-based trackball/arcball CAD tumble around
 *   camera local right & up axes with zero polar clamp and smooth damping.
 * - 'turntable' mode: elevation-clamped orbit around active upAxisVector (Y, Z, X, or custom).
 * - Zoom-to-Cursor: exact NDC cursor-locked zoom for both Orthographic and Perspective cameras.
 * - Bubble-phase pointerdown listener so capture-phase tools (sectionEngine, cadAnalysisEngine) intercept first.
 */

import * as THREE from 'three';

const _WORLD_Y = new THREE.Vector3(0, 1, 0);
const _ORIGIN = new THREE.Vector3(0, 0, 0);

/**
 * Resolve element dimensions safely in both browser and headless Node environments.
 * @param {any} domElement
 */
function getElementBounds(domElement) {
  if (domElement && typeof domElement.getBoundingClientRect === 'function') {
    const r = domElement.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) {
      return { left: r.left || 0, top: r.top || 0, width: r.width, height: r.height };
    }
  }
  const w = (domElement && domElement.clientWidth > 0)
    ? domElement.clientWidth
    : ((typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280);
  const h = (domElement && domElement.clientHeight > 0)
    ? domElement.clientHeight
    : ((typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800);
  return { left: 0, top: 0, width: Math.max(1, w), height: Math.max(1, h) };
}

export class CadOrbitController {
  /**
   * @param {THREE.PerspectiveCamera | THREE.OrthographicCamera} camera
   * @param {any} [domElement=null]
   * @param {{
   *   target?: THREE.Vector3,
   *   upAxis?: THREE.Vector3,
   *   orbitMode?: 'free' | 'turntable',
   *   inputMode?: 'mouse' | 'trackpad',
   *   raycastProvider?: ((clientX: number, clientY: number, ndc?: THREE.Vector2) => (THREE.Vector3 | { point: THREE.Vector3 } | null)) | null
   * }} [options]
   */
  constructor(camera, domElement = null, options = {}) {
    /** @type {THREE.PerspectiveCamera | THREE.OrthographicCamera} */
    this.object = camera;
    this.domElement = domElement || null;
    this.target = options.target ? options.target.clone() : new THREE.Vector3();

    this._enabled = true;
    this.enableDamping = true;
    this.dampingFactor = 0.08;
    this.enableRotate = true;
    this.enablePan = true;
    this.enableZoom = true;
    this.screenSpacePanning = true;
    this.autoRotate = false;
    this.autoRotateSpeed = 2.0;

    this.minDistance = 0.001;
    this.maxDistance = Infinity;
    this.minZoom = 0.01;
    this.maxZoom = 100.0;
    this.minPolarAngle = 0.05;
    this.maxPolarAngle = Math.PI - 0.05;

    /** @type {{ LEFT: number | null, MIDDLE: number | null, RIGHT: number | null }} */
    this.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: null
    };

    /** @type {'free' | 'turntable'} */
    this._orbitMode = options.orbitMode === 'turntable' ? 'turntable' : 'free';
    /** @type {'mouse' | 'trackpad'} */
    this._inputMode = String(options.inputMode || '').toLowerCase() === 'trackpad' ? 'trackpad' : 'mouse';
    this._upAxis = options.upAxis ? options.upAxis.clone().normalize() : new THREE.Vector3(0, 1, 0);
    if (this._upAxis.lengthSq() < 1e-8) this._upAxis.set(0, 1, 0);

    /** @type {((clientX: number, clientY: number, ndc?: THREE.Vector2) => any) | null} */
    this._raycastProvider = typeof options.raycastProvider === 'function' ? options.raycastProvider : null;

    /** @type {Map<string, Set<Function>>} */
    this._listeners = new Map();

    // Pending delta accumulators for smooth damping
    this._pendingYaw = 0;
    this._pendingPitch = 0;
    this._pendingPanX = 0;
    this._pendingPanY = 0;

    // Active pointer drag state
    /** @type {number | null} */
    this._activeAction = null;
    /** @type {number | null} */
    this._activePointerId = null;
    this._lastClientX = 0;
    this._lastClientY = 0;

    this._raycaster = new THREE.Raycaster();
    this._tmpPlane = new THREE.Plane();
    this._tmpVecA = new THREE.Vector3();
    this._tmpVecB = new THREE.Vector3();

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onWheel = this._handleWheel.bind(this);

    if (this.domElement && typeof this.domElement.addEventListener === 'function') {
      // Strictly bubble phase (false) so capture-phase CAD tools intercept first
      this.domElement.addEventListener('pointerdown', this._onPointerDown, false);
      this.domElement.addEventListener('pointermove', this._onPointerMove, false);
      this.domElement.addEventListener('pointerup', this._onPointerUp, false);
      this.domElement.addEventListener('pointercancel', this._onPointerUp, false);
      this.domElement.addEventListener('wheel', this._onWheel, { passive: false });
    }
  }

  /** @returns {boolean} */
  get enabled() {
    return this._enabled;
  }

  /** @param {boolean} val */
  set enabled(val) {
    this._enabled = Boolean(val);
    if (!this._enabled) {
      this._cancelDrag();
    }
  }

  /**
   * Set orbit mode ('free' trackball CAD tumble or 'turntable' up-axis locked).
   * @param {'free' | 'turntable' | string} mode
   */
  setOrbitMode(mode) {
    const next = String(mode || '').toLowerCase() === 'turntable' ? 'turntable' : 'free';
    this._orbitMode = next;
    if (next === 'turntable' && this.object) {
      this.object.up.copy(this._upAxis);
      this.object.lookAt(this.target);
      this._dispatch('change');
    }
    return this._orbitMode;
  }

  /** @returns {'free' | 'turntable'} */
  getOrbitMode() {
    return this._orbitMode;
  }

  /**
   * Set pointer/wheel input mode ('mouse' default | 'trackpad' 2-finger orbit).
   * @param {'mouse' | 'trackpad' | string} mode
   * @returns {'mouse' | 'trackpad'}
   */
  setInputMode(mode) {
    const next = String(mode || '').toLowerCase() === 'trackpad' ? 'trackpad' : 'mouse';
    this._inputMode = next;
    this._dispatch('inputModeChanged', { mode: this._inputMode });
    return this._inputMode;
  }

  /** @returns {'mouse' | 'trackpad'} */
  getInputMode() {
    return this._inputMode;
  }

  /**
   * Set active world up-axis vector for turntable orbit and auto-rotate.
   * @param {THREE.Vector3 | readonly number[]} vec3
   */
  setUpAxisVector(vec3) {
    let next = null;
    if (vec3 instanceof THREE.Vector3) {
      next = vec3.clone();
    } else if (Array.isArray(vec3) && vec3.length >= 3) {
      next = new THREE.Vector3(Number(vec3[0]) || 0, Number(vec3[1]) || 0, Number(vec3[2]) || 0);
    }
    if (!next || next.lengthSq() < 1e-8) return this._upAxis.clone();
    this._upAxis.copy(next.normalize());
    if (this._orbitMode === 'turntable' && this.object) {
      this.object.up.copy(this._upAxis);
      this.object.lookAt(this.target);
    }
    return this._upAxis.clone();
  }

  /** @returns {THREE.Vector3} */
  getUpAxisVector() {
    return this._upAxis.clone();
  }

  /**
   * Register a raycast provider for Cursor-Locked Zoom: (clientX, clientY, ndc) => Vector3 | { point } | null.
   * @param {((clientX: number, clientY: number, ndc?: THREE.Vector2) => any) | null} fn
   */
  setRaycastProvider(fn) {
    this._raycastProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * @param {string} type
   * @param {Function} fn
   */
  addEventListener(type, fn) {
    if (typeof type !== 'string' || typeof fn !== 'function') return;
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(fn);
  }

  /**
   * @param {string} type
   * @param {Function} fn
   */
  removeEventListener(type, fn) {
    const set = this._listeners.get(type);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) this._listeners.delete(type);
  }

  /**
   * @param {string} type
   * @param {any} [payload]
   */
  _dispatch(type, payload) {
    const set = this._listeners.get(type);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      fn({ type, target: this, ...(payload || {}) });
    }
  }

  _cancelDrag() {
    if (
      this._activePointerId !== null &&
      this.domElement &&
      typeof this.domElement.releasePointerCapture === 'function'
    ) {
      try {
        this.domElement.releasePointerCapture(this._activePointerId);
      } catch (_) {
        // Ignore when capture wasn't acquired or mock element throws
      }
    }
    this._activeAction = null;
    this._activePointerId = null;
  }

  /** @param {PointerEvent} e */
  _handlePointerDown(e) {
    if (!this._enabled || !e) return;

    // Never handle right-click (button 2)
    if (e.button === 2) return;

    let action = null;
    if (e.button === 0) {
      // Layer 1 (always active): Alt+Left-Drag or Shift+Left-Drag rotates even in mouse mode
      if (e.altKey === true || (e.shiftKey === true && !e.ctrlKey && !e.metaKey)) {
        action = THREE.MOUSE.ROTATE;
      } else {
        action = this.mouseButtons?.LEFT ?? null;
      }
    } else if (e.button === 1) {
      // CATIA-style pan gesture: Ctrl + Middle-Drag pans
      action = e.ctrlKey === true ? THREE.MOUSE.PAN : (this.mouseButtons?.MIDDLE ?? null);
    } else if (e.pointerType === 'touch') {
      action = this.mouseButtons?.MIDDLE ?? THREE.MOUSE.ROTATE;
    }

    if (action !== THREE.MOUSE.PAN && action !== THREE.MOUSE.ROTATE) {
      return;
    }
    if (action === THREE.MOUSE.ROTATE && !this.enableRotate) return;
    if (action === THREE.MOUSE.PAN && !this.enablePan) return;

    this._activeAction = action;
    this._activePointerId = e.pointerId !== undefined ? e.pointerId : null;
    this._lastClientX = Number(e.clientX) || 0;
    this._lastClientY = Number(e.clientY) || 0;

    if (
      this._activePointerId !== null &&
      this.domElement &&
      typeof this.domElement.setPointerCapture === 'function'
    ) {
      try {
        this.domElement.setPointerCapture(this._activePointerId);
      } catch (_) {
        // Ignore in headless/mock environments
      }
    }
    this._dispatch('start');
  }

  /** @param {PointerEvent} e */
  _handlePointerMove(e) {
    if (!this._enabled || !e || this._activeAction === null) return;
    if (e.button === 2) return;
    if (
      this._activePointerId !== null &&
      e.pointerId !== undefined &&
      e.pointerId !== this._activePointerId
    ) {
      return;
    }

    const cx = Number(e.clientX) || 0;
    const cy = Number(e.clientY) || 0;
    const dx = cx - this._lastClientX;
    const dy = cy - this._lastClientY;
    this._lastClientX = cx;
    this._lastClientY = cy;

    if (dx === 0 && dy === 0) return;

    const bounds = getElementBounds(this.domElement);

    if (this._activeAction === THREE.MOUSE.ROTATE && this.enableRotate) {
      const rotScale = (2 * Math.PI) / Math.max(bounds.height, 200);
      this._pendingYaw += -dx * rotScale;
      this._pendingPitch += -dy * rotScale;
      if (!this.enableDamping) {
        this.update();
      }
    } else if (this._activeAction === THREE.MOUSE.PAN && this.enablePan) {
      this._pendingPanX += dx;
      this._pendingPanY += dy;
      if (!this.enableDamping) {
        this.update();
      }
    }
  }

  /** @param {PointerEvent} e */
  _handlePointerUp(e) {
    if (this._activeAction === null) return;
    if (
      this._activePointerId !== null &&
      e &&
      e.pointerId !== undefined &&
      e.pointerId !== this._activePointerId
    ) {
      return;
    }
    this._cancelDrag();
    this._dispatch('end');
  }

  /** @param {WheelEvent} e */
  _handleWheel(e) {
    if (!this._enabled || !e) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();

    let dx = Number(e.deltaX) || 0;
    let dy = Number(e.deltaY) || 0;
    if (e.deltaMode === 1) {
      dx *= 32;
      dy *= 32;
    } else if (e.deltaMode === 2) {
      dx *= 400;
      dy *= 400;
    }

    // Layer 1 (always active): Precision Touchpad two-finger pinch fires wheel with ctrlKey=true
    if (e.ctrlKey === true) {
      if (!this.enableZoom || dy === 0) return;
      const rawPinch = Math.pow(0.985, dy);
      const scaleFactor = THREE.MathUtils.clamp(rawPinch, 0.65, 1.5);
      this._zoomAtCursor(scaleFactor, e.clientX, e.clientY);
      return;
    }

    // Layer 2: Explicit trackpad mode routes 2-finger slide to orbit and Shift+slide to pan
    if (this._inputMode === 'trackpad') {
      if (dx === 0 && dy === 0) return;
      if (e.shiftKey === true) {
        if (!this.enablePan) return;
        this._pendingPanX += -dx;
        this._pendingPanY += -dy;
        if (!this.enableDamping) {
          this.update();
        } else {
          this._dispatch('start');
          this._dispatch('change');
        }
        return;
      }
      if (!this.enableRotate) return;
      const bounds = getElementBounds(this.domElement);
      const rotScale = (1.6 * Math.PI) / Math.max(bounds.height, 240);
      this._pendingYaw += -dx * rotScale;
      this._pendingPitch += -dy * rotScale;
      if (!this.enableDamping) {
        this.update();
      } else {
        this._dispatch('start');
        this._dispatch('change');
      }
      return;
    }

    if (!this.enableZoom || dy === 0) return;
    // Negative deltaY (scroll up) magnifies (> 1); positive deltaY (scroll down) zooms out (< 1)
    const rawFactor = Math.pow(0.95, dy / 100);
    const scaleFactor = THREE.MathUtils.clamp(rawFactor, 0.5, 2.0);
    this._zoomAtCursor(scaleFactor, e.clientX, e.clientY);
  }

  /**
   * Compute a stable orthogonal camera up vector from camera state.
   * @param {THREE.Vector3} camBack
   */
  _resolveSafeCameraUp(camBack) {
    const cam = this.object;
    const candidate = cam.up ? cam.up.clone() : new THREE.Vector3(0, 1, 0);
    candidate.addScaledVector(camBack, -candidate.dot(camBack));
    if (candidate.lengthSq() > 1e-6) {
      return candidate.normalize();
    }
    const quatUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    quatUp.addScaledVector(camBack, -quatUp.dot(camBack));
    if (quatUp.lengthSq() > 1e-6) {
      return quatUp.normalize();
    }
    const fallback = Math.abs(camBack.z) < 0.9 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(1, 0, 0);
    return fallback.addScaledVector(camBack, -fallback.dot(camBack)).normalize();
  }

  /**
   * Apply incremental orbit rotation immediately around camera axes (free) or active up axis (turntable).
   * @param {number} yawRad
   * @param {number} pitchRad
   */
  _applyOrbitDelta(yawRad, pitchRad) {
    const cam = this.object;
    if (!cam) return false;
    if (Math.abs(yawRad) < 1e-9 && Math.abs(pitchRad) < 1e-9) return false;

    const offset = cam.position.clone().sub(this.target);
    let dist = offset.length();
    if (dist < 1e-6) {
      offset.set(0, 0, Math.max(this.minDistance || 1, 1));
      dist = offset.length();
    }

    if (this._orbitMode === 'turntable') {
      const u = this._upAxis;
      const qBasis = new THREE.Quaternion().setFromUnitVectors(u, _WORLD_Y);
      const qBasisInv = qBasis.clone().invert();
      const localOffset = offset.clone().applyQuaternion(qBasis);

      let radius = localOffset.length();
      if (/** @type {any} */ (cam).isPerspectiveCamera) {
        radius = THREE.MathUtils.clamp(radius, this.minDistance, this.maxDistance);
      }
      let theta = Math.atan2(localOffset.x, localOffset.z);
      let phi = Math.acos(THREE.MathUtils.clamp(localOffset.y / radius, -1, 1));

      theta += yawRad;
      phi += pitchRad;
      const minP = Math.max(1e-4, this.minPolarAngle);
      const maxP = Math.min(Math.PI - 1e-4, this.maxPolarAngle);
      phi = THREE.MathUtils.clamp(phi, minP, maxP);

      const sinPhiR = Math.sin(phi) * radius;
      localOffset.set(
        sinPhiR * Math.sin(theta),
        Math.cos(phi) * radius,
        sinPhiR * Math.cos(theta)
      );
      offset.copy(localOffset).applyQuaternion(qBasisInv);
      cam.position.copy(this.target).add(offset);
      cam.up.copy(u);
      cam.lookAt(this.target);
      cam.updateMatrixWorld(true);
      return true;
    }

    // Free CAD Trackball / Arcball Tumble (zero polar clamp)
    const camBack = offset.clone().normalize();
    const camUp = this._resolveSafeCameraUp(camBack);
    const camRight = new THREE.Vector3().crossVectors(camUp, camBack).normalize();

    const qYaw = new THREE.Quaternion().setFromAxisAngle(camUp, yawRad);
    const qPitch = new THREE.Quaternion().setFromAxisAngle(camRight, pitchRad);
    const qDelta = new THREE.Quaternion().multiplyQuaternions(qYaw, qPitch);

    offset.applyQuaternion(qDelta);
    camUp.applyQuaternion(qDelta).normalize();

    if (/** @type {any} */ (cam).isPerspectiveCamera) {
      const clampedDist = THREE.MathUtils.clamp(offset.length(), this.minDistance, this.maxDistance);
      offset.setLength(clampedDist);
    }

    const nextBack = offset.clone().normalize();
    camUp.addScaledVector(nextBack, -camUp.dot(nextBack));
    if (camUp.lengthSq() < 1e-6) {
      camUp.copy(this._resolveSafeCameraUp(nextBack));
    } else {
      camUp.normalize();
    }

    const lookMat = new THREE.Matrix4().lookAt(offset, _ORIGIN, camUp);
    cam.position.copy(this.target).add(offset);
    cam.up.copy(camUp);
    cam.quaternion.setFromRotationMatrix(lookMat);
    cam.updateMatrixWorld(true);
    return true;
  }

  /**
   * Apply screen-space pan in pixel units.
   * @param {number} dxPx
   * @param {number} dyPx
   */
  _applyPanDelta(dxPx, dyPx) {
    const cam = this.object;
    if (!cam) return false;
    if (Math.abs(dxPx) < 1e-6 && Math.abs(dyPx) < 1e-6) return false;

    const bounds = getElementBounds(this.domElement);
    cam.updateMatrixWorld(true);

    const camRight = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    const camUp = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();

    let worldDx = 0;
    let worldDy = 0;

    if (/** @type {any} */ (cam).isOrthographicCamera) {
      const ortho = /** @type {THREE.OrthographicCamera} */ (cam);
      const zoom = ortho.zoom > 0 ? ortho.zoom : 1;
      const worldW = (ortho.right - ortho.left) / zoom;
      const worldH = (ortho.top - ortho.bottom) / zoom;
      worldDx = -dxPx * (worldW / bounds.width);
      worldDy = dyPx * (worldH / bounds.height);
    } else {
      const persp = /** @type {THREE.PerspectiveCamera} */ (cam);
      const dist = Math.max(cam.position.distanceTo(this.target), 1e-4);
      const halfSpan = dist * Math.tan(((persp.fov || 45) * Math.PI / 180) * 0.5);
      const worldPerPx = (2 * halfSpan) / bounds.height;
      worldDx = -dxPx * worldPerPx;
      worldDy = dyPx * worldPerPx;
    }

    const panOffset = new THREE.Vector3()
      .addScaledVector(camRight, worldDx)
      .addScaledVector(camUp, worldDy);

    cam.position.add(panOffset);
    this.target.add(panOffset);
    cam.updateMatrixWorld(true);
    return true;
  }

  /**
   * Zoom keeping the raycasted 3D world point (or target plane fallback) locked at the same NDC pixel.
   * @param {number} scaleFactor >1 zooms in (magnifies), <1 zooms out
   * @param {number} [clientX]
   * @param {number} [clientY]
   */
  _zoomAtCursor(scaleFactor, clientX, clientY) {
    const cam = this.object;
    if (!cam || !Number.isFinite(scaleFactor) || scaleFactor <= 0) return false;
    if (Math.abs(scaleFactor - 1) < 1e-8) return false;

    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    let ndcX = 0;
    let ndcY = 0;
    const hasCoords = typeof clientX === 'number' && typeof clientY === 'number' &&
      Number.isFinite(clientX) && Number.isFinite(clientY);

    if (hasCoords) {
      const bounds = getElementBounds(this.domElement);
      ndcX = ((clientX - bounds.left) / bounds.width) * 2 - 1;
      ndcY = -((clientY - bounds.top) / bounds.height) * 2 + 1;
    }
    const ndcVec = new THREE.Vector2(ndcX, ndcY);

    /** @type {THREE.Vector3 | null} */
    let pivot = null;
    if (hasCoords && this._raycastProvider) {
      const hit = this._raycastProvider(clientX, clientY, ndcVec);
      const pt = hit && hit.isVector3 ? hit : (hit && hit.point && hit.point.isVector3 ? hit.point : null);
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z)) {
        pivot = pt.clone();
      }
    }

    const viewDir = new THREE.Vector3();
    cam.getWorldDirection(viewDir);
    if (viewDir.lengthSq() < 1e-8) viewDir.set(0, 0, -1);
    viewDir.normalize();

    if (!pivot) {
      this._raycaster.setFromCamera(ndcVec, cam);
      this._tmpPlane.setFromNormalAndCoplanarPoint(viewDir, this.target);
      const hitPt = new THREE.Vector3();
      if (this._raycaster.ray.intersectPlane(this._tmpPlane, hitPt)) {
        pivot = hitPt;
      } else {
        pivot = this.target.clone();
      }
    }

    if (/** @type {any} */ (cam).isOrthographicCamera) {
      const ortho = /** @type {THREE.OrthographicCamera} */ (cam);
      const oldZoom = ortho.zoom > 0 ? ortho.zoom : 1;
      const minZ = Math.max(this.minZoom || 0.01, 1e-4);
      const maxZ = Math.max(this.maxZoom || 100.0, minZ);
      const newZoom = THREE.MathUtils.clamp(oldZoom * scaleFactor, minZ, maxZ);
      if (Math.abs(newZoom - oldZoom) < 1e-9) return false;

      const ndcBefore = pivot.clone().project(ortho);
      ortho.zoom = newZoom;
      ortho.updateProjectionMatrix();
      const ndcAfter = pivot.clone().project(ortho);

      const worldBefore = this._tmpVecA.set(ndcBefore.x, ndcBefore.y, ndcAfter.z).unproject(ortho);
      const worldAfter = this._tmpVecB.set(ndcAfter.x, ndcAfter.y, ndcAfter.z).unproject(ortho);
      const shift = worldAfter.clone().sub(worldBefore);

      ortho.position.add(shift);
      this.target.add(shift);
      ortho.updateMatrixWorld(true);
      this._dispatch('change');
      return true;
    }

    // Perspective camera: scale both (camPos - pivot) and (target - pivot) identically so NDC cancels
    const forwardDot = pivot.clone().sub(cam.position).dot(viewDir);
    if (forwardDot <= 1e-4) {
      this._raycaster.setFromCamera(ndcVec, cam);
      this._tmpPlane.setFromNormalAndCoplanarPoint(viewDir, this.target);
      const fallbackPt = new THREE.Vector3();
      if (this._raycaster.ray.intersectPlane(this._tmpPlane, fallbackPt)) {
        pivot = fallbackPt;
      } else {
        pivot = this.target.clone();
      }
    }

    const curDist = Math.max(cam.position.distanceTo(this.target), 1e-6);
    const minD = Math.max(this.minDistance || 0.001, 1e-5);
    const maxD = Math.max(this.maxDistance || Infinity, minD);
    const desiredDist = THREE.MathUtils.clamp(curDist / scaleFactor, minD, maxD);
    const invScale = desiredDist / curDist;
    if (Math.abs(invScale - 1) < 1e-9) return false;

    const camOffset = cam.position.clone().sub(pivot);
    const targetOffset = this.target.clone().sub(pivot);
    cam.position.copy(pivot).addScaledVector(camOffset, invScale);
    this.target.copy(pivot).addScaledVector(targetOffset, invScale);
    cam.updateMatrixWorld(true);
    this._dispatch('change');
    return true;
  }

  /**
   * Keyboard navigation helper: incrementally orbit camera by yawRad and pitchRad.
   * @param {number} yawRad
   * @param {number} pitchRad
   */
  nudgeOrbit(yawRad, pitchRad = 0) {
    if (!this._enabled || !this.enableRotate) return false;
    const changed = this._applyOrbitDelta(Number(yawRad) || 0, Number(pitchRad) || 0);
    if (changed) this._dispatch('change');
    return changed;
  }

  /**
   * Keyboard navigation helper: zoom by magnification factor (>1 zooms in, <1 zooms out).
   * @param {number} factor
   * @param {number} [clientX]
   * @param {number} [clientY]
   */
  nudgeZoom(factor, clientX, clientY) {
    if (!this._enabled || !this.enableZoom) return false;
    return this._zoomAtCursor(Number(factor) || 1, clientX, clientY);
  }

  /**
   * Advance damping and auto-rotation. Returns true if camera state updated.
   */
  update() {
    const cam = this.object;
    if (!cam) return false;

    let changed = false;
    const damp = this.enableDamping
      ? THREE.MathUtils.clamp(Number(this.dampingFactor) || 0.08, 0.02, 1.0)
      : 1.0;

    if (Math.abs(this._pendingYaw) > 1e-6 || Math.abs(this._pendingPitch) > 1e-6) {
      const stepYaw = this.enableDamping ? this._pendingYaw * damp : this._pendingYaw;
      const stepPitch = this.enableDamping ? this._pendingPitch * damp : this._pendingPitch;
      this._pendingYaw -= stepYaw;
      this._pendingPitch -= stepPitch;
      if (Math.abs(this._pendingYaw) < 1e-6) this._pendingYaw = 0;
      if (Math.abs(this._pendingPitch) < 1e-6) this._pendingPitch = 0;

      if (this._applyOrbitDelta(stepYaw, stepPitch)) {
        changed = true;
      }
    } else {
      this._pendingYaw = 0;
      this._pendingPitch = 0;
    }

    if (Math.abs(this._pendingPanX) > 1e-4 || Math.abs(this._pendingPanY) > 1e-4) {
      const stepPanX = this.enableDamping ? this._pendingPanX * damp : this._pendingPanX;
      const stepPanY = this.enableDamping ? this._pendingPanY * damp : this._pendingPanY;
      this._pendingPanX -= stepPanX;
      this._pendingPanY -= stepPanY;
      if (Math.abs(this._pendingPanX) < 1e-4) this._pendingPanX = 0;
      if (Math.abs(this._pendingPanY) < 1e-4) this._pendingPanY = 0;

      if (this._applyPanDelta(stepPanX, stepPanY)) {
        changed = true;
      }
    } else {
      this._pendingPanX = 0;
      this._pendingPanY = 0;
    }

    if (this.autoRotate && this._enabled && this._activeAction !== THREE.MOUSE.ROTATE) {
      const autoAngle = (2 * Math.PI / 60 / 60) * (Number(this.autoRotateSpeed) || 2.0);
      if (Math.abs(autoAngle) > 1e-8) {
        const qAuto = new THREE.Quaternion().setFromAxisAngle(this._upAxis, -autoAngle);
        const offset = cam.position.clone().sub(this.target).applyQuaternion(qAuto);
        cam.position.copy(this.target).add(offset);
        cam.up.applyQuaternion(qAuto).normalize();
        const back = offset.clone().normalize();
        const safeUp = this._resolveSafeCameraUp(back);
        cam.up.copy(safeUp);
        const lookMat = new THREE.Matrix4().lookAt(offset, _ORIGIN, safeUp);
        cam.quaternion.setFromRotationMatrix(lookMat);
        cam.updateMatrixWorld(true);
        changed = true;
      }
    }

    if (!changed) {
      // Keep camera aimed at target if external code moved position/target directly
      const offset = cam.position.clone().sub(this.target);
      if (offset.lengthSq() > 1e-10) {
        const back = offset.clone().normalize();
        const safeUp = this._resolveSafeCameraUp(back);
        cam.up.copy(safeUp);
        const lookMat = new THREE.Matrix4().lookAt(offset, _ORIGIN, safeUp);
        cam.quaternion.setFromRotationMatrix(lookMat);
        cam.updateMatrixWorld(true);
      }
    }

    if (changed) {
      this._dispatch('change');
    }
    return changed;
  }

  dispose() {
    this._cancelDrag();
    if (this.domElement && typeof this.domElement.removeEventListener === 'function') {
      this.domElement.removeEventListener('pointerdown', this._onPointerDown, false);
      this.domElement.removeEventListener('pointermove', this._onPointerMove, false);
      this.domElement.removeEventListener('pointerup', this._onPointerUp, false);
      this.domElement.removeEventListener('pointercancel', this._onPointerUp, false);
      this.domElement.removeEventListener('wheel', this._onWheel, false);
    }
    this._listeners.clear();
    this._raycastProvider = null;
  }
}

/**
 * Factory helper for creating a CadOrbitController instance.
 * @param {THREE.PerspectiveCamera | THREE.OrthographicCamera} camera
 * @param {any} [domElement=null]
 * @param {ConstructorParameters<typeof CadOrbitController>[2]} [options]
 */
export function createCadOrbitController(camera, domElement = null, options = {}) {
  return new CadOrbitController(camera, domElement, options);
}
