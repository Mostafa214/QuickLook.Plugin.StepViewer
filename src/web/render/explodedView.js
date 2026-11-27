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
    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      if (!b.homePosition) {
        b.homePosition = b.mesh.position.clone();
      } else {
        b.mesh.position.copy(b.homePosition);
      }
      b.mesh.updateMatrixWorld(true);
      const bBox = new THREE.Box3().setFromObject(b.mesh);
      if (!bBox.isEmpty()) asmBox.union(bBox);
    }

    const asmCenter = asmBox.getCenter(new THREE.Vector3());
    const asmSize = asmBox.getSize(new THREE.Vector3());
    const maxAsmDim = Math.max(asmSize.x, asmSize.y, asmSize.z, 10);
    floorMinY = asmBox.isEmpty() ? 0 : asmBox.min.y;

    // 2. Identify Anchor Body (largest volume stays grounded at its homePosition)
    let maxVol = -1;
    let foundAnchor = bodies[0].id;
    for (const b of bodies) {
      let vol = (b.data && typeof b.data.volumeMm3 === 'number') ? b.data.volumeMm3 : 0;
      if (vol <= 0 && b.mesh) {
        const s = new THREE.Box3().setFromObject(b.mesh).getSize(new THREE.Vector3());
        vol = s.x * s.y * s.z;
      }
      if (vol > maxVol) {
        maxVol = vol;
        foundAnchor = b.id;
      }
    }
    anchorBodyId = foundAnchor;

    // 3. Compute outward trajectories and dashed engineering trails
    const dashSize = Math.max(1.5, maxAsmDim * 0.02);
    const gapSize = Math.max(1.0, maxAsmDim * 0.015);

    bodies.forEach((b, idx) => {
      if (!b || !b.mesh) return;
      const bBox = new THREE.Box3().setFromObject(b.mesh);
      const bCenter = bBox.getCenter(new THREE.Vector3());
      b.homeCenter = bCenter.clone();

      if (b.id === anchorBodyId) {
        b.explodeOffset = new THREE.Vector3(0, 0, 0);
        b.trailLine = null;
        return;
      }

      let dir = new THREE.Vector3();
      if (currentMode === 'axial_x') {
        const sign = Math.sign(bCenter.x - asmCenter.x) || (idx % 2 === 0 ? 1 : -1);
        dir.set(sign, 0, 0);
      } else if (currentMode === 'axial_y') {
        const sign = Math.sign(bCenter.y - asmCenter.y) || (idx % 2 === 0 ? 1 : -1);
        dir.set(0, sign, 0);
      } else if (currentMode === 'axial_z') {
        const sign = Math.sign(bCenter.z - asmCenter.z) || (idx % 2 === 0 ? 1 : -1);
        dir.set(0, 0, sign);
      } else {
        dir = bCenter.clone().sub(asmCenter);
      }

      const distFromCenter = dir.length();
      if (distFromCenter < 1e-3) {
        const angle = (idx / bodies.length) * Math.PI * 2;
        const s = bBox.getSize(new THREE.Vector3());
        if (s.z > s.x * 1.5 && s.z > s.y * 1.5) dir.set(0, 0, idx % 2 === 0 ? 1 : -1);
        else if (s.y > s.x * 1.5 && s.y > s.z * 1.5) dir.set(0, idx % 2 === 0 ? 1 : -1, 0);
        else dir.set(Math.cos(angle), idx % 2 === 0 ? 0.4 : -0.4, Math.sin(angle));
      }
      dir.normalize();

      const spreadFactor = 0.55 + 0.45 * Math.min(1.8, distFromCenter / (maxAsmDim * 0.4));
      const maxDist = maxAsmDim * 0.45 * spreadFactor;
      if (currentMode === 'radial' && dir.y < 0) {
        const projectedMinY = bBox.min.y + dir.y * maxDist;
        if (projectedMinY < floorMinY || (bBox.min.y - floorMinY) < maxAsmDim * 0.1) {
          dir.y = Math.abs(dir.y);
          if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
          else dir.normalize();
        }
      }
      b.homeMinY = bBox.min.y;
      b.explodeOffset = dir.multiplyScalar(maxDist);
      b.explodeOffset.y = Math.max(b.explodeOffset.y, floorMinY - bBox.min.y);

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
    });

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
