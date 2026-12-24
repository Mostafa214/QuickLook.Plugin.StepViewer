/**
 * QuickLook CAD Studio v4.5 - 360-Degree RealView Turntable Video Recorder (.webm)
 *
 * Records deterministic 360-degree orbit sweeps around the active Up-Axis
 * (Y-Up, Z-Up, X-Up, or custom face floor normal) with optional smooth
 * 0 -> 85% -> 0 explode animation wave, MediaRecorder VP9/VP8 WebM capture,
 * cancellation safety, and guaranteed try/finally camera/renderer/explode restoration.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';
import { sanitizeFilename } from '../core/sanitize.js';

/** @type {readonly string[]} */
export const TURNTABLE_CODEC_CANDIDATES = Object.freeze([
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm'
]);

/**
 * Select the highest-priority supported WebM MIME type for MediaRecorder.
 * @param {any} [recorderCtor]
 * @returns {string}
 */
export function selectSupportedWebmMimeType(recorderCtor) {
  const ctor = recorderCtor === undefined && typeof MediaRecorder !== 'undefined'
    ? MediaRecorder
    : recorderCtor;

  if (ctor && typeof ctor.isTypeSupported === 'function') {
    for (let i = 0; i < TURNTABLE_CODEC_CANDIDATES.length; i++) {
      const candidate = TURNTABLE_CODEC_CANDIDATES[i];
      try {
        if (ctor.isTypeSupported(candidate)) return candidate;
      } catch (_) {
        // Ignore unsupported codec query exceptions
      }
    }
    return '';
  }
  return 'video/webm';
}

/** @type {Readonly<Record<string, { width: number, height: number }>>} */
export const TURNTABLE_RESOLUTIONS = Object.freeze({
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 }
});

/**
 * Encode raw bytes to base64 safely in both Node.js and browser environments.
 * @param {Uint8Array} u8
 * @returns {string}
 */
function bytesToBase64(u8) {
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    return NodeBuffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  /** @type {string[]} */
  const chunks = [];
  for (let i = 0; i < u8.length; i += chunkSize) {
    const sub = u8.subarray(i, i + chunkSize);
    let str = '';
    for (let j = 0; j < sub.length; j++) {
      str += String.fromCharCode(sub[j]);
    }
    chunks.push(str);
  }
  return btoa(chunks.join(''));
}

/**
 * Convert a Blob to a base64 data URL. Uses FileReader in browser environments
 * and falls back to blob.arrayBuffer() in Node/headless environments.
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function blobToBase64DataUrl(blob) {
  if (!blob) {
    throw new Error('Invalid Blob provided for base64 conversion');
  }

  if (typeof FileReader === 'function') {
    try {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('FileReader produced non-string result'));
          }
        };
        reader.onerror = () => {
          reject(reader.error || new Error('FileReader failed reading Blob'));
        };
        reader.readAsDataURL(blob);
      });
    } catch (err) {
      if (typeof blob.arrayBuffer !== 'function') throw err;
    }
  }

  if (typeof blob.arrayBuffer === 'function') {
    const buf = await blob.arrayBuffer();
    const b64 = bytesToBase64(new Uint8Array(buf));
    const mime = blob.type ? String(blob.type) : 'video/webm';
    return `data:${mime};base64,${b64}`;
  }

  throw new Error('No supported Blob reader is available in this environment');
}

/**
 * @param {any} deps
 * @param {Record<string, any>} payload
 * @returns {boolean}
 */
function postHost(deps, payload) {
  if (typeof deps?.postHostMessage === 'function') {
    const res = deps.postHostMessage(payload);
    return res !== false;
  }
  const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
  if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
    win.chrome.webview.postMessage(payload);
    return true;
  }
  return false;
}

/**
 * Trigger browser file download fallback (called ONLY when postHost returns false).
 * @param {string} dataUrl
 * @param {string} fileName
 * @returns {boolean}
 */
