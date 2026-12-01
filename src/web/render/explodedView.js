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
  /** @type {number | null} */
  let animId = null;

  /** @type {{ unexplodedCenter: THREE.Vector3, fullExplodedCenter: THREE.Vector3, baseCamDist: number, fullCamDist: number } | null} */
  let frameState = null;
  let floorMinY = 0;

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

    const bodies = getBodies();
    if (!Array.isArray(bodies) || bodies.length <= 1) {
      frameState = null;
      return false;
    }

    // 1. Capture each body's actual initial mesh.position as homePosition (never overwrite to (0,0,0)!)
    const asmBox = new THREE.Box3();
    /** @type {Array<{ b: any, idx: number, bBox: THREE.Box3, bCenter: THREE.Vector3, bSize: THREE.Vector3, vol: number, footprint: number, offset: THREE.Vector3, homeDistToAnchor: number }>} */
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
      b.homeCenter = bCenter.clone();
      b.homeMinY = bBox.min.y;

      entries.push({
        b,
        idx,
        bBox,
        bCenter,
        bSize,
        vol,
        footprint: bSize.x * bSize.z,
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
    floorMinY = asmBox.isEmpty() ? 0 : asmBox.min.y;

    // 2. Grounded Lowest-Part Anchor Selection
    const floorTol = Math.max(1e-3, maxAsmDim * 0.01);
    const grounded = entries.filter((e) => e.bBox.min.y <= floorMinY + floorTol);
    const candidates = grounded.length > 0 ? grounded : entries;
    let anchorEntry = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      if (
        c.footprint > anchorEntry.footprint + 1e-6 ||
        (Math.abs(c.footprint - anchorEntry.footprint) <= 1e-6 && c.vol > anchorEntry.vol + 1e-6) ||
        (Math.abs(c.footprint - anchorEntry.footprint) <= 1e-6 && Math.abs(c.vol - anchorEntry.vol) <= 1e-6 && c.bBox.min.y < anchorEntry.bBox.min.y)
      ) {
        anchorEntry = c;
      }
    }
    anchorBodyId = anchorEntry.b.id;

    // 3. Outward Vectors Relative to Grounded Anchor
    const anchorCenter = anchorEntry.bCenter;
    const anchorOrigin = new THREE.Vector3(anchorCenter.x, anchorEntry.bBox.min.y, anchorCenter.z);

    for (const e of entries) {
      e.homeDistToAnchor = e.bCenter.distanceTo(anchorOrigin);
      if (e.b.id === anchorBodyId) {
        e.offset.set(0, 0, 0);
        continue;
      }

      if (currentMode === 'axial_x' || currentMode === 'axial_y' || currentMode === 'axial_z') {
        const axis = /** @type {'x' | 'y' | 'z'} */ (currentMode.slice(-1));
        const delta = e.bCenter[axis] - anchorCenter[axis];
        const sign = axis === 'y'
          ? 1
          : (Math.abs(delta) > 1e-3 ? Math.sign(delta) : (e.idx % 2 === 0 ? 1 : -1));
        const mag = maxAsmDim * (0.22 + 0.30 * Math.min(1.5, Math.abs(delta) / Math.max(maxAsmDim * 0.5, 1)));
        e.offset.set(0, 0, 0);
        e.offset[axis] = sign * mag;
        if (axis === 'y') {
          e.offset.y = Math.max(e.offset.y, floorMinY - e.bBox.min.y);
        }
      } else {
        const rel = e.bCenter.clone().sub(anchorOrigin);
        const relLen = rel.length();
        if (relLen < 1e-3) {
          const angle = (e.idx / entries.length) * Math.PI * 2;
          rel.set(Math.cos(angle), 0.6, Math.sin(angle));
        }
        rel.y = Math.max(0, rel.y);
        if (rel.lengthSq() < 1e-6) rel.set(0, 1, 0);
        const dir = rel.normalize();
        const distRatio = Math.min(1.6, relLen / Math.max(maxAsmDim * 0.5, 1));
        const baseDist = maxAsmDim * (0.20 + 0.35 * distRatio);
        e.offset.copy(dir).multiplyScalar(baseDist);
        e.offset.y = Math.max(e.offset.y, floorMinY - e.bBox.min.y);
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
            const yDiff = ei.b.homeMinY - ej.b.homeMinY;
            const iIsInner = Math.abs(dDiff) > 1e-4
              ? dDiff < 0
              : (Math.abs(yDiff) > 1e-4 ? yDiff < 0 : ei.vol >= ej.vol);
            if (!iIsInner) {
              inner = ej;
              outer = ei;
            }
          }

          curCenterInner.copy(inner.bCenter).add(inner.offset);
          curCenterOuter.copy(outer.bCenter).add(outer.offset);

          /** @type {'x' | 'y' | 'z'} */
          let axis = 'y';
          let push = 0;
          let sign = 1;

          if (currentMode === 'axial_x' || currentMode === 'axial_y' || currentMode === 'axial_z') {
            axis = /** @type {'x' | 'y' | 'z'} */ (currentMode.slice(-1));
            const oMap = { x: ox, y: oy, z: oz };
            push = oMap[axis] + 1e-3;
            if (axis === 'y') {
              sign = 1;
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

            if (axis === 'y') {
              sign = 1;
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
          if (axis === 'y') {
            const outerCurMinY = outer.bBox.min.y + outer.offset.y;
            const innerCurMinY = inner.bBox.min.y + inner.offset.y;
            if (outerCurMinY < innerCurMinY && inner.b.id !== anchorBodyId) {
              upTarget = inner;
              downTarget = outer;
            }
          }

          upTarget.offset[axis] += sign * push * wOuter;
          if (wInner > 0) {
            if (axis === 'y') {
              const minAllowedY = floorMinY - downTarget.bBox.min.y;
              const desiredY = downTarget.offset.y - sign * push * wInner;
              const clampedY = Math.max(minAllowedY, desiredY);
              const blocked = clampedY - desiredY;
              downTarget.offset.y = clampedY;
              if (blocked > 0) {
                upTarget.offset.y += blocked;
              }
            } else {
              downTarget.offset[axis] -= sign * push * wInner;
            }
          }

          if (inner.b.id !== anchorBodyId) {
            inner.offset.y = Math.max(inner.offset.y, floorMinY - inner.bBox.min.y);
          }
          if (outer.b.id !== anchorBodyId) {
            outer.offset.y = Math.max(outer.offset.y, floorMinY - outer.bBox.min.y);
          }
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
   * applying legacy left-tree camera target offsets.
   * @param {number} percent
   * @param {boolean} [adaptCamera=true]
   */
  function setExplodeProgress(percent, adaptCamera = true) {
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

      // Offset strictly relative to body's actual homePosition, never dropping below floorMinY
      b.mesh.position.copy(home).addScaledVector(b.explodeOffset, factor);
      if (typeof b.homeMinY === 'number') {
        const currentMinY = b.homeMinY + (b.mesh.position.y - home.y);
        if (currentMinY < floorMinY) {
          b.mesh.position.y += (floorMinY - currentMinY);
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
      mode: currentMode
    });

    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(3);
    return currentPercent;
  }

  /**
   * Smoothly animate explode progress to targetPercent.
   * @param {number} targetPercent
   * @param {number} [duration=600]
   */
  function animateExplodeTo(targetPercent, duration = 600) {
    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    const start = currentPercent;
    const target = Math.max(0, Math.min(100, targetPercent));
    const delta = target - start;
    if (Math.abs(delta) < 0.5 || duration <= 0 || typeof requestAnimationFrame !== 'function') {
      setExplodeProgress(target);
      return;
    }

    const startTime = performance.now();
    function step(now) {
      const progress = Math.min(1.0, (now - startTime) / duration);
      const ease = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;
      setExplodeProgress(start + delta * ease);
      if (progress < 1.0) {
        animId = requestAnimationFrame(step);
      } else {
        setExplodeProgress(target);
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
    if (animId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animId);
      animId = null;
    }
    if (isInitialized) {
      setExplodeProgress(0, false);
    } else {
      currentPercent = 0;
    }
    clearTrails();
    isInitialized = false;
    frameState = null;
  }

  return {
    EXPLODE_MODES,
    initExplodeVectors,
    setExplodeMode,
    getExplodeMode: () => currentMode,
    setExplodeProgress,
    getExplodePercent: () => currentPercent,
    setTrailsActive: (active) => {
      isTrailsActive = Boolean(active);
      store.set('isExplodeTrailsActive', isTrailsActive, { silent: true });
      if (isInitialized) setExplodeProgress(currentPercent, false);
    },
    isTrailsActive: () => isTrailsActive,
    isAnimating: () => animId !== null,
    animateExplodeTo,
    cycleExplodeStage,
    getStageLabel,
    resetExplodedView,
    getTrailsGroup: () => trailsGroup,
    getAnchorBodyId: () => anchorBodyId
  };
}
