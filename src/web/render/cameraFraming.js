/**
 * QuickLook CAD Studio v4 - Camera Framing, Active Viewport Inset & Standard Views (Three.js 0.187.0)
 *
 * - Active viewport inset via camera.setViewOffset so open right inspector drawers never cover the model.
 * - Unobstructed-width computeSafeCameraDistance().
 * - Clean exported actions for toolbar & hotkeys 1-4, R/F, O:
 *   fitView(), setStandardView('iso'|'top'|'front'|'right'), setProjectionMode('ortho'|'persp'), setAutoRotate(bool).
 */

import * as THREE from 'three';

const VIEWPORT_INSET_DURATION_MS = 200;

/** @type {Record<string, [number, number, number]>} */
export const STANDARD_VIEW_DIRECTIONS = Object.freeze({
  iso: [1, 0.85, 1],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0]
});

/**
 * Compute viewport dimensions safely in both browser and headless Node environments.
 * @param {{ width?: number, height?: number }} [override]
 */
export function getViewportDimensions(override) {
  const w = (override && override.width > 0)
    ? override.width
    : ((typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280);
  const h = (override && override.height > 0)
    ? override.height
    : ((typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800);
  return { width: Math.max(1, w), height: Math.max(1, h) };
}

/**
 * Detect active right inspector drawer width from DOM if present.
 */
export function detectActiveDrawerInsetPx() {
  if (typeof document === 'undefined') return 0;
  const bodyOpen = Boolean(document.body && document.body.classList && document.body.classList.contains('drawer-open'));
  const drawerEl = typeof document.getElementById === 'function' ? document.getElementById('inspector-drawer') : null;
  const drawerOpen = Boolean(drawerEl && drawerEl.classList && drawerEl.classList.contains('open'));
  if (!bodyOpen && !drawerOpen) return 0;

  let width = 360;
  if (drawerEl) {
    const rectW = typeof drawerEl.getBoundingClientRect === 'function' ? drawerEl.getBoundingClientRect().width : 0;
    const offsetW = typeof drawerEl.offsetWidth === 'number' ? drawerEl.offsetWidth : 0;
    if (rectW > 40) width = Math.round(rectW);
    else if (offsetW > 40) width = Math.round(offsetW);
  }
  const { width: fullW } = getViewportDimensions();
  return Math.max(0, Math.min(width, Math.max(0, fullW - 240)));
}

/**
 * Apply active right-drawer inset to a camera via setViewOffset / clearViewOffset.
 * @param {THREE.PerspectiveCamera | THREE.OrthographicCamera | null} cam
 * @param {number} insetPx
 * @param {{ width?: number, height?: number }} [viewport]
 */
export function applyViewportInsetToCamera(cam, insetPx, viewport) {
  if (!cam) return;
  const { width: w, height: h } = getViewportDimensions(viewport);
  const clamped = Math.max(0, Math.min(Number(insetPx) || 0, Math.max(0, w - 240)));

  if (clamped > 0.5) {
    if (typeof cam.setViewOffset === 'function') {
      cam.setViewOffset(w, h, Math.round(clamped / 2), 0, w, h);
    }
  } else if (typeof cam.clearViewOffset === 'function') {
    cam.clearViewOffset();
  }

  if (typeof cam.updateProjectionMatrix === 'function') {
    cam.updateProjectionMatrix();
  }
}

/**
 * Compute camera distance so bounding sphere fits completely inside BOTH vertical and
 * unobstructed horizontal frustum planes (accounting for right inspector drawer width).
 *
 * @param {THREE.Box3} targetBox
 * @param {number} [padding=1.25]
 * @param {{ camera?: THREE.Camera | null, insetPx?: number, width?: number, height?: number }} [opts]
 */
export function computeSafeCameraDistance(targetBox, padding = 1.25, opts = {}) {
  if (!targetBox || targetBox.isEmpty()) return 100;
  const sphere = new THREE.Sphere();
  targetBox.getBoundingSphere(sphere);
  const radius = Math.max(sphere.radius, 1.0);

  const cam = /** @type {any} */ (opts.camera);
  const fov = (cam && cam.isPerspectiveCamera && cam.fov) ? cam.fov : 45;
  const { width: fullW, height: fullH } = getViewportDimensions(opts);
  const activeDrawerPx = typeof opts.insetPx === 'number' ? Math.max(0, opts.insetPx) : detectActiveDrawerInsetPx();
  const visibleWidth = Math.max(240, fullW - activeDrawerPx);
  const visibleAspect = Math.max(visibleWidth / fullH, 0.1);
  const vFovRad = fov * (Math.PI / 180);
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * visibleAspect);

  const distV = radius / Math.sin(vFovRad / 2);
  const distH = radius / Math.sin(hFovRad / 2);
  return Math.max(distV, distH, 10) * padding;
}

/**
 * Create a camera framing controller bound to a viewport context.
 * @param {{
 *   getCamera: () => (THREE.PerspectiveCamera | THREE.OrthographicCamera | null),
 *   setCamera: (cam: THREE.PerspectiveCamera | THREE.OrthographicCamera) => void,
 *   getPerspCamera: () => (THREE.PerspectiveCamera | null),
 *   setPerspCamera: (cam: THREE.PerspectiveCamera) => void,
 *   getOrthoCamera: () => (THREE.OrthographicCamera | null),
 *   setOrthoCamera: (cam: THREE.OrthographicCamera) => void,
 *   getControls: () => any,
 *   getModelGroup: () => (THREE.Object3D | null),
 *   getRenderer?: () => (THREE.WebGLRenderer | null),
 *   getUpAxisController?: () => any,
 *   upAxisController?: any,
 *   store?: any,
 *   requestRender?: (frames?: number) => void,
 *   onCameraSwitched?: (mode: 'ortho' | 'persp', cam: THREE.Camera) => void,
 *   onAutoFit?: (box: THREE.Box3, center: THREE.Vector3, size: THREE.Vector3, distance: number) => void,
 *   onViewCubeUpdate?: () => void
 * }} ctx
 */
export function createCameraFraming(ctx) {
  let currentViewportInsetPx = 0;
  let targetViewportInsetPx = 0;
  let insetAnimStartPx = 0;
  let insetAnimStartTime = 0;
  let insetAnimActive = false;

  let isAutoRotateActive = false;
  let currentModelCenter = new THREE.Vector3();
  let currentModelDistance = 100;
  const initialCameraState = {
    position: new THREE.Vector3(100, 100, 100),
    target: new THREE.Vector3(0, 0, 0)
  };

  /** @type {{ reqId: number, prevDamping: boolean } | null} */
  let activeCameraTween = null;

  /** @type {Map<number, { slot: number, label: string, position: [number, number, number], target: [number, number, number], up: [number, number, number], zoom: number, isOrtho: boolean, savedAt: number }>} */
  const bookmarksBySlot = new Map();

  const requestRender = ctx.requestRender || (() => {});

  function getUpController() {
    if (typeof ctx.getUpAxisController === 'function') return ctx.getUpAxisController();
    return ctx.upAxisController || null;
  }

  /** @returns {Record<string, THREE.Vector3>} */
  function getActiveStandardViews() {
    const upCtrl = getUpController();
    if (upCtrl && typeof upCtrl.getStandardViews === 'function') {
      return upCtrl.getStandardViews();
    }
    return {
      iso: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.iso).normalize(),
      top: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.top),
      bottom: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.bottom),
      front: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.front),
      back: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.back),
      right: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.right),
      left: new THREE.Vector3(...STANDARD_VIEW_DIRECTIONS.left),
      up: new THREE.Vector3(0, 1, 0)
    };
  }

  function getActiveUpVector() {
    const upCtrl = getUpController();
    if (upCtrl && typeof upCtrl.getEffectiveUpVector === 'function') {
      return upCtrl.getEffectiveUpVector();
    }
    return new THREE.Vector3(0, 1, 0);
  }

  /**
   * Ensure an up vector is strictly non-collinear with (eyePos - lookTarget) for Matrix4.lookAt.
   * @param {THREE.Vector3} eyePos
   * @param {THREE.Vector3} lookTarget
   * @param {THREE.Vector3} desiredUp
   */
  function resolveOrthogonalUp(eyePos, lookTarget, desiredUp) {
    const dir = eyePos.clone().sub(lookTarget);
    if (dir.lengthSq() < 1e-10) {
      return desiredUp && desiredUp.lengthSq() > 1e-8 ? desiredUp.clone().normalize() : new THREE.Vector3(0, 1, 0);
    }
    dir.normalize();
    const base = desiredUp && desiredUp.lengthSq() > 1e-8 ? desiredUp.clone().normalize() : getActiveUpVector();
    const proj = base.clone().addScaledVector(dir, -base.dot(dir));
    if (proj.lengthSq() > 1e-6) {
      return proj.normalize();
    }
    const views = getActiveStandardViews();
    const fallback = dir.dot(views.up) >= 0 ? views.front.clone().negate() : views.front.clone();
    fallback.addScaledVector(dir, -fallback.dot(dir));
    if (fallback.lengthSq() > 1e-6) return fallback.normalize();
    const alt = Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(1, 0, 0);
    return alt.addScaledVector(dir, -alt.dot(dir)).normalize();
  }

  function applyInsetToAllCameras(insetPx, viewport) {
    const ortho = ctx.getOrthoCamera();
    const persp = ctx.getPerspCamera();
    const active = ctx.getCamera();
    if (ortho) applyViewportInsetToCamera(ortho, insetPx, viewport);
    if (persp) applyViewportInsetToCamera(persp, insetPx, viewport);
    if (active && active !== ortho && active !== persp) {
      applyViewportInsetToCamera(active, insetPx, viewport);
    }
  }

  /**
   * @param {number} drawerPx
   * @param {boolean} [immediate=false]
   * @param {{ width?: number, height?: number }} [viewport]
   */
  function setActiveViewportInset(drawerPx, immediate = false, viewport) {
    const { width: fullW } = getViewportDimensions(viewport);
    const clamped = Math.max(0, Math.min(Number(drawerPx) || 0, Math.max(0, fullW - 240)));

    if (immediate === true || typeof requestAnimationFrame !== 'function') {
      targetViewportInsetPx = clamped;
      currentViewportInsetPx = clamped;
      insetAnimActive = false;
      applyInsetToAllCameras(currentViewportInsetPx, viewport);
      requestRender(3);
      return currentViewportInsetPx;
    }

    if (
      Math.abs(clamped - targetViewportInsetPx) < 0.5 &&
      (insetAnimActive || Math.abs(clamped - currentViewportInsetPx) < 0.5)
    ) {
      applyInsetToAllCameras(currentViewportInsetPx, viewport);
      return targetViewportInsetPx;
    }

    insetAnimStartPx = currentViewportInsetPx;
    targetViewportInsetPx = clamped;
    insetAnimStartTime = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    insetAnimActive = true;
    requestRender(16);
    return targetViewportInsetPx;
  }

  /**
   * Advance smooth inset animation from the main render loop.
   * @param {number} [now]
   */
  function stepInsetAnimation(now) {
    if (!insetAnimActive) return false;
    const tNow = typeof now === 'number'
      ? now
      : ((typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now());
    const t = Math.min(1.0, Math.max(0.0, (tNow - insetAnimStartTime) / VIEWPORT_INSET_DURATION_MS));
    const ease = 1 - Math.pow(1 - t, 3);
    currentViewportInsetPx = insetAnimStartPx + (targetViewportInsetPx - insetAnimStartPx) * ease;
    applyInsetToAllCameras(currentViewportInsetPx);
    if (t >= 1.0) {
      currentViewportInsetPx = targetViewportInsetPx;
      insetAnimActive = false;
    }
    requestRender(2);
    return true;
  }

  /**
   * @param {THREE.Box3} targetBox
   * @param {number} [padding=1.25]
   * @param {{ width?: number, height?: number }} [viewport]
   */
  function safeDistance(targetBox, padding = 1.25, viewport) {
    const activeDrawerPx = targetViewportInsetPx > 0 ? targetViewportInsetPx : detectActiveDrawerInsetPx();
    return computeSafeCameraDistance(targetBox, padding, {
      camera: ctx.getCamera(),
      insetPx: activeDrawerPx,
      width: viewport?.width,
      height: viewport?.height
    });
  }

  /**
   * Spherical geodesic quaternion slerp camera tween (supports free tumble & arbitrary up axes).
   * @param {THREE.Vector3} targetPos
   * @param {THREE.Vector3 | null} targetLookAt
   * @param {THREE.Vector3 | null} [targetUp]
   * @param {number} [duration=350]
   * @param {number | null} [targetZoom=null]
   */
  function tweenCamera(targetPos, targetLookAt, targetUp = null, duration = 350, targetZoom = null) {
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!camera || !controls) return;

    if (activeCameraTween && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(activeCameraTween.reqId);
      controls.enableDamping = activeCameraTween.prevDamping;
      activeCameraTween = null;
    }

    const endTarget = targetLookAt ? targetLookAt.clone() : controls.target.clone();
    const adjustedTargetPos = targetPos.clone();
    const endDist = Math.max(adjustedTargetPos.distanceTo(endTarget), 0.001);

    const candidateUp = (targetUp && targetUp.lengthSq() > 1e-8)
      ? targetUp.clone().normalize()
      : getActiveUpVector();
    const safeDestUp = resolveOrthogonalUp(adjustedTargetPos, endTarget, candidateUp);
    const destMat = new THREE.Matrix4().lookAt(adjustedTargetPos, endTarget, safeDestUp);
    const destQuat = new THREE.Quaternion().setFromRotationMatrix(destMat);
    const finalCamUp = new THREE.Vector3(0, 1, 0).applyQuaternion(destQuat).normalize();

    // Immediate snap in headless environments or duration <= 0
    if (duration <= 0 || typeof requestAnimationFrame !== 'function') {
      camera.up.copy(finalCamUp);
      camera.position.copy(adjustedTargetPos);
      camera.quaternion.copy(destQuat);
      controls.target.copy(endTarget);
      if (/** @type {any} */ (camera).isOrthographicCamera && typeof targetZoom === 'number' && targetZoom > 0) {
        camera.zoom = targetZoom;
        camera.updateProjectionMatrix();
      }
      controls.update();
      camera.up.copy(finalCamUp);
      camera.quaternion.copy(destQuat);
      requestRender(2);
      if (ctx.onViewCubeUpdate) ctx.onViewCubeUpdate();
      return;
    }

    const prevDamping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();

    const startTarget = controls.target.clone();
    const startPos = camera.position.clone();
    const startDist = Math.max(startPos.distanceTo(startTarget), 0.001);
    const hasTargetZoom = Boolean(
      /** @type {any} */ (camera).isOrthographicCamera &&
      typeof targetZoom === 'number' &&
      Number.isFinite(targetZoom) &&
      targetZoom > 0
    );
    const startZoom = hasTargetZoom ? (camera.zoom || 1) : 1;

    const startQuat = camera.quaternion.clone();
    if (Number.isNaN(startQuat.x) || startQuat.lengthSq() < 1e-4) {
      const safeStartUp = resolveOrthogonalUp(startPos, startTarget, camera.up);
      const mStart = new THREE.Matrix4().lookAt(startPos, startTarget, safeStartUp);
      startQuat.setFromRotationMatrix(mStart);
    }

    const shortestDestQuat = destQuat.clone();
    if (startQuat.dot(shortestDestQuat) < 0) {
      shortestDestQuat.set(-shortestDestQuat.x, -shortestDestQuat.y, -shortestDestQuat.z, -shortestDestQuat.w);
    }

    const startTime = performance.now();

    function step(now) {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1.0);
      const ease = 1 - Math.pow(1 - progress, 3);

      const curQuat = startQuat.clone().slerp(shortestDestQuat, ease);
      const curDist = THREE.MathUtils.lerp(startDist, endDist, ease);
      const curTarget = startTarget.clone().lerp(endTarget, ease);

      const camDir = new THREE.Vector3(0, 0, 1).applyQuaternion(curQuat);
      const newPos = curTarget.clone().addScaledVector(camDir, curDist);
      const curUp = new THREE.Vector3(0, 1, 0).applyQuaternion(curQuat).normalize();

      camera.up.copy(curUp);
      camera.position.copy(newPos);
      camera.quaternion.copy(curQuat);
      controls.target.copy(curTarget);
      controls.update();
      camera.quaternion.copy(curQuat);
      camera.position.copy(newPos);
      camera.up.copy(curUp);

      if (hasTargetZoom) {
        camera.zoom = THREE.MathUtils.lerp(startZoom, /** @type {number} */ (targetZoom), ease);
        camera.updateProjectionMatrix();
      }

      requestRender(2);
      if (ctx.onViewCubeUpdate) ctx.onViewCubeUpdate();

      if (progress < 1.0) {
        activeCameraTween = { reqId: requestAnimationFrame(step), prevDamping };
      } else {
        camera.up.copy(finalCamUp);
        camera.quaternion.copy(destQuat);
        controls.enableDamping = prevDamping;
        controls.update();
        activeCameraTween = null;
        requestRender(2);
      }
    }

    activeCameraTween = { reqId: requestAnimationFrame(step), prevDamping };
  }

  /**
   * Switch between Orthographic and Perspective projection preserving apparent size and inset.
   * @param {'ortho' | 'persp' | 'orthographic' | 'perspective'} [mode]
   */
  function setProjectionMode(mode) {
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!camera || !controls) return null;

    const isCurrentlyPersp = Boolean(/** @type {any} */ (camera).isPerspectiveCamera);
    let shouldBeOrtho;
    if (mode) {
      const t = String(mode).toLowerCase();
      shouldBeOrtho = t === 'ortho' || t === 'orthographic';
    } else {
      shouldBeOrtho = isCurrentlyPersp;
    }

    const { width, height } = getViewportDimensions();
    const aspect = width / height;

    if (shouldBeOrtho && isCurrentlyPersp) {
      const perspCam = /** @type {THREE.PerspectiveCamera} */ (camera);
      let d = controls.target ? perspCam.position.distanceTo(controls.target) : 100;
      if (d <= 0.001) d = Math.max(currentModelDistance, 100);

      const fov = perspCam.fov || 45;
      const halfH = d * Math.tan((fov * Math.PI / 180) / 2);
      const halfW = halfH * aspect;
      const clipDist = Math.max(d * 10, 50000);

      let orthoCamera = ctx.getOrthoCamera();
      if (!orthoCamera) {
        orthoCamera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, -clipDist, clipDist);
        ctx.setOrthoCamera(orthoCamera);
      } else {
        orthoCamera.left = -halfW;
        orthoCamera.right = halfW;
        orthoCamera.top = halfH;
        orthoCamera.bottom = -halfH;
        orthoCamera.near = -clipDist;
        orthoCamera.far = clipDist;
      }

      orthoCamera.position.copy(perspCam.position);
      orthoCamera.rotation.copy(perspCam.rotation);
      orthoCamera.quaternion.copy(perspCam.quaternion);
      orthoCamera.up.copy(perspCam.up);
      orthoCamera.zoom = 1.0;
      orthoCamera.userData = { baseHalfH: halfH, baseDistance: d };
      orthoCamera.updateProjectionMatrix();

      ctx.setCamera(orthoCamera);
      controls.object = orthoCamera;
      controls.update();

      applyInsetToAllCameras(currentViewportInsetPx);
      requestRender(3);
      if (ctx.onCameraSwitched) ctx.onCameraSwitched('ortho', orthoCamera);
      return 'ortho';
    }

    if (!shouldBeOrtho && !isCurrentlyPersp) {
      const orthoCam = /** @type {THREE.OrthographicCamera} */ (camera);
      let perspCamera = ctx.getPerspCamera();
      if (!perspCamera) {
        perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.1, 50000);
        ctx.setPerspCamera(perspCamera);
      }

      const fov = perspCamera.fov || 45;
      const fovRad = fov * Math.PI / 180;
      const d = (orthoCam.userData && orthoCam.userData.baseDistance)
        ? orthoCam.userData.baseDistance
        : (((orthoCam.top - orthoCam.bottom) / 2) / Math.tan(fovRad / 2));
      const zoom = (orthoCam.zoom && orthoCam.zoom > 0) ? orthoCam.zoom : 1.0;
      const dPrime = d / zoom;

      const dir = new THREE.Vector3();
      orthoCam.getWorldDirection(dir);
      if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
      dir.normalize();

      if (controls.target) {
        perspCamera.position.copy(controls.target).addScaledVector(dir.clone().negate(), dPrime);
      } else {
        perspCamera.position.copy(orthoCam.position);
      }
      perspCamera.rotation.copy(orthoCam.rotation);
      perspCamera.quaternion.copy(orthoCam.quaternion);
      perspCamera.up.copy(orthoCam.up);
      perspCamera.aspect = aspect;
      perspCamera.updateProjectionMatrix();

      ctx.setCamera(perspCamera);
      if (controls.maxDistance !== undefined && dPrime > controls.maxDistance) controls.maxDistance = dPrime * 2;
      if (controls.minDistance !== undefined && dPrime < controls.minDistance) controls.minDistance = Math.max(dPrime * 0.5, 0.0001);
      controls.object = perspCamera;
      controls.update();

      applyInsetToAllCameras(currentViewportInsetPx);
      requestRender(3);
      if (ctx.onCameraSwitched) ctx.onCameraSwitched('persp', perspCamera);
      return 'persp';
    }

    applyInsetToAllCameras(currentViewportInsetPx);
    requestRender(2);
    return shouldBeOrtho ? 'ortho' : 'persp';
  }

  /**
   * Auto-fit camera to the active model bounding box, strictly AFTER any drawer inset is applied.
   * @param {{ insetPx?: number, padding?: number, viewport?: { width?: number, height?: number } }} [options]
   */
  function autoFitCamera(options = {}) {
    const modelGroup = ctx.getModelGroup();
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!modelGroup || !camera || !controls) return null;

    const box = new THREE.Box3().setFromObject(modelGroup);
    if (box.isEmpty()) return null;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-3);

    const detectedDrawerPx = typeof options.insetPx === 'number' ? options.insetPx : detectActiveDrawerInsetPx();
    const effectiveInsetPx = detectedDrawerPx > 0 ? detectedDrawerPx : targetViewportInsetPx;
    setActiveViewportInset(effectiveInsetPx, true, options.viewport);

    const cameraDistance = safeDistance(box, options.padding ?? 1.25, options.viewport);
    currentModelCenter.copy(center);
    currentModelDistance = cameraDistance;

    const { width, height } = getViewportDimensions(options.viewport);
    const aspect = width / height;

    if (/** @type {any} */ (camera).isOrthographicCamera) {
      const ortho = /** @type {THREE.OrthographicCamera} */ (camera);
      const fov = 45;
      const vFovRad = fov * (Math.PI / 180);
      const halfH = cameraDistance * Math.tan(vFovRad / 2);
      const halfW = halfH * aspect;
      ortho.left = -halfW;
      ortho.right = halfW;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.near = -Math.max(cameraDistance * 10, 50000);
      ortho.far = Math.max(cameraDistance * 10, 50000);
      ortho.zoom = 1.0;
      ortho.userData = { baseHalfH: halfH, baseDistance: cameraDistance };
      ortho.updateProjectionMatrix();
    } else {
      const persp = /** @type {THREE.PerspectiveCamera} */ (camera);
      persp.aspect = aspect;
      persp.near = cameraDistance / 100;
      persp.far = cameraDistance * 100;
      persp.updateProjectionMatrix();
    }
    applyInsetToAllCameras(currentViewportInsetPx, options.viewport);

    const views = getActiveStandardViews();
    const isoDir = views.iso.clone().normalize();
    const isoUp = views.up.clone().normalize();
    const targetPos = center.clone().addScaledVector(isoDir, cameraDistance);

    camera.up.copy(isoUp);
    camera.position.copy(targetPos);
    camera.lookAt(center);
    controls.target.copy(center);
    if (typeof controls.setUpAxisVector === 'function') {
      controls.setUpAxisVector(isoUp);
    }
    controls.update();

    initialCameraState.position.copy(targetPos);
    initialCameraState.target.copy(center);

    controls.minDistance = Math.max(maxDim * 0.05, 0.001);
    controls.maxDistance = Math.max(maxDim * 20, cameraDistance * 4);
    controls.minZoom = 0.01;
    controls.maxZoom = 100.0;

    if (ctx.onAutoFit) {
      ctx.onAutoFit(box, center, size, cameraDistance);
    }
    requestRender(3);
    return { box, center, size, distance: cameraDistance, insetPx: currentViewportInsetPx };
  }

  /** Fit view (hotkey F / R toolbar action). */
  function fitView(options) {
    return autoFitCamera(options);
  }

  /**
   * Snap or tween to a standard CAD view ('iso' | 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom')
   * parameterized by the active Up-Axis Frame.
   * @param {'iso' | 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom'} viewName
   * @param {{ duration?: number, preserveZoom?: boolean }} [options]
   */
  function setStandardView(viewName, options = {}) {
    const key = String(viewName || 'iso').toLowerCase();
    const views = getActiveStandardViews();
    const modelGroup = ctx.getModelGroup();
    const controls = ctx.getControls();

    let center = currentModelCenter.clone();
    let dist = currentModelDistance;
    if (modelGroup && modelGroup.children.length > 0) {
      const box = new THREE.Box3().setFromObject(modelGroup);
      if (!box.isEmpty()) {
        center = box.getCenter(new THREE.Vector3());
        dist = safeDistance(box, 1.25);
        currentModelCenter.copy(center);
        currentModelDistance = dist;
      }
    } else if (controls && controls.target) {
      center = controls.target.clone();
    }

    const dir = (views[key] || views.iso).clone().normalize();
    let targetUp = views.up.clone();
    if (key === 'top') targetUp = views.front.clone().negate();
    else if (key === 'bottom') targetUp = views.front.clone();

    const targetPos = center.clone().addScaledVector(dir, dist);
    const duration = typeof options.duration === 'number' ? options.duration : 350;
    const targetZoom = options.preserveZoom ? null : 1.0;
    tweenCamera(targetPos, center, targetUp, duration, targetZoom);
    return { view: key, targetPos, center, up: targetUp, distance: dist };
  }

  /**
   * Align camera perpendicular to an arbitrary world face normal, choosing a stable orthogonal screen-up.
   * @param {THREE.Vector3 | readonly number[]} worldNormal
   * @param {THREE.Vector3 | readonly number[] | null} [focusPoint=null]
   * @param {{ duration?: number, distance?: number, padding?: number, preserveDistance?: boolean, targetZoom?: number | null }} [options]
   */
  function alignNormalToFace(worldNormal, focusPoint = null, options = {}) {
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!camera || !controls) return null;

    let normal;
    if (worldNormal instanceof THREE.Vector3) {
      normal = worldNormal.clone();
    } else if (Array.isArray(worldNormal) && worldNormal.length >= 3) {
      normal = new THREE.Vector3(Number(worldNormal[0]) || 0, Number(worldNormal[1]) || 0, Number(worldNormal[2]) || 0);
    } else {
      normal = new THREE.Vector3(0, 0, 1);
    }
    if (normal.lengthSq() < 1e-10) normal.set(0, 0, 1);
    normal.normalize();

    let focus = null;
    if (focusPoint instanceof THREE.Vector3) {
      focus = focusPoint.clone();
    } else if (Array.isArray(focusPoint) && focusPoint.length >= 3) {
      focus = new THREE.Vector3(Number(focusPoint[0]) || 0, Number(focusPoint[1]) || 0, Number(focusPoint[2]) || 0);
    }

    const modelGroup = ctx.getModelGroup();
    let box = null;
    if (modelGroup && modelGroup.children.length > 0) {
      box = new THREE.Box3().setFromObject(modelGroup);
      if (box.isEmpty()) box = null;
    }

    if (!focus) {
      if (box) focus = box.getCenter(new THREE.Vector3());
      else if (controls.target) focus = controls.target.clone();
      else focus = currentModelCenter.clone();
    }

    let dist;
    if (typeof options.distance === 'number' && options.distance > 0) {
      dist = options.distance;
    } else if (options.preserveDistance) {
      dist = Math.max(camera.position.distanceTo(controls.target || focus), 1e-3);
    } else if (box) {
      dist = safeDistance(box, options.padding ?? 1.25);
    } else {
      dist = Math.max(currentModelDistance, 10);
    }

    const views = getActiveStandardViews();
    let screenUp = views.up.clone().addScaledVector(normal, -views.up.dot(normal));
    if (screenUp.lengthSq() > 1e-4) {
      screenUp.normalize();
    } else {
      const candidate = normal.dot(views.up) >= 0 ? views.front.clone().negate() : views.front.clone();
      screenUp = candidate.addScaledVector(normal, -candidate.dot(normal));
      if (screenUp.lengthSq() < 1e-4) {
        screenUp = resolveOrthogonalUp(focus.clone().addScaledVector(normal, dist), focus, views.up);
      } else {
        screenUp.normalize();
      }
    }

    const targetPos = focus.clone().addScaledVector(normal, dist);
    const duration = typeof options.duration === 'number' ? options.duration : 350;
    tweenCamera(targetPos, focus, screenUp, duration, options.targetZoom ?? null);
    return { position: targetPos, target: focus, normal, up: screenUp, distance: dist };
  }

  function syncBookmarksToStore() {
    if (ctx.store && typeof ctx.store.set === 'function') {
      ctx.store.set('cameraBookmarks', getCameraBookmarks());
    }
  }

  /**
   * Save current camera pose into bookmark slot 1..5.
   * @param {number} slot
   * @param {string} [label]
   */
  function saveCameraBookmark(slot, label) {
    const slotNum = Math.floor(Number(slot));
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > 5 || !camera || !controls) return null;

    /** @type {{ slot: number, label: string, position: [number, number, number], target: [number, number, number], up: [number, number, number], zoom: number, isOrtho: boolean, savedAt: number }} */
    const entry = {
      slot: slotNum,
      label: (typeof label === 'string' && label.trim()) ? label.trim() : `View ${slotNum}`,
      position: [camera.position.x, camera.position.y, camera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
      up: [camera.up.x, camera.up.y, camera.up.z],
      zoom: Number(/** @type {any} */ (camera).zoom) || 1,
      isOrtho: Boolean(/** @type {any} */ (camera).isOrthographicCamera),
      savedAt: Date.now()
    };
    bookmarksBySlot.set(slotNum, entry);
    syncBookmarksToStore();
    return { ...entry, position: [...entry.position], target: [...entry.target], up: [...entry.up] };
  }

  /**
   * Recall saved camera bookmark slot 1..5, preserving projection mode, zoom, target, and up vector.
   * @param {number} slot
   * @param {{ duration?: number }} [options]
   */
  function recallCameraBookmark(slot, options = {}) {
    const slotNum = Math.floor(Number(slot));
    const entry = bookmarksBySlot.get(slotNum);
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    if (!entry || !camera || !controls) return null;

    const currentlyOrtho = Boolean(/** @type {any} */ (camera).isOrthographicCamera);
    if (entry.isOrtho !== currentlyOrtho) {
      setProjectionMode(entry.isOrtho ? 'ortho' : 'persp');
    }

    const activeCam = ctx.getCamera();
    const pos = new THREE.Vector3(entry.position[0], entry.position[1], entry.position[2]);
    const tgt = new THREE.Vector3(entry.target[0], entry.target[1], entry.target[2]);
    const up = new THREE.Vector3(entry.up[0], entry.up[1], entry.up[2]);
    const duration = typeof options.duration === 'number' ? options.duration : 300;

    tweenCamera(pos, tgt, up, duration, entry.isOrtho ? entry.zoom : null);
    if (!entry.isOrtho && activeCam && typeof entry.zoom === 'number' && entry.zoom > 0) {
      /** @type {any} */ (activeCam).zoom = entry.zoom;
      if (typeof activeCam.updateProjectionMatrix === 'function') {
        activeCam.updateProjectionMatrix();
      }
    }
    return { ...entry, position: [...entry.position], target: [...entry.target], up: [...entry.up] };
  }

  function getCameraBookmarks() {
    return Array.from(bookmarksBySlot.values())
      .sort((a, b) => a.slot - b.slot)
      .map((b) => ({ ...b, position: [...b.position], target: [...b.target], up: [...b.up] }));
  }

  /** @param {number} [slot] */
  function clearCameraBookmarks(slot) {
    if (slot !== undefined) {
      const slotNum = Math.floor(Number(slot));
      bookmarksBySlot.delete(slotNum);
    } else {
      bookmarksBySlot.clear();
    }
    syncBookmarksToStore();
    return getCameraBookmarks();
  }

  /**
   * Toggle or set continuous turntable auto-rotation.
   * @param {boolean} enabled
   */
  function setAutoRotate(enabled) {
    isAutoRotateActive = Boolean(enabled);
    const controls = ctx.getControls();
    if (controls) {
      controls.autoRotate = isAutoRotateActive;
      controls.autoRotateSpeed = 2.0;
    }
    requestRender(2);
    return isAutoRotateActive;
  }

  /**
   * Handle viewport resize preserving orthographic scale and active inset.
   * @param {number} [width]
   * @param {number} [height]
   */
  function handleResize(width, height) {
    const dims = getViewportDimensions(width && height ? { width, height } : undefined);
    const aspect = dims.width / dims.height;
    const detectedInset = detectActiveDrawerInsetPx();
    if (detectedInset > 0) {
      targetViewportInsetPx = detectedInset;
      currentViewportInsetPx = detectedInset;
      insetAnimActive = false;
    }

    const camera = ctx.getCamera();
    if (camera && /** @type {any} */ (camera).isOrthographicCamera) {
      const ortho = /** @type {THREE.OrthographicCamera} */ (camera);
      const halfH = (ortho.userData && ortho.userData.baseHalfH)
        ? ortho.userData.baseHalfH
        : ((ortho.top - ortho.bottom) / 2);
      ortho.left = -halfH * aspect;
      ortho.right = halfH * aspect;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.updateProjectionMatrix();
    } else if (camera && /** @type {any} */ (camera).isPerspectiveCamera) {
      const persp = /** @type {THREE.PerspectiveCamera} */ (camera);
      persp.aspect = aspect;
      persp.updateProjectionMatrix();
    }
    applyInsetToAllCameras(currentViewportInsetPx, dims);
    requestRender(3);
  }

  /**
   * Compute normalized device coordinates relative to the canvas element.
   * @param {number} clientX
   * @param {number} clientY
   * @param {THREE.Vector2} [targetVec]
   */
  function getViewportMouseNDC(clientX, clientY, targetVec) {
    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    const domEl = (renderer && renderer.domElement)
      ? renderer.domElement
      : (typeof document !== 'undefined' ? document.getElementById('canvas-container') : null);
    const dims = getViewportDimensions();
    const rect = (domEl && typeof domEl.getBoundingClientRect === 'function')
      ? domEl.getBoundingClientRect()
      : { left: 0, top: 0, width: dims.width, height: dims.height };
    const rectW = rect.width > 0 ? rect.width : dims.width;
    const rectH = rect.height > 0 ? rect.height : dims.height;
    const ndcX = ((clientX - rect.left) / rectW) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rectH) * 2 + 1;
    if (targetVec) {
      targetVec.set(ndcX, ndcY);
      return targetVec;
    }
    return new THREE.Vector2(ndcX, ndcY);
  }

  return {
    setActiveViewportInset,
    getActiveViewportInset: () => currentViewportInsetPx,
    isInsetAnimating: () => insetAnimActive,
    stepInsetAnimation,
    computeSafeCameraDistance: safeDistance,
    autoFitCamera,
    fitView,
    setStandardView,
    alignNormalToFace,
    saveCameraBookmark,
    recallCameraBookmark,
    getCameraBookmarks,
    clearCameraBookmarks,
    setProjectionMode,
    toggleProjectionMode: () => setProjectionMode(),
    setAutoRotate,
    isAutoRotateActive: () => isAutoRotateActive,
    isTweenActive: () => activeCameraTween !== null,
    tweenCamera,
    handleResize,
    getViewportMouseNDC,
    getModelCenter: () => currentModelCenter.clone(),
    getModelDistance: () => currentModelDistance,
    getInitialCameraState: () => ({
      position: initialCameraState.position.clone(),
      target: initialCameraState.target.clone()
    })
  };
}
