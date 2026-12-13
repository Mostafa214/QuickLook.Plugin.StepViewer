/**
 * QuickLook CAD Studio v4 - Interactive 3D ViewCube & NavCube Engine (Three.js 0.187.0)
 *
 * - Single-WebGL-Context Architecture: 3D Three.js scene graph for 26-hitbox raycasting
 *   paired with zero-VRAM 2D affine canvas projection.
 * - Dynamic Industrial Dark & Studio Light themes synced via cadStore 'themeChanged'
 *   (rebuilds face canvas textures crisply — zero hardcoded dark cube in Light mode).
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';
import { UP_AXIS_PRESETS, resolveUpAxisPreset } from './upAxisFrame.js';

export const VIEWCUBE_FACE_NAMES = Object.freeze(['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK']);

export const VIEWCUBE_THEME_PALETTES = Object.freeze({
  dark: {
    normal: '#181C24',
    text: '#94A3B8',
    hover: '#EA580C',
    hoverText: '#FFFFFF',
    border: 'rgba(148, 163, 184, 0.24)',
    innerBorder: 'rgba(255, 255, 255, 0.08)',
    edgeStroke: 'rgba(148, 163, 184, 0.48)',
    edgeHex: 0x475569,
    cornerAccent: 'rgba(249, 115, 22, 0.72)'
  },
  light: {
    normal: '#F1F5F9',
    text: '#1E293B',
    hover: '#EA580C',
    hoverText: '#FFFFFF',
    border: 'rgba(100, 116, 139, 0.38)',
    innerBorder: 'rgba(15, 23, 42, 0.10)',
    edgeStroke: 'rgba(71, 85, 105, 0.58)',
    edgeHex: 0x94a3b8,
    cornerAccent: 'rgba(234, 88, 12, 0.85)'
  }
});

const L = 1.6;
const H = L / 2;
const b = 0.22;
const wf = L - 2 * b;
const c = H - b / 2;

/** @type {Record<string, { id: string, cat: 'face'|'edge'|'corner', faceIdx?: number, size: [number,number,number], pos: [number,number,number], dir: [number,number,number], up: [number,number,number] }>} */
export const VIEWCUBE_ORIENTATIONS = {
  RIGHT: { id: 'RIGHT', cat: 'face', faceIdx: 0, size: [b, wf, wf], pos: [c, 0, 0], dir: [1, 0, 0], up: [0, 1, 0] },
  LEFT: { id: 'LEFT', cat: 'face', faceIdx: 1, size: [b, wf, wf], pos: [-c, 0, 0], dir: [-1, 0, 0], up: [0, 1, 0] },
  TOP: { id: 'TOP', cat: 'face', faceIdx: 2, size: [wf, b, wf], pos: [0, c, 0], dir: [0, 1, 0], up: [0, 1, 0] },
  BOTTOM: { id: 'BOTTOM', cat: 'face', faceIdx: 3, size: [wf, b, wf], pos: [0, -c, 0], dir: [0, -1, 0], up: [0, 1, 0] },
  FRONT: { id: 'FRONT', cat: 'face', faceIdx: 4, size: [wf, wf, b], pos: [0, 0, c], dir: [0, 0, 1], up: [0, 1, 0] },
  BACK: { id: 'BACK', cat: 'face', faceIdx: 5, size: [wf, wf, b], pos: [0, 0, -c], dir: [0, 0, -1], up: [0, 1, 0] },

  TOP_FRONT: { id: 'TOP_FRONT', cat: 'edge', size: [wf, b, b], pos: [0, c, c], dir: [0, 1, 1], up: [0, 1, 0] },
  TOP_BACK: { id: 'TOP_BACK', cat: 'edge', size: [wf, b, b], pos: [0, c, -c], dir: [0, 1, -1], up: [0, 1, 0] },
  TOP_RIGHT: { id: 'TOP_RIGHT', cat: 'edge', size: [b, b, wf], pos: [c, c, 0], dir: [1, 1, 0], up: [0, 1, 0] },
  TOP_LEFT: { id: 'TOP_LEFT', cat: 'edge', size: [b, b, wf], pos: [-c, c, 0], dir: [-1, 1, 0], up: [0, 1, 0] },
  BOTTOM_FRONT: { id: 'BOTTOM_FRONT', cat: 'edge', size: [wf, b, b], pos: [0, -c, c], dir: [0, -1, 1], up: [0, 1, 0] },
  BOTTOM_BACK: { id: 'BOTTOM_BACK', cat: 'edge', size: [wf, b, b], pos: [0, -c, -c], dir: [0, -1, -1], up: [0, 1, 0] },
  BOTTOM_RIGHT: { id: 'BOTTOM_RIGHT', cat: 'edge', size: [b, b, wf], pos: [c, -c, 0], dir: [1, -1, 0], up: [0, 1, 0] },
  BOTTOM_LEFT: { id: 'BOTTOM_LEFT', cat: 'edge', size: [b, b, wf], pos: [-c, -c, 0], dir: [-1, -1, 0], up: [0, 1, 0] },
  FRONT_RIGHT: { id: 'FRONT_RIGHT', cat: 'edge', size: [b, wf, b], pos: [c, 0, c], dir: [1, 0, 1], up: [0, 1, 0] },
  FRONT_LEFT: { id: 'FRONT_LEFT', cat: 'edge', size: [b, wf, b], pos: [-c, 0, c], dir: [-1, 0, 1], up: [0, 1, 0] },
  BACK_RIGHT: { id: 'BACK_RIGHT', cat: 'edge', size: [b, wf, b], pos: [c, 0, -c], dir: [1, 0, -1], up: [0, 1, 0] },
  BACK_LEFT: { id: 'BACK_LEFT', cat: 'edge', size: [b, wf, b], pos: [-c, 0, -c], dir: [-1, 0, -1], up: [0, 1, 0] },

  TOP_FRONT_RIGHT: { id: 'TOP_FRONT_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, c, c], dir: [1, 1, 1], up: [0, 1, 0] },
  TOP_FRONT_LEFT: { id: 'TOP_FRONT_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, c, c], dir: [-1, 1, 1], up: [0, 1, 0] },
  TOP_BACK_RIGHT: { id: 'TOP_BACK_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, c, -c], dir: [1, 1, -1], up: [0, 1, 0] },
  TOP_BACK_LEFT: { id: 'TOP_BACK_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, c, -c], dir: [-1, 1, -1], up: [0, 1, 0] },
  BOTTOM_FRONT_RIGHT: { id: 'BOTTOM_FRONT_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, -c, c], dir: [1, -1, 1], up: [0, 1, 0] },
  BOTTOM_FRONT_LEFT: { id: 'BOTTOM_FRONT_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, -c, c], dir: [-1, -1, 1], up: [0, 1, 0] },
  BOTTOM_BACK_RIGHT: { id: 'BOTTOM_BACK_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, -c, -c], dir: [1, -1, -1], up: [0, 1, 0] },
  BOTTOM_BACK_LEFT: { id: 'BOTTOM_BACK_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, -c, -c], dir: [-1, -1, -1], up: [0, 1, 0] }
};
VIEWCUBE_ORIENTATIONS.ISO = VIEWCUBE_ORIENTATIONS.TOP_FRONT_RIGHT;

const CUBE_FACE_QUADS = [
  { faceIdx: 0, normal: [1, 0, 0], corners: [[H, H, H], [H, H, -H], [H, -H, -H], [H, -H, H]] },
  { faceIdx: 1, normal: [-1, 0, 0], corners: [[-H, H, -H], [-H, H, H], [-H, -H, H], [-H, -H, -H]] },
  { faceIdx: 2, normal: [0, 1, 0], corners: [[-H, H, -H], [H, H, -H], [H, H, H], [-H, H, H]] },
  { faceIdx: 3, normal: [0, -1, 0], corners: [[-H, -H, H], [H, -H, H], [H, -H, -H], [-H, -H, -H]] },
  { faceIdx: 4, normal: [0, 0, 1], corners: [[-H, H, H], [H, H, H], [H, -H, H], [-H, -H, H]] },
  { faceIdx: 5, normal: [0, 0, -1], corners: [[H, H, -H], [-H, H, -H], [-H, -H, -H], [H, -H, -H]] }
];

const TRIAD_AXES = Object.freeze([
  { id: '+X', dir: [1, 0, 0], label: 'X', color: '#EF4444', positive: true },
  { id: '-X', dir: [-1, 0, 0], label: '-X', color: 'rgba(239, 68, 68, 0.55)', positive: false },
  { id: '+Y', dir: [0, 1, 0], label: 'Y', color: '#22C55E', positive: true },
  { id: '-Y', dir: [0, -1, 0], label: '-Y', color: 'rgba(34, 197, 94, 0.55)', positive: false },
  { id: '+Z', dir: [0, 0, 1], label: 'Z', color: '#3B82F6', positive: true },
  { id: '-Z', dir: [0, 0, -1], label: '-Z', color: 'rgba(59, 130, 246, 0.55)', positive: false }
]);

/**
 * Create a crisp theme-aware face CanvasTexture (or headless metadata texture in Node tests).
 * @param {string} label
 * @param {boolean} isHovered
 * @param {'dark' | 'light'} theme
 */
export function createViewCubeFaceTexture(label, isHovered = false, theme = 'dark') {
  const palette = theme === 'light' ? VIEWCUBE_THEME_PALETTES.light : VIEWCUBE_THEME_PALETTES.dark;

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    const tex = new THREE.DataTexture(new Uint8Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData = {
      label,
      isHovered,
      theme,
      fillColor: isHovered ? palette.hover : palette.normal,
      textColor: isHovered ? palette.hoverText : palette.text
    };
    tex.needsUpdate = true;
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = isHovered ? palette.hover : palette.normal;
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = isHovered ? '#F97316' : palette.border;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, 248, 248);

    ctx.strokeStyle = palette.innerBorder;
    ctx.lineWidth = 2;
    ctx.strokeRect(35, 35, 186, 186);

    ctx.fillStyle = isHovered ? '#FFFFFF' : palette.cornerAccent;
    ctx.fillRect(8, 8, 12, 12);
    ctx.fillRect(236, 8, 12, 12);
    ctx.fillRect(8, 236, 12, 12);
    ctx.fillRect(236, 236, 12, 12);

    ctx.fillStyle = isHovered ? palette.hoverText : palette.text;
    ctx.font = 'bold 44px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 128, 128);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.userData = {
    label,
    isHovered,
    theme,
    fillColor: isHovered ? palette.hover : palette.normal,
    textColor: isHovered ? palette.hoverText : palette.text
  };
  return texture;
}

/**
 * Create a ViewCube engine instance.
 * @param {{
 *   store?: typeof cadStore,
 *   getCamera?: () => (THREE.Camera | null),
 *   getControls?: () => any,
 *   getModelGroup?: () => (THREE.Object3D | null),
 *   getUpAxisController?: () => any,
 *   computeSafeCameraDistance?: (box: THREE.Box3, padding?: number) => number,
 *   tweenCamera?: (targetPos: THREE.Vector3, targetLookAt: THREE.Vector3, targetUp?: THREE.Vector3, duration?: number) => void,
 *   toggleProjectionMode?: () => void
 * }} [deps]
 */
export function createViewCubeEngine(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {'dark' | 'light'} */
  let currentTheme = store.get('theme') === 'light' ? 'light' : 'dark';
  let isInitialized = false;

  /** @type {THREE.Scene | null} */
  let cubeScene = null;
  /** @type {THREE.OrthographicCamera | null} */
  let cubeCamera = null;
  /** @type {THREE.Mesh | null} */
  let cubeMesh = null;
  /** @type {THREE.LineSegments | null} */
  let cubeEdges = null;
  /** @type {HTMLCanvasElement | null} */
  let cubeCanvas = null;
  /** @type {CanvasRenderingContext2D | null} */
  let cubeCtx2d = null;
  /** @type {HTMLCanvasElement | null} */
  let triadCanvas = null;
  /** @type {CanvasRenderingContext2D | null} */
  let triadCtx2d = null;

  /** @type {THREE.Mesh[]} */
  const hitboxMeshes = [];
  /** @type {THREE.Mesh | null} */
  let hoveredHitbox = null;
  /** @type {THREE.Texture[]} */
  let faceTexturesNormal = [];
  /** @type {THREE.Texture[]} */
  let faceTexturesHover = [];

  /** @type {Array<{ id: string, x: number, y: number, canvasX: number, canvasY: number, depth: number, positive: boolean, dir: readonly number[], label: string, color: string }>} */
  let triadTipHitboxes = [];
  /** @type {string | null} */
  let hoveredTriadAxis = null;

  const basisQuat = new THREE.Quaternion();
  const basisQuatInv = new THREE.Quaternion();
  const basisMatrix = new THREE.Matrix4();

  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  const tmpVec = new THREE.Vector3();
  const tmpNormal = new THREE.Vector3();

  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function syncBasisFromPreset(presetInput) {
    const preset = resolveUpAxisPreset(presetInput);
    const right = new THREE.Vector3(preset.right[0], preset.right[1], preset.right[2]).normalize();
    const up = new THREE.Vector3(preset.up[0], preset.up[1], preset.up[2]).normalize();
    const front = new THREE.Vector3(preset.front[0], preset.front[1], preset.front[2]).normalize();
    basisMatrix.makeBasis(right, up, front);
    basisQuat.setFromRotationMatrix(basisMatrix);
    basisQuatInv.copy(basisQuat).invert();
  }

  function syncBasisFromUpAxis() {
    const upCtrl = deps.getUpAxisController ? deps.getUpAxisController() : null;
    if (upCtrl && typeof upCtrl.getPreset === 'function') {
      syncBasisFromPreset(upCtrl.getPreset());
      return;
    }
    const effId = store.get('effectiveUpAxis') || 'Y';
    syncBasisFromPreset(UP_AXIS_PRESETS[effId] || effId);
  }

  function disposeFaceTextures() {
    for (const t of faceTexturesNormal) if (t) t.dispose();
    for (const t of faceTexturesHover) if (t) t.dispose();
    faceTexturesNormal = [];
    faceTexturesHover = [];
  }

  function rebuildFaceTextures() {
    disposeFaceTextures();
    faceTexturesNormal = VIEWCUBE_FACE_NAMES.map((name) => createViewCubeFaceTexture(name, false, currentTheme));
    faceTexturesHover = VIEWCUBE_FACE_NAMES.map((name) => createViewCubeFaceTexture(name, true, currentTheme));

    if (cubeMesh && Array.isArray(cubeMesh.material)) {
      const hoveredFaceIdx = (hoveredHitbox && hoveredHitbox.userData?.def?.cat === 'face')
        ? hoveredHitbox.userData.def.faceIdx
        : -1;
      for (let i = 0; i < VIEWCUBE_FACE_NAMES.length; i++) {
        const mat = /** @type {THREE.MeshBasicMaterial} */ (cubeMesh.material[i]);
        if (mat) {
          mat.map = i === hoveredFaceIdx ? faceTexturesHover[i] : faceTexturesNormal[i];
          mat.needsUpdate = true;
        }
      }
    }

    if (cubeEdges && cubeEdges.material && !Array.isArray(cubeEdges.material)) {
      const palette = currentTheme === 'light' ? VIEWCUBE_THEME_PALETTES.light : VIEWCUBE_THEME_PALETTES.dark;
      /** @type {THREE.LineBasicMaterial} */ (cubeEdges.material).color.setHex(palette.edgeHex);
      cubeEdges.material.needsUpdate = true;
    }
  }

  /**
   * Switch ViewCube theme ('dark' | 'light') and rebuild face textures crisply.
   * @param {'dark' | 'light' | string} theme
   */
  function setTheme(theme) {
    const nextTheme = String(theme || '').toLowerCase() === 'light' ? 'light' : 'dark';
    currentTheme = nextTheme;
    if (isInitialized) {
      rebuildFaceTextures();
      update();
    }
    return currentTheme;
  }

  function resetHoverMaterial() {
    if (!hoveredHitbox) return;
    /** @type {THREE.MeshBasicMaterial} */ (hoveredHitbox.material).opacity = 0.0;
    const def = hoveredHitbox.userData?.def;
    if (def && def.cat === 'face' && typeof def.faceIdx === 'number' && cubeMesh && Array.isArray(cubeMesh.material)) {
      const mat = /** @type {THREE.MeshBasicMaterial} */ (cubeMesh.material[def.faceIdx]);
      if (mat && faceTexturesNormal[def.faceIdx]) {
        mat.map = faceTexturesNormal[def.faceIdx];
        mat.needsUpdate = true;
      }
    }
    hoveredHitbox = null;
  }

  function resolveSafeCameraDistance() {
    let dist = 100;
    const modelGroup = deps.getModelGroup ? deps.getModelGroup() : null;
    if (modelGroup && modelGroup.children.length > 0) {
      const box = new THREE.Box3().setFromObject(modelGroup);
      if (!box.isEmpty()) {
        if (deps.computeSafeCameraDistance) {
          dist = deps.computeSafeCameraDistance(box, 1.25);
        } else {
          const sz = box.getSize(new THREE.Vector3());
          dist = Math.max(sz.x, sz.y, sz.z) * 1.8;
        }
      }
    }
    return dist;
  }

  /** @param {string} orientationKey */
  function rotateToOrientation(orientationKey) {
    const camera = deps.getCamera ? deps.getCamera() : null;
    const controls = deps.getControls ? deps.getControls() : null;
    if (!camera || !controls) return;

    syncBasisFromUpAxis();

    const key = String(orientationKey || 'ISO').toUpperCase();
    const orient = VIEWCUBE_ORIENTATIONS[key] || VIEWCUBE_ORIENTATIONS.ISO;

    const center = controls.target.clone();
    const dist = resolveSafeCameraDistance();

    const localDir = new THREE.Vector3(orient.dir[0], orient.dir[1], orient.dir[2]).normalize();
    let localUp = new THREE.Vector3(orient.up[0], orient.up[1], orient.up[2]).normalize();
    if (Math.abs(localDir.dot(localUp)) > 0.999) {
      localUp.set(0, 0, localDir.y >= 0 ? -1 : 1);
    }

    const worldDir = localDir.applyQuaternion(basisQuat).normalize();
    const worldUp = localUp.applyQuaternion(basisQuat).normalize();
    const targetPos = center.clone().addScaledVector(worldDir, dist);

    if (deps.tweenCamera) {
      deps.tweenCamera(targetPos, center, worldUp, 450);
    } else {
      camera.up.copy(worldUp);
      camera.position.copy(targetPos);
      camera.lookAt(center);
      controls.target.copy(center);
      controls.update();
      update();
    }
  }

  /**
   * Roll the active camera around its view direction by angleRad (e.g. +-Math.PI / 2).
   * @param {number} [angleRad]
   * @param {{ duration?: number }} [options]
   */
  function rollCamera(angleRad = Math.PI / 2, options = {}) {
    const camera = deps.getCamera ? deps.getCamera() : null;
    const controls = deps.getControls ? deps.getControls() : null;
    if (!camera || !controls) return null;

    const target = controls.target ? controls.target.clone() : new THREE.Vector3();
    const forward = target.clone().sub(camera.position);
    if (forward.lengthSq() < 1e-10) {
      camera.getWorldDirection(forward);
    }
    if (forward.lengthSq() < 1e-10) forward.set(0, 0, -1);
    forward.normalize();

    const curUp = (camera.up && camera.up.lengthSq() > 1e-8)
      ? camera.up.clone().normalize()
      : new THREE.Vector3(0, 1, 0);
    curUp.addScaledVector(forward, -curUp.dot(forward));
    if (curUp.lengthSq() < 1e-8) {
      curUp.set(0, 1, 0).addScaledVector(forward, -forward.y);
      if (curUp.lengthSq() < 1e-8) curUp.set(1, 0, 0);
    }
    curUp.normalize();

    const qRoll = new THREE.Quaternion().setFromAxisAngle(forward, Number(angleRad) || 0);
    const nextUp = curUp.clone().applyQuaternion(qRoll).normalize();
    const duration = typeof options.duration === 'number' ? options.duration : 220;

    if (deps.tweenCamera) {
      deps.tweenCamera(camera.position.clone(), target, nextUp, duration);
    } else {
      camera.up.copy(nextUp);
      camera.lookAt(target);
      controls.target.copy(target);
      controls.update();
      update();
    }
    return nextUp;
  }

  /**
   * Snap camera smoothly along a world triad axis ('+X'|'-X'|'+Y'|'-Y'|'+Z'|'-Z').
   * @param {string} axisId
   * @param {{ duration?: number }} [options]
   */
  function snapToAxis(axisId, options = {}) {
    const camera = deps.getCamera ? deps.getCamera() : null;
    const controls = deps.getControls ? deps.getControls() : null;
    if (!camera || !controls) return null;

    const normalized = String(axisId || '+X').trim().toUpperCase();
    const canonicalId = (normalized === 'X' || normalized === 'Y' || normalized === 'Z')
      ? ('+' + normalized)
      : normalized;
    const axisEntry = TRIAD_AXES.find((a) => a.id === canonicalId);
    if (!axisEntry) return null;

    syncBasisFromUpAxis();
    const upCtrl = deps.getUpAxisController ? deps.getUpAxisController() : null;
    const activeUp = upCtrl && typeof upCtrl.getEffectiveUpVector === 'function'
      ? upCtrl.getEffectiveUpVector()
      : new THREE.Vector3(0, 1, 0).applyQuaternion(basisQuat).normalize();

    const dir = new THREE.Vector3(axisEntry.dir[0], axisEntry.dir[1], axisEntry.dir[2]).normalize();
    const targetUp = activeUp.clone().addScaledVector(dir, -activeUp.dot(dir));
    if (targetUp.lengthSq() < 1e-6) {
      const preset = upCtrl && typeof upCtrl.getPreset === 'function'
        ? upCtrl.getPreset()
        : UP_AXIS_PRESETS.Y;
      const frontVec = new THREE.Vector3(preset.front[0], preset.front[1], preset.front[2]).normalize();
      const cand = dir.dot(activeUp) >= 0 ? frontVec.negate() : frontVec;
      cand.addScaledVector(dir, -cand.dot(dir));
      if (cand.lengthSq() > 1e-6) targetUp.copy(cand).normalize();
      else targetUp.set(0, Math.abs(dir.y) < 0.9 ? 1 : 0, Math.abs(dir.y) < 0.9 ? 0 : -1).normalize();
    } else {
      targetUp.normalize();
    }

    const center = controls.target ? controls.target.clone() : new THREE.Vector3();
    const dist = resolveSafeCameraDistance();
    const targetPos = center.clone().addScaledVector(dir, dist);
    const duration = typeof options.duration === 'number' ? options.duration : 350;

    if (deps.tweenCamera) {
      deps.tweenCamera(targetPos, center, targetUp, duration);
    } else {
      camera.up.copy(targetUp);
      camera.position.copy(targetPos);
      camera.lookAt(center);
      controls.target.copy(center);
      controls.update();
      update();
    }
    return { axis: axisEntry.id, targetPos, targetUp };
  }

  function projectToCubeCanvas(x, y, z, w, h) {
    tmpVec.set(x, y, z).project(/** @type {THREE.OrthographicCamera} */ (cubeCamera));
    return {
      x: (tmpVec.x * 0.5 + 0.5) * w,
      y: (-tmpVec.y * 0.5 + 0.5) * h,
      z: tmpVec.z
    };
  }

  function renderViewCube2D() {
    if (!cubeCtx2d || !cubeCanvas || !cubeCamera) return;
    const w = cubeCanvas.width || 110;
    const h = cubeCanvas.height || 110;
    const ctx = cubeCtx2d;
    const palette = currentTheme === 'light' ? VIEWCUBE_THEME_PALETTES.light : VIEWCUBE_THEME_PALETTES.dark;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const viewDir = new THREE.Vector3(0, 0, 1).applyQuaternion(cubeCamera.quaternion);
    const visibleFaces = [];

    for (const fq of CUBE_FACE_QUADS) {
      tmpNormal.set(fq.normal[0], fq.normal[1], fq.normal[2]);
      const facing = tmpNormal.dot(viewDir);
      if (facing <= 1e-4) continue;
      const p0 = projectToCubeCanvas(fq.corners[0][0], fq.corners[0][1], fq.corners[0][2], w, h);
      const p1 = projectToCubeCanvas(fq.corners[1][0], fq.corners[1][1], fq.corners[1][2], w, h);
      const p2 = projectToCubeCanvas(fq.corners[2][0], fq.corners[2][1], fq.corners[2][2], w, h);
      const p3 = projectToCubeCanvas(fq.corners[3][0], fq.corners[3][1], fq.corners[3][2], w, h);
      visibleFaces.push({ fq, depth: (p0.z + p1.z + p2.z + p3.z) * 0.25, pts: [p0, p1, p2, p3] });
    }

    visibleFaces.sort((a, b) => b.depth - a.depth);
    const hoveredDef = hoveredHitbox?.userData?.def || null;

    for (const vf of visibleFaces) {
      const fIdx = vf.fq.faceIdx;
      const isFaceHovered = Boolean(hoveredDef && hoveredDef.cat === 'face' && hoveredDef.faceIdx === fIdx);
      const tex = isFaceHovered ? faceTexturesHover[fIdx] : faceTexturesNormal[fIdx];
      const img = tex && tex.image;
      const [p0, p1, , p3] = vf.pts;

      if (img && typeof ctx.drawImage === 'function') {
        const ux = (p1.x - p0.x) / 256;
        const uy = (p1.y - p0.y) / 256;
        const vx = (p3.x - p0.x) / 256;
        const vy = (p3.y - p0.y) / 256;
        ctx.save();
        ctx.setTransform(ux, uy, vx, vy, p0.x, p0.y);
        ctx.globalAlpha = 0.95;
        ctx.drawImage(img, 0, 0, 256, 256);
        ctx.restore();
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.moveTo(vf.pts[0].x, vf.pts[0].y);
      ctx.lineTo(vf.pts[1].x, vf.pts[1].y);
      ctx.lineTo(vf.pts[2].x, vf.pts[2].y);
      ctx.lineTo(vf.pts[3].x, vf.pts[3].y);
      ctx.closePath();
      ctx.strokeStyle = isFaceHovered ? '#F97316' : palette.edgeStroke;
      ctx.lineWidth = Math.max(1.2, (w / 110) * 1.3);
      ctx.stroke();
    }

    if (hoveredDef && (hoveredDef.cat === 'edge' || hoveredDef.cat === 'corner')) {
      const centerPt = projectToCubeCanvas(hoveredDef.pos[0], hoveredDef.pos[1], hoveredDef.pos[2], w, h);
      const radius = (hoveredDef.cat === 'corner' ? 8 : 10) * (w / 110);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.arc(centerPt.x, centerPt.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = hoveredDef.cat === 'corner' ? 'rgba(249, 115, 22, 0.88)' : 'rgba(234, 88, 12, 0.78)';
      ctx.fill();
    }
  }

  function renderTriad2D() {
    const mainCam = deps.getCamera ? deps.getCamera() : null;
    const camQuatInv = mainCam ? mainCam.quaternion.clone().invert() : new THREE.Quaternion();

    const w = (triadCanvas && triadCanvas.width > 0) ? triadCanvas.width : 70;
    const h = (triadCanvas && triadCanvas.height > 0) ? triadCanvas.height : 70;
    const cssW = 70;
    const cssH = 70;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const armCss = 22;
    const armPx = (w / cssW) * armCss;

    const projected = TRIAD_AXES.map((ax) => {
      tmpVec.set(ax.dir[0], ax.dir[1], ax.dir[2]).applyQuaternion(camQuatInv);
      return {
        id: ax.id,
        label: ax.label,
        color: ax.color,
        positive: ax.positive,
        dir: ax.dir,
        x: cssW * 0.5 + tmpVec.x * armCss,
        y: cssH * 0.5 - tmpVec.y * armCss,
        canvasX: cx + tmpVec.x * armPx,
        canvasY: cy - tmpVec.y * armPx,
        depth: tmpVec.z
      };
    });

    triadTipHitboxes = projected;
    if (!triadCtx2d || !triadCanvas) return;

    const ctx = triadCtx2d;
    const scale = w / cssW;
    const isLight = currentTheme === 'light';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Draw back-to-front so foreground tips sit cleanly above rear axes
    const ordered = projected.slice().sort((a, b) => a.depth - b.depth);
    for (const item of ordered) {
      const isHovered = hoveredTriadAxis === item.id;
      ctx.save();
      ctx.beginPath();
      if (!item.positive) {
        ctx.setLineDash([2.5 * scale, 2.5 * scale]);
      }
      ctx.moveTo(cx, cy);
      ctx.lineTo(item.canvasX, item.canvasY);
      ctx.strokeStyle = isHovered ? '#F97316' : item.color;
      ctx.lineWidth = (item.positive ? 1.8 : 1.1) * scale;
      ctx.stroke();
      ctx.setLineDash([]);

      const tipRadius = (isHovered ? 5.5 : (item.positive ? 3.5 : 2.6)) * scale;
      ctx.beginPath();
      ctx.arc(item.canvasX, item.canvasY, tipRadius, 0, Math.PI * 2);
      ctx.fillStyle = isHovered ? '#EA580C' : item.color;
      ctx.fill();

      if (item.positive || isHovered) {
        ctx.font = `700 ${Math.round(9.5 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = isHovered ? '#F97316' : (isLight ? '#0F172A' : '#E2E8F0');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const dx = item.canvasX - cx;
        const dy = item.canvasY - cy;
        const len = Math.hypot(dx, dy) || 1;
        const labelDist = 8.5 * scale;
        ctx.fillText(item.label, item.canvasX + (dx / len) * labelDist, item.canvasY + (dy / len) * labelDist);
      }
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, 2.4 * scale, 0, Math.PI * 2);
    ctx.fillStyle = isLight ? '#475569' : '#94A3B8';
    ctx.fill();
  }

  /**
   * Hit-test clickable triad axis tips in CSS coordinates (0..70).
   * @param {number} cssX
   * @param {number} cssY
   * @param {number} [maxRadius=13]
   */
  function hitTestTriadTip(cssX, cssY, maxRadius = 13) {
    let best = null;
    for (const tip of triadTipHitboxes) {
      const dist = Math.hypot(cssX - tip.x, cssY - tip.y);
      if (dist > maxRadius) continue;
      if (!best || tip.depth > best.tip.depth + 0.12 || (Math.abs(tip.depth - best.tip.depth) <= 0.12 && dist < best.dist)) {
        best = { tip, dist };
      }
    }
    return best ? best.tip : null;
  }

  function update() {
    if (!isInitialized || !cubeCamera || !cubeMesh) return;
    const mainCam = deps.getCamera ? deps.getCamera() : null;
    if (mainCam) {
      const relQuat = basisQuatInv.clone().multiply(mainCam.quaternion);
      cubeCamera.position.set(0, 0, 3.5).applyQuaternion(relQuat);
      cubeCamera.quaternion.copy(relQuat);
      cubeCamera.updateMatrixWorld(true);
      cubeCamera.updateProjectionMatrix();
    }
    renderViewCube2D();
    renderTriad2D();
  }

  /**
   * Initialize the ViewCube scene graph and optional DOM canvas bindings.
   * @param {{
   *   canvas?: HTMLCanvasElement | null,
   *   triadCanvas?: HTMLCanvasElement | null,
   *   rollCcwBtn?: HTMLElement | null,
   *   rollCwBtn?: HTMLElement | null,
   *   theme?: 'dark' | 'light'
   * }} [options]
   */
  function init(options = {}) {
    if (options.theme) {
      currentTheme = options.theme === 'light' ? 'light' : 'dark';
    } else {
      currentTheme = store.get('theme') === 'light' ? 'light' : 'dark';
    }

    syncBasisFromUpAxis();

    cubeCanvas = options.canvas !== undefined
      ? options.canvas
      : (typeof document !== 'undefined' ? /** @type {HTMLCanvasElement | null} */ (document.getElementById('viewcube-canvas')) : null);

    triadCanvas = options.triadCanvas !== undefined
      ? options.triadCanvas
      : (typeof document !== 'undefined' ? /** @type {HTMLCanvasElement | null} */ (document.getElementById('triad-canvas')) : null);

    cubeScene = new THREE.Scene();
    cubeCamera = new THREE.OrthographicCamera(-1.4, 1.4, 1.4, -1.4, 0.1, 50);
    cubeCamera.position.set(0, 0, 4);

    if (cubeCanvas) {
      const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.0);
      cubeCanvas.width = Math.round(110 * dpr);
      cubeCanvas.height = Math.round(110 * dpr);
      if (cubeCanvas.style) {
        cubeCanvas.style.width = '110px';
        cubeCanvas.style.height = '110px';
      }
      cubeCtx2d = typeof cubeCanvas.getContext === 'function' ? cubeCanvas.getContext('2d') : null;
    }

    if (triadCanvas) {
      const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.0);
      triadCanvas.width = Math.round(70 * dpr);
      triadCanvas.height = Math.round(70 * dpr);
      if (triadCanvas.style) {
        triadCanvas.style.width = '70px';
        triadCanvas.style.height = '70px';
        triadCanvas.style.pointerEvents = 'auto';
      }
      triadCtx2d = typeof triadCanvas.getContext === 'function' ? triadCanvas.getContext('2d') : null;
    }

    faceTexturesNormal = VIEWCUBE_FACE_NAMES.map((name) => createViewCubeFaceTexture(name, false, currentTheme));
    faceTexturesHover = VIEWCUBE_FACE_NAMES.map((name) => createViewCubeFaceTexture(name, true, currentTheme));

    const materials = VIEWCUBE_FACE_NAMES.map((_, idx) => new THREE.MeshBasicMaterial({
      map: faceTexturesNormal[idx],
      transparent: true,
      opacity: 0.95
    }));

    const geom = new THREE.BoxGeometry(1.6, 1.6, 1.6);
    cubeMesh = new THREE.Mesh(geom, materials);
    cubeScene.add(cubeMesh);

    const palette = currentTheme === 'light' ? VIEWCUBE_THEME_PALETTES.light : VIEWCUBE_THEME_PALETTES.dark;
    cubeEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geom),
      new THREE.LineBasicMaterial({ color: palette.edgeHex, transparent: true, opacity: 0.75 })
    );
    cubeMesh.add(cubeEdges);

    hitboxMeshes.length = 0;
    const hitboxGroup = new THREE.Group();
    cubeScene.add(hitboxGroup);

    for (const [id, def] of Object.entries(VIEWCUBE_ORIENTATIONS)) {
      if (id === 'ISO') continue;
      const hbGeom = new THREE.BoxGeometry(def.size[0], def.size[1], def.size[2]);
      const hbMat = new THREE.MeshBasicMaterial({
        color: def.cat === 'corner' ? 0xf97316 : 0xea580c,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(hbGeom, hbMat);
      mesh.position.set(def.pos[0], def.pos[1], def.pos[2]);
      mesh.name = 'hitbox_' + id;
      mesh.userData = { id, def, orientation: id };
      hitboxGroup.add(mesh);
      hitboxMeshes.push(mesh);
    }
    cubeScene.updateMatrixWorld(true);

    if (cubeCanvas && typeof cubeCanvas.addEventListener === 'function') {
      const onMove = (e) => {
        const rect = cubeCanvas.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, cubeCamera);
        const intersects = raycaster.intersectObjects(hitboxMeshes);
        if (intersects.length > 0) {
          const hit = /** @type {THREE.Mesh} */ (intersects[0].object);
          if (hoveredHitbox !== hit) {
            resetHoverMaterial();
            hoveredHitbox = hit;
            const def = hit.userData.def;
            if (def.cat === 'face' && typeof def.faceIdx === 'number' && Array.isArray(cubeMesh.material)) {
              const mat = /** @type {THREE.MeshBasicMaterial} */ (cubeMesh.material[def.faceIdx]);
              if (mat && faceTexturesHover[def.faceIdx]) {
                mat.map = faceTexturesHover[def.faceIdx];
                mat.needsUpdate = true;
              }
            }
            update();
          }
          cubeCanvas.style.cursor = 'pointer';
        } else {
          if (hoveredHitbox) {
            resetHoverMaterial();
            update();
          }
          cubeCanvas.style.cursor = 'default';
        }
      };
      const onLeave = () => {
        if (hoveredHitbox) {
          resetHoverMaterial();
          update();
        }
        cubeCanvas.style.cursor = 'default';
      };
      const onClick = (e) => {
        const rect = cubeCanvas.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, cubeCamera);
        const intersects = raycaster.intersectObjects(hitboxMeshes);
        if (intersects.length > 0) {
          rotateToOrientation(intersects[0].object.userData.id);
        }
      };
      cubeCanvas.addEventListener('pointermove', onMove);
      cubeCanvas.addEventListener('pointerleave', onLeave);
      cubeCanvas.addEventListener('click', onClick);
      unsubscribers.push(() => {
        cubeCanvas.removeEventListener('pointermove', onMove);
        cubeCanvas.removeEventListener('pointerleave', onLeave);
        cubeCanvas.removeEventListener('click', onClick);
      });
    }

    if (triadCanvas && typeof triadCanvas.addEventListener === 'function') {
      const getTriadCssCoords = (e) => {
        const rect = typeof triadCanvas.getBoundingClientRect === 'function'
          ? triadCanvas.getBoundingClientRect()
          : { left: 0, top: 0, width: 70, height: 70 };
        const rw = rect.width > 0 ? rect.width : 70;
        const rh = rect.height > 0 ? rect.height : 70;
        return {
          x: ((Number(e.clientX) - (rect.left || 0)) / rw) * 70,
          y: ((Number(e.clientY) - (rect.top || 0)) / rh) * 70
        };
      };
      const onTriadMove = (e) => {
        const pt = getTriadCssCoords(e);
        const hit = hitTestTriadTip(pt.x, pt.y);
        const nextHover = hit ? hit.id : null;
        if (nextHover !== hoveredTriadAxis) {
          hoveredTriadAxis = nextHover;
          renderTriad2D();
        }
        if (triadCanvas.style) {
          triadCanvas.style.cursor = hit ? 'pointer' : 'default';
        }
      };
      const onTriadLeave = () => {
        if (hoveredTriadAxis !== null) {
          hoveredTriadAxis = null;
          renderTriad2D();
        }
        if (triadCanvas.style) triadCanvas.style.cursor = 'default';
      };
      const onTriadClick = (e) => {
        const pt = getTriadCssCoords(e);
        const hit = hitTestTriadTip(pt.x, pt.y);
        if (hit) {
          snapToAxis(hit.id);
        }
      };
      triadCanvas.addEventListener('pointermove', onTriadMove);
      triadCanvas.addEventListener('pointerleave', onTriadLeave);
      triadCanvas.addEventListener('click', onTriadClick);
      unsubscribers.push(() => {
        triadCanvas.removeEventListener('pointermove', onTriadMove);
        triadCanvas.removeEventListener('pointerleave', onTriadLeave);
        triadCanvas.removeEventListener('click', onTriadClick);
      });
    }

    const rollCcwBtn = options.rollCcwBtn !== undefined
      ? options.rollCcwBtn
      : (typeof document !== 'undefined' ? document.getElementById('vc-btn-roll-ccw') : null);
    const rollCwBtn = options.rollCwBtn !== undefined
      ? options.rollCwBtn
      : (typeof document !== 'undefined' ? document.getElementById('vc-btn-roll-cw') : null);
    if (rollCcwBtn && typeof rollCcwBtn.addEventListener === 'function') {
      const onRollCcw = (e) => {
        e?.preventDefault?.();
        rollCamera(Math.PI / 2);
      };
      rollCcwBtn.addEventListener('click', onRollCcw);
      unsubscribers.push(() => rollCcwBtn.removeEventListener?.('click', onRollCcw));
    }
    if (rollCwBtn && typeof rollCwBtn.addEventListener === 'function') {
      const onRollCw = (e) => {
        e?.preventDefault?.();
        rollCamera(-Math.PI / 2);
      };
      rollCwBtn.addEventListener('click', onRollCw);
      unsubscribers.push(() => rollCwBtn.removeEventListener?.('click', onRollCw));
    }

    // Automatically rebuild face textures on themeChanged
    unsubscribers.push(
      store.on('themeChanged', (payload) => {
        const theme = payload && (payload.value || payload.theme);
        if (theme) setTheme(theme);
      })
    );
    unsubscribers.push(
      store.on('upAxisChanged', (payload) => {
        if (payload && payload.preset) {
          syncBasisFromPreset(payload.preset);
        } else {
          syncBasisFromUpAxis();
        }
        update();
      })
    );

    isInitialized = true;
    update();
    return true;
  }

  function dispose() {
    while (unsubscribers.length > 0) {
      const u = unsubscribers.pop();
      if (u) u();
    }
    disposeFaceTextures();
    if (cubeMesh) {
      if (cubeMesh.geometry) cubeMesh.geometry.dispose();
      if (Array.isArray(cubeMesh.material)) cubeMesh.material.forEach((m) => m.dispose());
      cubeMesh = null;
    }
    if (cubeEdges) {
      if (cubeEdges.geometry) cubeEdges.geometry.dispose();
      if (cubeEdges.material && !Array.isArray(cubeEdges.material)) cubeEdges.material.dispose();
      cubeEdges = null;
    }
    for (const hb of hitboxMeshes) {
      if (hb.geometry) hb.geometry.dispose();
      if (hb.material && !Array.isArray(hb.material)) hb.material.dispose();
    }
    hitboxMeshes.length = 0;
    triadTipHitboxes = [];
    hoveredTriadAxis = null;
    triadCanvas = null;
    triadCtx2d = null;
    cubeScene = null;
    cubeCamera = null;
    isInitialized = false;
  }

  return {
    init,
    update,
    setTheme,
    getTheme: () => currentTheme,
    getFaceTextures: () => ({ normal: faceTexturesNormal.slice(), hover: faceTexturesHover.slice() }),
    rotateToOrientation,
    rollCamera,
    snapToAxis,
    getBasisQuaternion: () => basisQuat.clone(),
    getTriadHitboxes: () => triadTipHitboxes.map((t) => ({ ...t })),
    orientations: VIEWCUBE_ORIENTATIONS,
    getHitboxes: () => hitboxMeshes,
    dispose
  };
}
