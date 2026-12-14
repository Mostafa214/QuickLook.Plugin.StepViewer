/**
 * QuickLook CAD Studio v4 - Interactive Exploded Assembly Engine (Three.js 0.187.0)
 *
 * Fixes over legacy explodedView.js:
 * - Deleted legacy left-tree finalTarget.sub(camRight...) offset so it never fights cameraFraming setViewOffset.
 * - Stores each body's actual initial mesh.position as homePosition (never assumes (0, 0, 0)).
 * - Emits explodeChanged with { percent, mode } consistently on cadStore.
 * - Supports trajectory modes: 'radial' | 'axial_x' | 'axial_y' | 'axial_z'.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';

/** @typedef {'radial' | 'axial_x' | 'axial_y' | 'axial_z'} ExplodeMode */

/** @type {readonly ExplodeMode[]} */
export const EXPLODE_MODES = Object.freeze(['radial', 'axial_x', 'axial_y', 'axial_z']);

/**
 * Create an ExplodedView controller bound to the render context.
 * @param {{
 *   store?: typeof cadStore,
 *   getModelBodies?: () => any[],
 *   getCamera?: () => (THREE.PerspectiveCamera | THREE.OrthographicCamera | null),
 *   getControls?: () => any,
 *   getRenderer?: () => (THREE.WebGLRenderer | null),
 *   getTrailsGroup?: () => THREE.Group,
 *   getUpAxisController?: () => any,
 *   computeSafeCameraDistance?: (box: THREE.Box3, padding?: number) => number,
 *   requestRender?: (frames?: number) => void
 * }} [ctx]
 */
