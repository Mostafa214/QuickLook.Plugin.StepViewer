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

  /** @type {THREE.Mesh[]} */
  const hitboxMeshes = [];
  /** @type {THREE.Mesh | null} */
  let hoveredHitbox = null;
  /** @type {THREE.Texture[]} */
  let faceTexturesNormal = [];
  /** @type {THREE.Texture[]} */
  let faceTexturesHover = [];

  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  const tmpVec = new THREE.Vector3();
  const tmpNormal = new THREE.Vector3();

  /** @type {Array<() => void>} */
  const unsubscribers = [];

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

  /** @param {string} orientationKey */
  function rotateToOrientation(orientationKey) {
    const camera = deps.getCamera ? deps.getCamera() : null;
    const controls = deps.getControls ? deps.getControls() : null;
    if (!camera || !controls) return;

    const key = String(orientationKey || 'ISO').toUpperCase();
    const orient = VIEWCUBE_ORIENTATIONS[key] || VIEWCUBE_ORIENTATIONS.ISO;

    const center = controls.target.clone();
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

    const dir = new THREE.Vector3(orient.dir[0], orient.dir[1], orient.dir[2]).normalize();
    const targetPos = center.clone().addScaledVector(dir, dist);
    const targetUp = new THREE.Vector3(orient.up[0], orient.up[1], orient.up[2]).normalize();

    if (deps.tweenCamera) {
      deps.tweenCamera(targetPos, center, targetUp, 450);
    } else {
      camera.position.copy(targetPos);
      camera.up.copy(targetUp);
      controls.target.copy(center);
      controls.update();
    }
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

  function update() {
    if (!isInitialized || !cubeCamera || !cubeMesh) return;
    const mainCam = deps.getCamera ? deps.getCamera() : null;
    if (mainCam) {
      cubeCamera.position.set(0, 0, 3.5).applyQuaternion(mainCam.quaternion);
      cubeCamera.quaternion.copy(mainCam.quaternion);
      cubeCamera.updateMatrixWorld(true);
      cubeCamera.updateProjectionMatrix();
    }
    renderViewCube2D();
  }

  /**
   * Initialize the ViewCube scene graph and optional DOM canvas bindings.
   * @param {{ canvas?: HTMLCanvasElement | null, theme?: 'dark' | 'light' }} [options]
   */
  function init(options = {}) {
    if (options.theme) {
      currentTheme = options.theme === 'light' ? 'light' : 'dark';
    } else {
      currentTheme = store.get('theme') === 'light' ? 'light' : 'dark';
    }

    cubeCanvas = options.canvas !== undefined
      ? options.canvas
      : (typeof document !== 'undefined' ? /** @type {HTMLCanvasElement | null} */ (document.getElementById('viewcube-canvas')) : null);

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

    // Automatically rebuild face textures on themeChanged
    unsubscribers.push(
      store.on('themeChanged', (payload) => {
        const theme = payload && (payload.value || payload.theme);
        if (theme) setTheme(theme);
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
    orientations: VIEWCUBE_ORIENTATIONS,
    getHitboxes: () => hitboxMeshes,
    dispose
  };
}