function triggerBrowserDownload(dataUrl, fileName) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return false;
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body?.appendChild?.(a);
  a.click();
  document.body?.removeChild?.(a);
  return true;
}

/**
 * Stop all MediaStream tracks safely.
 * @param {any} streamObj
 */
function stopStreamTracks(streamObj) {
  if (!streamObj || typeof streamObj.getTracks !== 'function') return;
  const tracks = streamObj.getTracks();
  for (let i = 0; i < tracks.length; i++) {
    try {
      tracks[i]?.stop?.();
    } catch (_) {
      // Ignore track stop errors during teardown
    }
  }
}

/**
 * @typedef {Object} TurntableOverlayConfig
 * @property {boolean} [enabled]
 * @property {'architectural_strip'|'floating_card'|'clean_studio'|'off'} [layoutStyle]
 * @property {number} [footerHeightPx]
 * @property {{ offsetX: number, offsetY: number }} [safeCameraShift]
 * @property {string} [backdropColor]
 * @property {(ctx: any, w: number, h: number) => void} [drawStaticFooter]
 * @property {(ctx: any, w: number, h: number, frameMeta: { frameIndex: number, totalFrames: number, t: number, angleDeg: number, explodePercent: number }) => void} [drawFrameHud]
 * @property {(w: number, h: number) => any} [createCanvas]
 */

/**
 * Create a 360-degree RealView Turntable WebM video recorder controller.
 *
 * @param {{
 *   store?: typeof cadStore,
 *   MediaRecorder?: any,
 *   requestAnimationFrame?: (cb: FrameRequestCallback) => any,
 *   cancelAnimationFrame?: (handle: any) => void,
 *   now?: () => number,
 *   setTimeout?: (cb: () => void, ms: number) => any,
 *   clearTimeout?: (id: any) => void,
 *   getScene?: () => any,
 *   scene?: any,
 *   getCamera?: () => any,
 *   camera?: any,
 *   getRenderer?: () => any,
 *   renderer?: any,
 *   getControls?: () => any,
 *   controls?: any,
 *   getUpAxisController?: () => any,
 *   upAxisController?: any,
 *   getExplodedView?: () => any,
 *   explodedView?: any,
 *   getBodies?: () => any[],
 *   bodies?: any[],
 *   getCaptureCanvas?: () => any,
 *   getModelName?: () => string,
 *   renderFrameForCapture?: (width: number, height: number, meta?: Record<string, any>) => (Promise<void> | void),
 *   postHostMessage?: (payload: Record<string, any>) => (boolean | void),
 *   showToast?: (msg: string, level?: string) => void,
 *   requestRender?: (frames?: number) => void
 * }} [deps]
 */