export function createExplodedView(ctx = {}) {
  const store = ctx.store || cadStore;
  const requestRender = ctx.requestRender || (() => {});
  const trailsGroup = ctx.getTrailsGroup ? ctx.getTrailsGroup() : new THREE.Group();

  /** @type {ExplodeMode} */
  let currentMode = 'radial';
  let currentPercent = 0;
  let isTrailsActive = true;
  let isInitialized = false;
  /** @type {number | string | null} */
  let anchorBodyId = null;
  /** @type {number | string | null} */
  let manualAnchorBodyId = null;
  /** @type {number | null} */
  let animId = null;
  let isPlayLoopActive = false;
  /** @type {number | null} */
  let playAnimId = null;
  let playPhaseRad = 0;
  let playLastTime = 0;
  const PLAY_CYCLE_MS = 3600;

  /** @type {{ unexplodedCenter: THREE.Vector3, fullExplodedCenter: THREE.Vector3, baseCamDist: number, fullCamDist: number } | null} */
  let frameState = null;
  let floorMinUp = 0;
  let activeUpVec = new THREE.Vector3(0, 1, 0);

  /** @returns {THREE.Vector3} */
  function resolveActiveUpVector() {
    const upCtrl = typeof ctx.getUpAxisController === 'function' ? ctx.getUpAxisController() : null;
    if (upCtrl && typeof upCtrl.getEffectiveUpVector === 'function') {
      const v = upCtrl.getEffectiveUpVector();
      if (v && v.lengthSq && v.lengthSq() > 1e-8) return v.clone().normalize();
    }
    const axisId = String(store.get('effectiveUpAxis') || 'Y').trim().toUpperCase();
    switch (axisId) {
      case '-Y': return new THREE.Vector3(0, -1, 0);
      case 'Z': return new THREE.Vector3(0, 0, 1);
      case '-Z': return new THREE.Vector3(0, 0, -1);
      case 'X': return new THREE.Vector3(1, 0, 0);
      case '-X': return new THREE.Vector3(-1, 0, 0);
      case 'Y':
      default:
        return new THREE.Vector3(0, 1, 0);
    }
  }

  /** @param {THREE.Box3} box @param {THREE.Vector3} upVec */
  function computeBoxMinAlongUp(box, upVec) {
    const c = box.getCenter(new THREE.Vector3());
    const h = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    return c.dot(upVec) - (Math.abs(upVec.x) * h.x + Math.abs(upVec.y) * h.y + Math.abs(upVec.z) * h.z);
  }

  /** @param {THREE.Vector3} size @param {THREE.Vector3} upVec */
  function computeBoxFootprint(size, upVec) {
    return (
      size.x * size.z * Math.abs(upVec.y) +
      size.x * size.y * Math.abs(upVec.z) +
      size.y * size.z * Math.abs(upVec.x)
    );
  }

  /** @param {THREE.Vector3} upVec @returns {'x' | 'y' | 'z'} */
  function resolveDominantUpAxisKey(upVec) {
    const ax = Math.abs(upVec.x);
    const ay = Math.abs(upVec.y);
    const az = Math.abs(upVec.z);
    if (az >= ax && az >= ay) return 'z';
    if (ax >= ay && ax >= az) return 'x';
    return 'y';
  }

  function stopPlayLoop(emitChange = false) {
    if (playAnimId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(playAnimId);
    }
    playAnimId = null;
    const wasPlaying = isPlayLoopActive;
    isPlayLoopActive = false;
    if (emitChange && wasPlaying) {
      store.emit('explodeChanged', {
        percent: currentPercent,
        mode: currentMode,
        playing: false,
        anchorBodyId
      });
    }
  }

  function clearTrails() {
    while (trailsGroup.children.length > 0) {
      const line = /** @type {THREE.Line} */ (trailsGroup.children[0]);
      if (line.geometry) line.geometry.dispose();
      if (line.material && !Array.isArray(line.material)) line.material.dispose();
      trailsGroup.remove(line);
    }
    trailsGroup.visible = false;
  }

  function getBodies() {
    return ctx.getModelBodies ? ctx.getModelBodies() : (store.get('modelBodies') || []);
  }

  /**
   * Initialize explosion vectors, capturing each body's actual initial mesh.position as homePosition!
   */
  function initExplodeVectors() {
    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    currentPercent = 0;
    isInitialized = false;
    clearTrails();
    activeUpVec = resolveActiveUpVector();
    const dominantUpKey = resolveDominantUpAxisKey(activeUpVec);
    const dominantUpSign = activeUpVec[dominantUpKey] >= 0 ? 1 : -1;

    const bodies = getBodies();
    if (!Array.isArray(bodies) || bodies.length <= 1) {
      frameState = null;
      return false;
    }

    // 1. Capture each body's actual initial mesh.position as homePosition (never overwrite to (0,0,0)!)
    const asmBox = new THREE.Box3();
    /** @type {Array<{ b: any, idx: number, bBox: THREE.Box3, bCenter: THREE.Vector3, bSize: THREE.Vector3, vol: number, footprint: number, minUp: number, offset: THREE.Vector3, homeDistToAnchor: number }>} */
    const entries = [];
    for (let idx = 0; idx < bodies.length; idx++) {
      const b = bodies[idx];
      if (!b || !b.mesh) continue;
      if (!b.homePosition) {
        b.homePosition = b.mesh.position.clone();
      } else {
        b.mesh.position.copy(b.homePosition);
      }
      b.mesh.updateMatrixWorld(true);
      const bBox = new THREE.Box3().setFromObject(b.mesh);
      if (bBox.isEmpty()) continue;
      asmBox.union(bBox);

      const bCenter = bBox.getCenter(new THREE.Vector3());
      const bSize = bBox.getSize(new THREE.Vector3());
      let vol = (b.data && typeof b.data.volumeMm3 === 'number') ? b.data.volumeMm3 : 0;
      if (vol <= 0) {
        vol = bSize.x * bSize.y * bSize.z;
      }
      const minUp = computeBoxMinAlongUp(bBox, activeUpVec);
      b.homeCenter = bCenter.clone();
      b.homeMinY = bBox.min.y;
      b.homeMinUp = minUp;

      entries.push({
        b,
        idx,
        bBox,
        bCenter,
        bSize,
        vol,
        footprint: computeBoxFootprint(bSize, activeUpVec),
        minUp,
        offset: new THREE.Vector3(0, 0, 0),
        homeDistToAnchor: 0
      });
    }

    if (entries.length <= 1) {
      frameState = null;
      return false;
    }

    const asmCenter = asmBox.getCenter(new THREE.Vector3());
    const asmSize = asmBox.getSize(new THREE.Vector3());
    const maxAsmDim = Math.max(asmSize.x, asmSize.y, asmSize.z, 10);
    floorMinUp = asmBox.isEmpty() ? 0 : computeBoxMinAlongUp(asmBox, activeUpVec);

    // 2. Manual Anchor Override or Grounded Lowest-Part Anchor Selection along active Up-Axis
    let anchorEntry = null;
    if (manualAnchorBodyId !== null && manualAnchorBodyId !== undefined) {
      anchorEntry = entries.find(
        (e) => e.b.id === manualAnchorBodyId || String(e.b.id) === String(manualAnchorBodyId)
      ) || null;
    }
    if (!anchorEntry) {
      const floorTol = Math.max(1e-3, maxAsmDim * 0.01);
      const grounded = entries.filter((e) => e.minUp <= floorMinUp + floorTol);
      const candidates = grounded.length > 0 ? grounded : entries;
      anchorEntry = candidates[0];
      for (let i = 1; i < candidates.length; i++) {
        const c = candidates[i];
        if (
          c.footprint > anchorEntry.footprint + 1e-6 ||
          (Math.abs(c.footprint - anchorEntry.footprint) <= 1e-6 && c.vol > anchorEntry.vol + 1e-6) ||
          (Math.abs(c.footprint - anchorEntry.footprint) <= 1e-6 && Math.abs(c.vol - anchorEntry.vol) <= 1e-6 && c.minUp < anchorEntry.minUp)
        ) {
          anchorEntry = c;
        }
      }
    }
    anchorBodyId = anchorEntry.b.id;
    store.set('explodeAnchorBodyId', anchorBodyId, { silent: true });

    // 3. Outward Vectors Relative to Grounded/Manual Anchor
    const anchorCenter = anchorEntry.bCenter;
    const anchorOrigin = anchorCenter.clone().addScaledVector(
      activeUpVec,
      anchorEntry.minUp - anchorCenter.dot(activeUpVec)
    );

    const clampEntryAboveFloor = (/** @type {typeof entries[0]} */ entry) => {
      const curUp = entry.minUp + entry.offset.dot(activeUpVec);
      if (curUp < floorMinUp) {
        entry.offset.addScaledVector(activeUpVec, floorMinUp - curUp);
      }
    };

    for (const e of entries) {
      e.homeDistToAnchor = e.bCenter.distanceTo(anchorOrigin);
      if (e.b.id === anchorBodyId) {
        e.offset.set(0, 0, 0);
        continue;
      }

      if (currentMode === 'axial_x' || currentMode === 'axial_y' || currentMode === 'axial_z') {
        const axis = /** @type {'x' | 'y' | 'z'} */ (currentMode.slice(-1));
        const delta = e.bCenter[axis] - anchorCenter[axis];
        const isUpAxis = axis === dominantUpKey;
        const sign = isUpAxis
          ? dominantUpSign
          : (Math.abs(delta) > 1e-3 ? Math.sign(delta) : (e.idx % 2 === 0 ? 1 : -1));
        const mag = maxAsmDim * (0.22 + 0.30 * Math.min(1.5, Math.abs(delta) / Math.max(maxAsmDim * 0.5, 1)));
        e.offset.set(0, 0, 0);
        e.offset[axis] = sign * mag;
        clampEntryAboveFloor(e);
      } else {
        const rel = e.bCenter.clone().sub(anchorOrigin);
        const relLen = rel.length();
        if (relLen < 1e-3) {
          const angle = (e.idx / entries.length) * Math.PI * 2;
          rel.set(Math.cos(angle), 0, Math.sin(angle)).addScaledVector(activeUpVec, 0.6);
        }
        const upComp = rel.dot(activeUpVec);
        if (upComp < 0) {
          rel.addScaledVector(activeUpVec, -upComp);
        }
        if (rel.lengthSq() < 1e-6) rel.copy(activeUpVec);
        const dir = rel.normalize();
        const distRatio = Math.min(1.6, relLen / Math.max(maxAsmDim * 0.5, 1));
        const baseDist = maxAsmDim * (0.20 + 0.35 * distRatio);
        e.offset.copy(dir).multiplyScalar(baseDist);
        clampEntryAboveFloor(e);
      }
    }

    // 4. Deterministic Iterative AABB Collision-Free Separation Solver
    const minGap = Math.max(2, maxAsmDim * 0.045);
    const maxIters = entries.length > 120 ? 15 : 60;
    const minI = new THREE.Vector3();
    const maxI = new THREE.Vector3();
    const minJ = new THREE.Vector3();
    const maxJ = new THREE.Vector3();
    const curCenterInner = new THREE.Vector3();
    const curCenterOuter = new THREE.Vector3();

    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false;
      for (let i = 0; i < entries.length; i++) {
        const ei = entries[i];
        for (let j = i + 1; j < entries.length; j++) {
          const ej = entries[j];
          minI.copy(ei.bBox.min).add(ei.offset);
          maxI.copy(ei.bBox.max).add(ei.offset);
          minJ.copy(ej.bBox.min).add(ej.offset);
          maxJ.copy(ej.bBox.max).add(ej.offset);

          const ox = Math.min(maxI.x, maxJ.x) - Math.max(minI.x, minJ.x) + minGap;
          const oy = Math.min(maxI.y, maxJ.y) - Math.max(minI.y, minJ.y) + minGap;
          const oz = Math.min(maxI.z, maxJ.z) - Math.max(minI.z, minJ.z) + minGap;

          if (ox <= 0 || oy <= 0 || oz <= 0) continue;

          let inner = ei;
          let outer = ej;
          let wInner = 0.15;
          let wOuter = 0.85;

          if (ei.b.id === anchorBodyId) {
            inner = ei;
            outer = ej;
            wInner = 0;
            wOuter = 1;
          } else if (ej.b.id === anchorBodyId) {
            inner = ej;
            outer = ei;
            wInner = 0;
            wOuter = 1;
          } else {
            const dDiff = ei.homeDistToAnchor - ej.homeDistToAnchor;
            const uDiff = ei.minUp - ej.minUp;
            const iIsInner = Math.abs(dDiff) > 1e-4
              ? dDiff < 0
              : (Math.abs(uDiff) > 1e-4 ? uDiff < 0 : ei.vol >= ej.vol);
            if (!iIsInner) {
              inner = ej;
              outer = ei;
            }
          }

          curCenterInner.copy(inner.bCenter).add(inner.offset);
          curCenterOuter.copy(outer.bCenter).add(outer.offset);

          /** @type {'x' | 'y' | 'z'} */
          let axis = dominantUpKey;
          let push = 0;
          let sign = 1;

          if (currentMode === 'axial_x' || currentMode === 'axial_y' || currentMode === 'axial_z') {
            axis = /** @type {'x' | 'y' | 'z'} */ (currentMode.slice(-1));
            const oMap = { x: ox, y: oy, z: oz };
            push = oMap[axis] + 1e-3;
            if (axis === dominantUpKey) {
              sign = dominantUpSign;
            } else {
              const diff = curCenterOuter[axis] - curCenterInner[axis];
              if (Math.abs(diff) > 1e-2) {
                sign = Math.sign(diff);
              } else {
                const aDiff = outer.bCenter[axis] - anchorOrigin[axis];
                sign = Math.abs(aDiff) > 1e-2 ? Math.sign(aDiff) : (outer.idx % 2 === 0 ? 1 : -1);
              }
            }
          } else {
            if (ox <= oy && ox <= oz) {
              axis = 'x';
              push = ox + 1e-3;
            } else if (oy <= ox && oy <= oz) {
              axis = 'y';
              push = oy + 1e-3;
            } else {
              axis = 'z';
              push = oz + 1e-3;
            }

            if (axis === dominantUpKey) {
              sign = dominantUpSign;
            } else {
              const diff = curCenterOuter[axis] - curCenterInner[axis];
              if (Math.abs(diff) > 1e-2) {
                sign = Math.sign(diff);
              } else {
                const aDiff = outer.bCenter[axis] - anchorOrigin[axis];
                sign = Math.abs(aDiff) > 1e-2 ? Math.sign(aDiff) : 1;
              }
            }
          }

          let upTarget = outer;
          let downTarget = inner;
          if (axis === dominantUpKey) {
            const outerCurMinUp = outer.minUp + outer.offset.dot(activeUpVec);
            const innerCurMinUp = inner.minUp + inner.offset.dot(activeUpVec);
            if (outerCurMinUp < innerCurMinUp && inner.b.id !== anchorBodyId) {
              upTarget = inner;
              downTarget = outer;
            }
          }

          upTarget.offset[axis] += sign * push * wOuter;
          if (wInner > 0) {
            if (axis === dominantUpKey) {
              const prevAxisOffset = downTarget.offset[axis];
              downTarget.offset[axis] -= sign * push * wInner;
              const curUp = downTarget.minUp + downTarget.offset.dot(activeUpVec);
              if (curUp < floorMinUp) {
                const deficit = floorMinUp - curUp;
                downTarget.offset.addScaledVector(activeUpVec, deficit);
                const applied = Math.abs(downTarget.offset[axis] - prevAxisOffset);
                const blocked = Math.max(0, push * wInner - applied);
                if (blocked > 0) {
                  upTarget.offset[axis] += sign * blocked;
                }
              }
            } else {
              downTarget.offset[axis] -= sign * push * wInner;
            }
          }

          if (inner.b.id !== anchorBodyId) clampEntryAboveFloor(inner);
          if (outer.b.id !== anchorBodyId) clampEntryAboveFloor(outer);
          moved = true;
        }
      }
      if (!moved) break;
    }

    // 5. Assign final explodeOffset & create Engineering Orange dashed trails
    const dashSize = Math.max(1.5, maxAsmDim * 0.02);
    const gapSize = Math.max(1.0, maxAsmDim * 0.015);

    for (const e of entries) {
      const b = e.b;
      if (b.id === anchorBodyId) {
        b.explodeOffset = new THREE.Vector3(0, 0, 0);
        b.trailLine = null;
        continue;
      }

      b.explodeOffset = e.offset.clone();

      const trailMat = new THREE.LineDashedMaterial({
        color: 0xf97316,
        dashSize,
        gapSize,
        transparent: true,
        opacity: 0.8,
        depthTest: true
      });
      const lineGeom = new THREE.BufferGeometry();
      const coords = new Float32Array([
        b.homeCenter.x, b.homeCenter.y, b.homeCenter.z,
        b.homeCenter.x, b.homeCenter.y, b.homeCenter.z
      ]);
      lineGeom.setAttribute('position', new THREE.BufferAttribute(coords, 3));
      const line = new THREE.Line(lineGeom, trailMat);
      line.computeLineDistances();
      line.visible = false;
      trailsGroup.add(line);
      b.trailLine = line;
    }

    // 4. Precompute full exploded bounding box (preserving homePosition!)
    const fullExplodedBox = new THREE.Box3();
    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const bBox = new THREE.Box3().setFromObject(b.mesh);
      if (!bBox.isEmpty()) {
        if (b.explodeOffset) bBox.translate(b.explodeOffset);
        fullExplodedBox.union(bBox);
      }
    }

    const fullExplodedCenter = fullExplodedBox.getCenter(new THREE.Vector3());
    const safeDistFn = ctx.computeSafeCameraDistance || ((box) => {
      const s = box.getSize(new THREE.Vector3());
      return Math.max(s.x, s.y, s.z, 10) * 1.8;
    });
    const baseCamDist = safeDistFn(asmBox, 1.25);
    const fullCamDist = Math.max(safeDistFn(fullExplodedBox, 1.25), baseCamDist);

    frameState = {
      unexplodedCenter: asmCenter.clone(),
      fullExplodedCenter,
      baseCamDist,
      fullCamDist
    };

    isInitialized = true;
    return true;
  }

  /**
   * Set trajectory mode ('radial' | 'axial_x' | 'axial_y' | 'axial_z').
   * @param {string} mode
   */
  function setExplodeMode(mode) {
    const normalized = String(mode || 'radial').toLowerCase();
    currentMode = EXPLODE_MODES.includes(/** @type {ExplodeMode} */ (normalized))
      ? /** @type {ExplodeMode} */ (normalized)
      : 'radial';
    const prevPct = currentPercent;
    initExplodeVectors();
    if (prevPct > 0 && isInitialized) {
      setExplodeProgress(prevPct, true);
    }
    return currentMode;
  }

  /**
   * Apply explosion progress [0..100], preserving each body's homePosition and never
   * dropping below the floor along the active Up-Axis.
   * @param {number} percent
   * @param {boolean} [adaptCamera=true]
   */
  function applyExplodeProgress(percent, adaptCamera = true) {
    if (!isInitialized) initExplodeVectors();
    currentPercent = Math.max(0, Math.min(100, Number(percent) || 0));
    const factor = currentPercent / 100.0;
    const bodies = getBodies();
    const isolatedBodyId = store.get('isolatedBodyId');

    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const home = b.homePosition || new THREE.Vector3(0, 0, 0);
      if (!b.explodeOffset || b.id === anchorBodyId) {
        b.mesh.position.copy(home);
        b.mesh.updateMatrixWorld(true);
        continue;
      }

      // Offset strictly relative to body's actual homePosition, never dropping below floorMinUp
      b.mesh.position.copy(home).addScaledVector(b.explodeOffset, factor);
      if (typeof b.homeMinUp === 'number') {
        const deltaUp = b.mesh.position.clone().sub(home).dot(activeUpVec);
        const curMinUp = b.homeMinUp + deltaUp;
        if (curMinUp < floorMinUp) {
          b.mesh.position.addScaledVector(activeUpVec, floorMinUp - curMinUp);
        }
      }
      b.mesh.updateMatrixWorld(true);

      if (b.trailLine) {
        if (currentPercent > 3 && isTrailsActive && !b.isHidden && (isolatedBodyId === null || isolatedBodyId === undefined || isolatedBodyId === b.id)) {
          b.trailLine.visible = true;
          const positions = b.trailLine.geometry.attributes.position.array;
          positions[0] = b.homeCenter.x;
          positions[1] = b.homeCenter.y;
          positions[2] = b.homeCenter.z;
          positions[3] = b.homeCenter.x + b.explodeOffset.x * factor;
          positions[4] = b.homeCenter.y + b.explodeOffset.y * factor;
          positions[5] = b.homeCenter.z + b.explodeOffset.z * factor;
          b.trailLine.geometry.attributes.position.needsUpdate = true;
          b.trailLine.computeLineDistances();
        } else {
          b.trailLine.visible = false;
        }
      }
    }

    trailsGroup.visible = currentPercent > 3 && isTrailsActive;

    // Clean camera centering on interpolated assembly center (NO legacy camRight offset fighting setViewOffset!)
    const camera = ctx.getCamera ? ctx.getCamera() : null;
    const controls = ctx.getControls ? ctx.getControls() : null;
    if (adaptCamera && frameState && camera && controls) {
      const curCenter = frameState.unexplodedCenter.clone().lerp(frameState.fullExplodedCenter, factor);
      const curDist = frameState.baseCamDist + (frameState.fullCamDist - frameState.baseCamDist) * factor;

      controls.target.copy(curCenter);
      const viewDir = camera.position.clone().sub(controls.target);
      if (viewDir.lengthSq() > 1e-4) {
        viewDir.normalize();
        camera.position.copy(controls.target).addScaledVector(viewDir, curDist);
      }
      if (/** @type {any} */ (camera).isOrthographicCamera) {
        const clipDist = Math.max(curDist * 10, 50000, Math.abs(camera.far || 50000));
        camera.near = -clipDist;
        camera.far = clipDist;
      } else {
        camera.near = curDist / 100;
        camera.far = curDist * 100;
      }
      camera.updateProjectionMatrix();
      controls.update();
    }

    store.set('currentExplodePercent', currentPercent, { silent: true });
    store.emit('explodeChanged', {
      percent: currentPercent,
      mode: currentMode,
      playing: isPlayLoopActive,
      anchorBodyId
    });

    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(3);
    return currentPercent;
  }

  /**
   * Manually set explode progress [0..100] (stops active continuous playback).
   * @param {number} percent
   * @param {boolean} [adaptCamera=true]
   */
  function setExplodeProgress(percent, adaptCamera = true) {
    if (isPlayLoopActive) stopPlayLoop(false);
    return applyExplodeProgress(percent, adaptCamera);
  }

  /**
   * Manually designate a body as the fixed explode anchor (or pass null for automatic floor anchor).
   * @param {number | string | null} bodyId
   */
  function setAnchorBody(bodyId) {
    manualAnchorBodyId = (bodyId === undefined || bodyId === null || bodyId === '') ? null : bodyId;
    const prevPct = currentPercent;
    initExplodeVectors();
    if (prevPct > 0 && isInitialized) {
      applyExplodeProgress(prevPct, false);
    } else {
      store.emit('explodeChanged', {
        percent: currentPercent,
        mode: currentMode,
        playing: isPlayLoopActive,
        anchorBodyId
      });
    }
    return anchorBodyId;
  }

  /**
   * Toggle continuous sinusoidal 0% -> 100% -> 0% explode inspection playback.
   * @param {boolean} [forceState]
   * @returns {boolean}
   */
  function togglePlayExplode(forceState) {
    const next = forceState !== undefined ? Boolean(forceState) : !isPlayLoopActive;
    if (!next) {
      stopPlayLoop(true);
      return false;
    }

    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    if (!isInitialized) initExplodeVectors();
    if (!isInitialized) return false;

    const clampedCos = Math.max(-1, Math.min(1, 1 - currentPercent / 50));
    playPhaseRad = Math.acos(clampedCos);
    playLastTime = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    isPlayLoopActive = true;

    store.emit('explodeChanged', {
      percent: currentPercent,
      mode: currentMode,
      playing: true,
      anchorBodyId
    });

    if (typeof requestAnimationFrame === 'function') {
      const tick = (now) => {
        if (!isPlayLoopActive) return;
        const dt = Math.max(0, Math.min(100, now - playLastTime));
        playLastTime = now;
        playPhaseRad = (playPhaseRad + (dt / PLAY_CYCLE_MS) * Math.PI * 2) % (Math.PI * 2);
        const pct = 50 * (1 - Math.cos(playPhaseRad));
        applyExplodeProgress(pct, false);
        if (isPlayLoopActive) {
          playAnimId = requestAnimationFrame(tick);
        }
      };
      playAnimId = requestAnimationFrame(tick);
    }
    return true;
  }

  /**
   * Smoothly animate explode progress to targetPercent.
   * @param {number} targetPercent
   * @param {number} [duration=600]
   */
  function animateExplodeTo(targetPercent, duration = 600) {
    if (isPlayLoopActive) stopPlayLoop(false);
    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    const start = currentPercent;
    const target = Math.max(0, Math.min(100, targetPercent));
    const delta = target - start;
    if (Math.abs(delta) < 0.5 || duration <= 0 || typeof requestAnimationFrame !== 'function') {
      applyExplodeProgress(target);
      return;
    }

    const startTime = performance.now();
    function step(now) {
      const progress = Math.min(1.0, (now - startTime) / duration);
      const ease = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      applyExplodeProgress(start + delta * ease);
      if (progress < 1.0) {
        animId = requestAnimationFrame(step);
      } else {
        applyExplodeProgress(target);
        animId = null;
      }
    }
    animId = requestAnimationFrame(step);
  }

  /**
   * Return the human-readable next-stage button label for the 2-stage explode cycle.
   * @returns {'Explode 25%' | 'Explode 100%' | 'Collapse 0%'}
   */
  function getStageLabel() {
    if (currentPercent < 20) return 'Explode 25%';
    if (currentPercent < 90) return 'Explode 100%';
    return 'Collapse 0%';
  }

  /**
   * 2-stage explode cycle: 0% -> 25% -> 100% -> 0%.
   * @param {number} [duration=600]
   * @returns {number} target percent
   */
  function cycleExplodeStage(duration = 600) {
    let target = 0;
    if (currentPercent < 20) {
      target = 25;
    } else if (currentPercent < 90) {
      target = 100;
    } else {
      target = 0;
    }
    animateExplodeTo(target, duration);
    return target;
  }

  function resetExplodedView() {
    stopPlayLoop(false);
    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    if (isInitialized) {
      applyExplodeProgress(0, false);
    } else {
      currentPercent = 0;
    }
    clearTrails();
    isInitialized = false;
    frameState = null;
  }

  const unsubUpAxis = typeof store.on === 'function'
    ? store.on('upAxisChanged', () => {
        if (!isInitialized) return;
        const prevPct = currentPercent;
        const wasPlaying = isPlayLoopActive;
        initExplodeVectors();
        if (prevPct > 0 && isInitialized) {
          applyExplodeProgress(prevPct, false);
        }
        if (wasPlaying) togglePlayExplode(true);
      })
    : null;

  function dispose() {
    resetExplodedView();
    if (unsubUpAxis) unsubUpAxis();
  }

  return {
    EXPLODE_MODES,
    initExplodeVectors,
    setExplodeMode,
    getExplodeMode: () => currentMode,
    setExplodeProgress,
    getExplodePercent: () => currentPercent,
    setAnchorBody,
    getAnchorBodyId: () => anchorBodyId,
    togglePlayExplode,
    isPlaying: () => isPlayLoopActive,
    setTrailsActive: (active) => {
      isTrailsActive = Boolean(active);
      store.set('isExplodeTrailsActive', isTrailsActive, { silent: true });
      if (isInitialized) applyExplodeProgress(currentPercent, false);
    },
    isTrailsActive: () => isTrailsActive,
    isAnimating: () => animId !== null || isPlayLoopActive,
    animateExplodeTo,
    cycleExplodeStage,
    getStageLabel,
    resetExplodedView,
    dispose,
    getTrailsGroup: () => trailsGroup
  };
}