export function createTurntableRecorder(deps = {}) {
  const store = deps.store || cadStore;

  let recording = false;
  let cancelled = false;
  /** @type {any} */
  let activeRecorder = null;
  /** @type {any} */
  let activeStream = null;
  /** @type {{ type: 'raf' | 'timeout', id: any } | null} */
  let scheduledFrameHandle = null;
  /** @type {(() => void) | null} */
  let pendingFrameResolve = null;

  const raf = typeof deps.requestAnimationFrame === 'function'
    ? deps.requestAnimationFrame
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
  const caf = typeof deps.cancelAnimationFrame === 'function'
    ? deps.cancelAnimationFrame
    : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
  const nowFn = typeof deps.now === 'function'
    ? deps.now
    : () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
  const setTimeoutFn = typeof deps.setTimeout === 'function' ? deps.setTimeout : setTimeout;
  const clearTimeoutFn = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : clearTimeout;

  function clearPendingFrameWait() {
    if (scheduledFrameHandle) {
      if (scheduledFrameHandle.type === 'raf' && caf) {
        try { caf(scheduledFrameHandle.id); } catch (_) {}
      } else if (scheduledFrameHandle.type === 'timeout') {
        clearTimeoutFn(scheduledFrameHandle.id);
      }
      scheduledFrameHandle = null;
    }
    if (typeof pendingFrameResolve === 'function') {
      const resolvePending = pendingFrameResolve;
      pendingFrameResolve = null;
      resolvePending();
    }
  }

  /**
   * Wait until the deterministic wall-clock deadline (`targetTimeMs`) is reached,
   * pacing frame emission independently of monitor refresh rate.
   * @param {number} targetTimeMs
   * @returns {Promise<void>}
   */
  function waitUntilFrameTime(targetTimeMs) {
    if (cancelled) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        scheduledFrameHandle = null;
        pendingFrameResolve = null;
        resolve();
      };
      pendingFrameResolve = done;

      const remainingMs = targetTimeMs - nowFn();
      if (remainingMs > 1) {
        const id = setTimeoutFn(() => {
          if (cancelled || settled) {
            done();
            return;
          }
          if (raf) {
            const rafId = raf(() => done());
            scheduledFrameHandle = { type: 'raf', id: rafId };
          } else {
            done();
          }
        }, Math.ceil(remainingMs));
        scheduledFrameHandle = { type: 'timeout', id };
      } else if (raf) {
        const id = raf(() => done());
        scheduledFrameHandle = { type: 'raf', id };
      } else {
        const id = setTimeoutFn(() => done(), 0);
        scheduledFrameHandle = { type: 'timeout', id };
      }
    });
  }

  function isRecording() {
    return recording;
  }

  function cancel() {
    cancelled = true;
    clearPendingFrameWait();
    if (activeRecorder && activeRecorder.state !== 'inactive' && typeof activeRecorder.stop === 'function') {
      try {
        activeRecorder.stop();
      } catch (_) {
        // Ignore stop errors if recorder already stopped
      }
    }
  }

  /**
   * Record a full 360-degree turntable WebM video and dispatch SAVE_FILE.
   * @param {{
   *   durationSec?: number,
   *   fps?: number,
   *   resolution?: '720p'|'1080p'|string,
   *   width?: number,
   *   height?: number,
   *   includeExplode?: boolean,
   *   easeExplode?: boolean,
   *   videoBitsPerSecond?: number,
   *   onProgress?: (percent: number) => void,
   *   fileName?: string,
   *   modelName?: string,
   *   date?: string,
   *   overlay?: TurntableOverlayConfig
   * }} [options]
   */
  async function recordTurntableVideo(options = {}) {
    if (recording) {
      throw new Error('Turntable recording is already in progress');
    }

    const RecorderCtor = /** @type {any} */ (
      deps.MediaRecorder || (typeof MediaRecorder !== 'undefined' ? MediaRecorder : null)
    );
    if (!RecorderCtor) {
      throw new Error('MediaRecorder is unavailable in this environment for turntable recording');
    }

    const scene = deps.getScene?.() || deps.scene || store.get('scene') || null;
    const camera = deps.getCamera?.() || deps.camera || store.get('camera') || null;
    const renderer = deps.getRenderer?.() || deps.renderer || store.get('renderer') || null;
    const controls = deps.getControls?.() || deps.controls || store.get('controls') || null;
    const upAxisController = deps.getUpAxisController?.() || deps.upAxisController || store.get('upAxisController') || null;
    const explodedView = deps.getExplodedView?.() || deps.explodedView || store.get('explodedView') || null;
    const bodies = deps.getBodies?.() || deps.bodies || store.get('modelBodies') || [];
    const renderFrameForCapture = typeof deps.renderFrameForCapture === 'function' ? deps.renderFrameForCapture : null;

    if (!camera) {
      throw new Error('Viewport camera is not initialized for turntable recording');
    }
    if (!renderFrameForCapture && (!scene || !renderer)) {
      throw new Error('Viewport scene or renderer is not initialized for turntable recording');
    }

    const durationSec = (typeof options.durationSec === 'number' && Number.isFinite(options.durationSec) && options.durationSec > 0)
      ? options.durationSec
      : 6;
    const fps = (typeof options.fps === 'number' && Number.isFinite(options.fps) && options.fps > 0)
      ? Math.max(1, Math.round(options.fps))
      : 30;
    const resPreset = options.resolution ? TURNTABLE_RESOLUTIONS[String(options.resolution).toLowerCase()] : null;
    const width = (typeof options.width === 'number' && Number.isFinite(options.width) && options.width > 0)
      ? Math.round(options.width)
      : (resPreset ? resPreset.width : 1280);
    const height = (typeof options.height === 'number' && Number.isFinite(options.height) && options.height > 0)
      ? Math.round(options.height)
      : (resPreset ? resPreset.height : 720);
    const includeExplode = Boolean(options.includeExplode);
    const easeExplode = options.easeExplode !== false;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    const overlay = options.overlay && typeof options.overlay === 'object' ? options.overlay : null;
    const rawLayoutStyle = overlay?.layoutStyle ? String(overlay.layoutStyle).trim().toLowerCase() : '';
    const layoutStyle = rawLayoutStyle
      || (overlay && Number(overlay.footerHeightPx) > 0 ? 'architectural_strip' : 'clean_studio');
    const overlayRequested = Boolean(overlay && overlay.enabled && layoutStyle !== 'off');

    /** @param {number} w @param {number} h @returns {any} */
    const makeOffscreenCanvas = (w, h) => {
      if (overlay && typeof overlay.createCanvas === 'function') {
        const c = overlay.createCanvas(w, h);
        if (c) {
          if (typeof c.width === 'number' && c.width !== w) c.width = w;
          if (typeof c.height === 'number' && c.height !== h) c.height = h;
        }
        return c;
      }
      if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      }
      return null;
    };

    const baseCaptureCanvas = (typeof deps.getCaptureCanvas === 'function' ? deps.getCaptureCanvas() : null)
      || renderer?.domElement
      || null;

    /** @type {any} */
    let compCanvas = null;
    /** @type {any} */
    let compCtx = null;
    if (overlayRequested) {
      compCanvas = makeOffscreenCanvas(width, height);
      compCtx = compCanvas && typeof compCanvas.getContext === 'function' ? compCanvas.getContext('2d') : null;
    }
    const usedCompositeCanvas = Boolean(overlayRequested && compCanvas && compCtx);
    const streamSourceCanvas = /** @type {any} */ (
      (usedCompositeCanvas && compCanvas && typeof compCanvas.captureStream === 'function')
        ? compCanvas
        : baseCaptureCanvas
    );
    if (!streamSourceCanvas || typeof streamSourceCanvas.captureStream !== 'function') {
      throw new Error('Canvas captureStream() is unavailable for turntable recording');
    }

    const renderW = width;
    const renderH = (usedCompositeCanvas && layoutStyle === 'architectural_strip')
      ? Math.max(64, height - Math.round(Number(overlay?.footerHeightPx) || 0))
      : height;

    const mimeType = selectSupportedWebmMimeType(RecorderCtor);
    if (!mimeType) {
      throw new Error('No supported WebM video codec found for MediaRecorder in this environment');
    }

    // Save complete prior state BEFORE any mutation
    const camAny = /** @type {any} */ (camera);
    const prevCamPos = camera.position?.clone ? camera.position.clone() : null;
    const prevCamQuat = camera.quaternion?.clone ? camera.quaternion.clone() : null;
    const prevCamUp = camera.up?.clone ? camera.up.clone() : null;
    const prevCamAspect = camAny.aspect;
    const prevCamLeft = camAny.left;
    const prevCamRight = camAny.right;
    const prevCamTop = camAny.top;
    const prevCamBottom = camAny.bottom;
    const prevCamZoom = camAny.zoom;
    const prevCamView = camAny.view ? Object.assign({}, camAny.view) : null;
    const prevTarget = controls?.target?.clone ? controls.target.clone() : null;
    const prevAutoRotate = controls && 'autoRotate' in controls ? controls.autoRotate : undefined;

    const prevPixelRatio = renderer && typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
    const prevRendererSize = new THREE.Vector2();
    if (renderer && typeof renderer.getSize === 'function') {
      renderer.getSize(prevRendererSize);
    } else {
      const fbW = (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280;
      const fbH = (typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800;
      prevRendererSize.set(fbW, fbH);
    }

    const prevExplodePct = (explodedView && typeof explodedView.getExplodePercent === 'function')
      ? explodedView.getExplodePercent()
      : 0;

    let didMutateExplode = false;
    let recorderStopped = false;
    let renderedFrames = 0;

    recording = true;
    cancelled = false;

    try {
      if (controls && 'autoRotate' in controls) {
        controls.autoRotate = false;
      }

      // Clear active drawer inset (camera.view) so turntable framing is perfectly centered
      if (typeof camAny.clearViewOffset === 'function') {
        camAny.clearViewOffset();
      } else if (camAny.view) {
        camAny.view.enabled = false;
      }

      const targetAspect = renderW / renderH;
      const safeZoneMeta = camAny.userData?.captureSafeZoneMeta || null;
      const undoSafeZoneShift =
        usedCompositeCanvas &&
        layoutStyle === 'architectural_strip' &&
        Number(overlay?.footerHeightPx) > 0 &&
        safeZoneMeta &&
        Number(safeZoneMeta.footerRatio) > 0 &&
        typeof safeZoneMeta.worldShiftY === 'number' &&
        Array.isArray(safeZoneMeta.camUp);
      const vpScaleY = undoSafeZoneShift ? Math.max(0.5, renderH / height) : 1.0;

      if (camAny.isOrthographicCamera) {
        const baseHalfH = (camAny.userData && typeof camAny.userData.baseHalfH === 'number' && camAny.userData.baseHalfH > 0)
          ? camAny.userData.baseHalfH
          : Math.abs((prevCamTop ?? 100) - (prevCamBottom ?? -100)) * 0.5;
        const effectiveHalfH = baseHalfH * vpScaleY;
        camAny.left = -effectiveHalfH * targetAspect;
        camAny.right = effectiveHalfH * targetAspect;
        camAny.top = effectiveHalfH;
        camAny.bottom = -effectiveHalfH;
      } else {
        camAny.aspect = targetAspect;
      }

      if (usedCompositeCanvas && layoutStyle === 'floating_card' && overlay?.safeCameraShift) {
        const shiftX = Math.round(width * (Number(overlay.safeCameraShift.offsetX) || 0));
        const shiftY = Math.round(height * (Number(overlay.safeCameraShift.offsetY) || 0));
        if (shiftX !== 0 || shiftY !== 0) {
          if (typeof camAny.setViewOffset === 'function') {
            camAny.setViewOffset(width, height, shiftX, shiftY, width, height);
          } else if (camAny.view) {
            camAny.view.enabled = true;
            camAny.view.fullWidth = width;
            camAny.view.fullHeight = height;
            camAny.view.offsetX = shiftX;
            camAny.view.offsetY = shiftY;
            camAny.view.width = width;
            camAny.view.height = height;
          }
        }
      }

      camera.updateProjectionMatrix?.();

      if (!renderFrameForCapture && renderer) {
        renderer.setPixelRatio?.(1);
        renderer.setSize?.(renderW, renderH, false);
      }

      const stream = streamSourceCanvas.captureStream(fps);
      activeStream = stream;
      const videoTracks = stream && typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];

      /** @type {BlobPart[]} */
      const chunks = [];
      /** @type {() => void} */
      let resolveStop = () => {};
      /** @type {(err: any) => void} */
      let rejectStop = () => {};
      const stopPromise = new Promise((resolve, reject) => {
        resolveStop = () => resolve(undefined);
        rejectStop = reject;
      });

      let recorder;
      const recorderOpts = {
        mimeType,
        videoBitsPerSecond: typeof options.videoBitsPerSecond === 'number' && options.videoBitsPerSecond > 0
          ? options.videoBitsPerSecond
          : 8_000_000
      };
      try {
        recorder = new RecorderCtor(stream, recorderOpts);
      } catch (_) {
        try {
          recorder = new RecorderCtor(stream, { mimeType });
        } catch (__) {
          recorder = new RecorderCtor(stream);
        }
      }
      activeRecorder = recorder;

      recorder.ondataavailable = (/** @type {any} */ ev) => {
        if (ev && ev.data && (ev.data.size === undefined || ev.data.size > 0)) {
          chunks.push(ev.data);
        }
      };
      recorder.onstop = () => {
        recorderStopped = true;
        resolveStop();
      };
      recorder.onerror = (/** @type {any} */ ev) => {
        recorderStopped = true;
        const err = ev?.error || (ev instanceof Error ? ev : new Error('MediaRecorder encountered an error'));
        rejectStop(err);
      };

      recorder.start(100);

      const totalFrames = Math.max(2, Math.round(durationSec * fps));
      const upVec = upAxisController?.getEffectiveUpVector?.()?.clone().normalize() || new THREE.Vector3(0, 1, 0);
      if (upVec.lengthSq() < 1e-10) upVec.set(0, 1, 0);

      const target = prevTarget ? prevTarget.clone() : new THREE.Vector3(0, 0, 0);
      const baseCamPos = prevCamPos ? prevCamPos.clone() : target.clone().add(new THREE.Vector3(1, 0.85, 1).normalize().multiplyScalar(100));
      if (undoSafeZoneShift && safeZoneMeta) {
        const sUp = new THREE.Vector3(safeZoneMeta.camUp[0], safeZoneMeta.camUp[1], safeZoneMeta.camUp[2]);
        if (sUp.lengthSq() > 1e-8) {
          const undoVec = sUp.normalize().multiplyScalar(safeZoneMeta.worldShiftY);
          target.add(undoVec);
          baseCamPos.add(undoVec);
        }
      }
      const initialOffset = baseCamPos.clone().sub(target);
      if (undoSafeZoneShift && !camAny.isOrthographicCamera) {
        initialOffset.multiplyScalar(vpScaleY);
      }
      if (initialOffset.lengthSq() < 1e-10) {
        const fallbackAxis = Math.abs(upVec.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
        initialOffset.crossVectors(upVec, fallbackAxis).normalize().multiplyScalar(100);
      }
      const initialUp = (prevCamUp && prevCamUp.lengthSq() > 1e-10) ? prevCamUp.clone() : upVec.clone();

      // Pre-render static footer ONCE onto an offscreen canvas so frame loop only blits
      /** @type {any} */
      let staticFooterCanvas = null;
      let staticFooterNeedsDirectDraw = false;
      if (usedCompositeCanvas && overlay && typeof overlay.drawStaticFooter === 'function') {
        const footerCanvas = makeOffscreenCanvas(width, height);
        const footerCtx = footerCanvas && typeof footerCanvas.getContext === 'function' ? footerCanvas.getContext('2d') : null;
        if (footerCanvas && footerCtx && footerCanvas !== compCanvas) {
          footerCtx.clearRect?.(0, 0, width, height);
          overlay.drawStaticFooter(footerCtx, width, height);
          staticFooterCanvas = footerCanvas;
        } else {
          staticFooterNeedsDirectDraw = true;
        }
      }

      const frameIntervalMs = 1000 / fps;
      let nextFrameTime = nowFn();

      onProgress?.(0);

      for (let i = 0; i < totalFrames; i++) {
        if (cancelled) break;
        nextFrameTime += frameIntervalMs;

        const t = totalFrames <= 1 ? 1 : i / (totalFrames - 1);
        const angle = t * Math.PI * 2;
        const angleDeg = Math.round(t * 360) % 360;
        const rotQuat = new THREE.Quaternion().setFromAxisAngle(upVec, angle);
        const rotatedOffset = initialOffset.clone().applyQuaternion(rotQuat);
        const rotatedUp = initialUp.clone().applyQuaternion(rotQuat).normalize();

        camera.position.copy(target).add(rotatedOffset);
        camera.up.copy(rotatedUp);
        camera.lookAt(target);
        if (controls?.target?.copy) {
          controls.target.copy(target);
        }
        controls?.update?.();

        let frameExplodePercent = prevExplodePct;
        if (includeExplode === true && bodies.length > 1 && explodedView && typeof explodedView.setExplodeProgress === 'function') {
          const s = Math.sin(Math.PI * t);
          const wave = easeExplode !== false ? s * s * (3 - 2 * s) : s;
          const pct = Math.max(0, Math.min(85, 85 * wave));
          explodedView.setExplodeProgress(pct, false);
          didMutateExplode = true;
          frameExplodePercent = pct;
        }

        if (renderFrameForCapture) {
          await renderFrameForCapture(renderW, renderH, {
            frameIndex: i,
            totalFrames,
            t,
            angle,
            angleDeg,
            explodePercent: frameExplodePercent
          });
        } else {
          renderer.setPixelRatio?.(1);
          renderer.setSize?.(renderW, renderH, false);
          renderer.render(scene, camera);
        }

        if (usedCompositeCanvas && compCtx) {
          // Enforce an opaque backdrop for WebM so transparent pixels never encode as black artifacts
          compCtx.fillStyle = overlay?.backdropColor || '#0b1019';
          compCtx.fillRect?.(0, 0, width, height);
          const source3d = baseCaptureCanvas || renderer?.domElement || null;
          if (source3d && typeof compCtx.drawImage === 'function') {
            compCtx.drawImage(source3d, 0, 0, renderW, renderH);
          }
          if (staticFooterCanvas && typeof compCtx.drawImage === 'function') {
            compCtx.drawImage(staticFooterCanvas, 0, 0);
          } else if (staticFooterNeedsDirectDraw && overlay && typeof overlay.drawStaticFooter === 'function') {
            overlay.drawStaticFooter(compCtx, width, height);
          }
          if (overlay && typeof overlay.drawFrameHud === 'function') {
            overlay.drawFrameHud(compCtx, width, height, {
              frameIndex: i,
              totalFrames,
              t,
              angleDeg,
              explodePercent: frameExplodePercent
            });
          }
        }

        for (let vt = 0; vt < videoTracks.length; vt++) {
          const trackAny = /** @type {any} */ (videoTracks[vt]);
          if (trackAny && typeof trackAny.requestFrame === 'function') {
            trackAny.requestFrame();
          }
        }

        renderedFrames = i + 1;
        onProgress?.(Math.round(((i + 1) / totalFrames) * 100));

        if (cancelled) break;
        if (i < totalFrames - 1) {
          await waitUntilFrameTime(nextFrameTime);
        }
        if (cancelled) break;
      }

      if (!recorderStopped && recorder.state !== 'inactive' && typeof recorder.stop === 'function') {
        recorder.stop();
      }
      stopStreamTracks(stream);

      try {
        await stopPromise;
      } catch (err) {
        if (!cancelled) throw err;
      }

      if (cancelled) {
        return {
          cancelled: true,
          saved: false,
          mimeType,
          frameCount: renderedFrames,
          viewportHeight: renderH,
          overlayApplied: Boolean(usedCompositeCanvas)
        };
      }

      const blob = new Blob(chunks, { type: 'video/webm' });
      const dataUrl = await blobToBase64DataUrl(blob);

      const rawModelName = options.fileName || options.modelName || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
      const baseName = sanitizeFilename(String(rawModelName).replace(/\.[^/.]+$/, ''), 'CAD_Model');
      const dateStr = (typeof options.date === 'string' && options.date) ? options.date : new Date().toISOString().slice(0, 10);
      const outFileName = (typeof options.fileName === 'string' && options.fileName.toLowerCase().endsWith('.webm'))
        ? sanitizeFilename(options.fileName, `${baseName}_360_Turntable_${dateStr}.webm`)
        : `${baseName}_360_Turntable_${dateStr}.webm`;

      const payload = {
        type: 'SAVE_FILE',
        action: 'SAVE_FILE',
        format: 'webm',
        encoding: 'base64',
        mimeType: 'video/webm',
        fileName: outFileName,
        data: dataUrl
      };

      const sent = postHost(deps, payload);
      let dispatchedVia = 'none';
      let saved = false;
      if (sent === true) {
        dispatchedVia = 'host';
        saved = true;
        deps.showToast?.(`Saving ${outFileName}...`);
      } else {
        const downloaded = triggerBrowserDownload(dataUrl, outFileName);
        if (downloaded) {
          dispatchedVia = 'download';
          saved = true;
          deps.showToast?.(`Saved ${outFileName}`);
        }
      }

      return {
        cancelled: false,
        saved,
        dispatchedVia,
        mimeType,
        fileName: outFileName,
        dataUrl,
        frameCount: renderedFrames,
        durationSec,
        width,
        height,
        viewportHeight: renderH,
        overlayApplied: Boolean(usedCompositeCanvas)
      };
    } finally {
      clearPendingFrameWait();
      stopStreamTracks(activeStream);
      if (activeRecorder && !recorderStopped && activeRecorder.state !== 'inactive' && typeof activeRecorder.stop === 'function') {
        try { activeRecorder.stop(); } catch (_) {}
      }
      activeRecorder = null;
      activeStream = null;

      if (controls && prevAutoRotate !== undefined && 'autoRotate' in controls) {
        controls.autoRotate = prevAutoRotate;
      }

      if (prevCamPos && camera.position?.copy) camera.position.copy(prevCamPos);
      if (prevCamUp && camera.up?.copy) camera.up.copy(prevCamUp);
      if (prevCamQuat && camera.quaternion?.copy) camera.quaternion.copy(prevCamQuat);

      if (prevTarget && controls?.target?.copy) {
        controls.target.copy(prevTarget);
        controls.update?.();
        if (prevCamPos && camera.position?.copy) camera.position.copy(prevCamPos);
        if (prevCamUp && camera.up?.copy) camera.up.copy(prevCamUp);
        if (prevCamQuat && camera.quaternion?.copy) camera.quaternion.copy(prevCamQuat);
      }

      if (prevCamView && prevCamView.enabled && typeof camAny.setViewOffset === 'function') {
        camAny.setViewOffset(
          prevCamView.fullWidth,
          prevCamView.fullHeight,
          prevCamView.offsetX,
          prevCamView.offsetY,
          prevCamView.width,
          prevCamView.height
        );
      } else if (typeof camAny.clearViewOffset === 'function') {
        camAny.clearViewOffset();
      } else if (camAny.view) {
        if (prevCamView) Object.assign(camAny.view, prevCamView);
        else camAny.view.enabled = false;
      }

      if (prevCamAspect !== undefined) camAny.aspect = prevCamAspect;
      if (typeof prevCamZoom === 'number') camAny.zoom = prevCamZoom;
      if (camAny.isOrthographicCamera) {
        if (prevCamLeft !== undefined) camAny.left = prevCamLeft;
        if (prevCamRight !== undefined) camAny.right = prevCamRight;
        if (prevCamTop !== undefined) camAny.top = prevCamTop;
        if (prevCamBottom !== undefined) camAny.bottom = prevCamBottom;
      }

      camera.updateProjectionMatrix?.();

      if ((didMutateExplode || (includeExplode && bodies.length > 1)) && explodedView && typeof explodedView.setExplodeProgress === 'function') {
        explodedView.setExplodeProgress(prevExplodePct, false);
      }

      if (renderer) {
        renderer.setPixelRatio?.(prevPixelRatio);
        renderer.setSize?.(prevRendererSize.x, prevRendererSize.y, false);
        if (scene && typeof renderer.render === 'function') {
          try { renderer.render(scene, camera); } catch (_) {}
        }
      }

      deps.requestRender?.(2);
      recording = false;
    }
  }

  return {
    isRecording,
    cancel,
    recordTurntableVideo
  };
}
