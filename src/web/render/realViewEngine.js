/**
 * QuickLook CAD Studio v4 - RealView Studio Lighting & Planar Floor Engine (Three.js 0.187.0)
 *
 * - 3 Float32/Float16 procedural HDRI PMREM studio presets: sw_studio_light, industrial_dark, showroom.
 * - Dynamically repositions RealView floor (realViewReflector, realViewFloorDisc, groundShadowPlane)
 *   and expands keyLight.shadow.camera frustum during Exploded View WITHOUT per-frame geometry allocation.
 * - Preserves RealView gradient backdrop when switching Light/Dark theme.
 * - Standardizes realViewSceneChanged detail payload to { presetId }.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';
import { Reflector } from './reflector.js';

export const REALVIEW_SCENE_PRESETS = Object.freeze({
  sw_studio_light: {
    id: 'sw_studio_light',
    label: 'SolidWorks Studio Light',
    isLight: true,
    backdropStops: ['#c8d6e8', '#e6edf5', '#f8fafc', '#f8fafc'],
    floorFadeRgb: '248, 250, 252',
    reflectorColor: 0xf4f7fb,
    reflectivity: 0.42,
    shadowOpacity: 0.26,
    exposure: 1.22,
    keyMult: 1.42,
    rimMult: 2.0,
    ambientMult: 1.30,
    horizonTint: { cool: [0.68, 0.76, 0.86], warm: [0.88, 0.85, 0.80] },
    floorTint: [0.22, 0.24, 0.28],
    domeTint: [0.30, 0.34, 0.40],
    softboxes: [
      { u0: 0.22, v0: 0.84, su: 0.16, sv: 0.11, r: 3.8, g: 3.75, b: 3.65 },
      { u0: 0.70, v0: 0.83, su: 0.15, sv: 0.11, r: 3.5, g: 3.6, b: 3.75 },
      { u0: 0.14, v0: 0.66, su: 0.06, sv: 0.15, r: 2.9, g: 2.8, b: 2.65 },
      { u0: 0.64, v0: 0.68, su: 0.06, sv: 0.15, r: 2.7, g: 2.9, b: 3.25 },
      { u0: 0.88, v0: 0.72, su: 0.05, sv: 0.12, r: 2.4, g: 2.5, b: 2.7 }
    ]
  },
  industrial_dark: {
    id: 'industrial_dark',
    label: 'Industrial Graphite Dark',
    isLight: false,
    backdropStops: ['#0a0d14', '#141a26', '#181f2c', '#181f2c'],
    floorFadeRgb: '24, 31, 44',
    reflectorColor: 0x64748b,
    reflectivity: 0.36,
    shadowOpacity: 0.42,
    exposure: 1.24,
    keyMult: 1.48,
    rimMult: 2.25,
    ambientMult: 1.18,
    horizonTint: { cool: [0.32, 0.48, 0.65], warm: [0.58, 0.46, 0.36] },
    floorTint: [0.04, 0.05, 0.07],
    domeTint: [0.09, 0.105, 0.14],
    softboxes: [
      { u0: 0.21, v0: 0.82, su: 0.14, sv: 0.10, r: 3.4, g: 3.3, b: 3.15 },
      { u0: 0.69, v0: 0.82, su: 0.14, sv: 0.10, r: 3.2, g: 3.3, b: 3.45 },
      { u0: 0.16, v0: 0.66, su: 0.05, sv: 0.14, r: 2.8, g: 2.6, b: 2.35 },
      { u0: 0.63, v0: 0.68, su: 0.05, sv: 0.15, r: 2.3, g: 2.75, b: 3.25 },
      { u0: 0.87, v0: 0.65, su: 0.04, sv: 0.10, r: 2.1, g: 2.3, b: 2.6 }
    ]
  },
  showroom: {
    id: 'showroom',
    label: 'Showroom Dual-Strip',
    isLight: false,
    backdropStops: ['#0e1118', '#1b202b', '#242a36', '#1f2531'],
    floorFadeRgb: '31, 37, 49',
    reflectorColor: 0xdbe4f0,
    reflectivity: 0.48,
    shadowOpacity: 0.36,
    exposure: 1.28,
    keyMult: 1.55,
    rimMult: 2.45,
    ambientMult: 1.22,
    horizonTint: { cool: [0.38, 0.56, 0.78], warm: [0.76, 0.56, 0.38] },
    floorTint: [0.05, 0.06, 0.08],
    domeTint: [0.07, 0.08, 0.11],
    softboxes: [
      { u0: 0.26, v0: 0.86, su: 0.22, sv: 0.055, r: 4.1, g: 3.45, b: 2.65 },
      { u0: 0.74, v0: 0.86, su: 0.22, sv: 0.055, r: 2.55, g: 3.35, b: 4.25 },
      { u0: 0.12, v0: 0.62, su: 0.04, sv: 0.18, r: 3.6, g: 2.85, b: 2.0 },
      { u0: 0.62, v0: 0.62, su: 0.04, sv: 0.18, r: 2.1, g: 3.05, b: 4.0 },
      { u0: 0.90, v0: 0.72, su: 0.05, sv: 0.14, r: 2.8, g: 2.9, b: 3.2 }
    ]
  }
});

/**
 * Resolve a preset by id or theme fallback.
 * @param {string | undefined} presetId
 * @param {boolean} [isLightTheme=false]
 */
export function resolveRealViewPreset(presetId, isLightTheme = false) {
  if (typeof presetId === 'string' && REALVIEW_SCENE_PRESETS[presetId]) {
    return REALVIEW_SCENE_PRESETS[presetId];
  }
  return isLightTheme ? REALVIEW_SCENE_PRESETS.sw_studio_light : REALVIEW_SCENE_PRESETS.industrial_dark;
}

/**
 * Build procedural HDR float & LDR byte equirectangular dome data.
 * @param {number} width
 * @param {number} height
 * @param {string | boolean} [presetOrFlag]
 */
export function buildProceduralHdrEquirectData(width, height, presetOrFlag) {
  const floatData = new Float32Array(width * height * 4);
  const byteData = new Uint8Array(width * height * 4);

  const preset = (typeof presetOrFlag === 'string' && REALVIEW_SCENE_PRESETS[presetOrFlag])
    ? REALVIEW_SCENE_PRESETS[presetOrFlag]
    : (presetOrFlag === true ? REALVIEW_SCENE_PRESETS.industrial_dark : null);

  const softboxes = preset
    ? preset.softboxes
    : [
        { u0: 0.25, v0: 0.80, su: 0.18, sv: 0.13, r: 2.2, g: 2.18, b: 2.12 },
        { u0: 0.72, v0: 0.76, su: 0.16, sv: 0.12, r: 1.75, g: 1.85, b: 2.05 },
        { u0: 0.12, v0: 0.58, su: 0.08, sv: 0.14, r: 1.45, g: 1.40, b: 1.32 }
      ];

  const floorTint = preset ? preset.floorTint : [0.04, 0.05, 0.07];
  const domeTint = preset ? preset.domeTint : [0.09, 0.105, 0.14];
  const horizonCool = preset ? preset.horizonTint.cool : [0.32, 0.48, 0.65];
  const horizonWarm = preset ? preset.horizonTint.warm : [0.58, 0.46, 0.36];

  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const phi = u * Math.PI * 2;

      let r = domeTint[0];
      let g = domeTint[1];
      let b = domeTint[2];

      if (v < 0.44) {
        const t = Math.pow(v / 0.44, 2.0);
        r = floorTint[0] + t * domeTint[0];
        g = floorTint[1] + t * domeTint[1];
        b = floorTint[2] + t * domeTint[2];
      } else if (v <= 0.58) {
        const band = Math.max(0, 1.0 - Math.abs((v - 0.50) / 0.08));
        const smoothBand = 0.5 - 0.5 * Math.cos(band * Math.PI);
        const warmFactor = 0.5 + 0.5 * Math.cos(phi - 0.6);
        const hr = horizonCool[0] + (horizonWarm[0] - horizonCool[0]) * warmFactor;
        const hg = horizonCool[1] + (horizonWarm[1] - horizonCool[1]) * warmFactor;
        const hb = horizonCool[2] + (horizonWarm[2] - horizonCool[2]) * warmFactor;
        r = domeTint[0] + hr * smoothBand * 0.75;
        g = domeTint[1] + hg * smoothBand * 0.75;
        b = domeTint[2] + hb * smoothBand * 0.75;
      } else {
        const domeT = (v - 0.58) / 0.42;
        r = domeTint[0] + domeT * 0.08;
        g = domeTint[1] + domeT * 0.09;
        b = domeTint[2] + domeT * 0.12;
      }

      for (let s = 0; s < softboxes.length; s++) {
        const sb = softboxes[s];
        let du = Math.abs(u - sb.u0);
        if (du > 0.5) du = 1.0 - du;
        const dv = Math.abs(v - sb.v0);
        const normDist = Math.hypot(du / sb.su, dv / sb.sv);
        if (normDist < 1.0) {
          const falloff = 0.5 + 0.5 * Math.cos(normDist * Math.PI);
          const w = falloff * falloff;
          r += sb.r * w;
          g += sb.g * w;
          b += sb.b * w;
        }
      }

      const idx = (y * width + x) * 4;
      floatData[idx] = r;
      floatData[idx + 1] = g;
      floatData[idx + 2] = b;
      floatData[idx + 3] = 1.0;

      const mapByte = (c) => Math.max(0, Math.min(255, Math.round(Math.pow(c / (1.0 + c * 0.35), 1.0 / 2.2) * 255)));
      byteData[idx] = mapByte(r);
      byteData[idx + 1] = mapByte(g);
      byteData[idx + 2] = mapByte(b);
      byteData[idx + 3] = 255;
    }
  }

  return { floatData, byteData };
}

/**
 * Generate a PMREM environment texture from the procedural studio dome.
 * @param {THREE.WebGLRenderer | null} renderer
 * @param {string | boolean} presetOrFlag
 */
export function generatePmremFromProceduralDome(renderer, presetOrFlag) {
  if (!renderer || typeof renderer.compile !== 'function' || typeof THREE.PMREMGenerator !== 'function') {
    return null;
  }
  const width = 256;
  const height = 128;
  const { floatData, byteData } = buildProceduralHdrEquirectData(width, height, presetOrFlag);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const canUseFloat = Boolean(
    renderer.capabilities &&
    (renderer.capabilities.isWebGL2 || (renderer.extensions && renderer.extensions.get('OES_texture_float')))
  );

  if (canUseFloat) {
    try {
      const hdrTex = new THREE.DataTexture(floatData, width, height, THREE.RGBAFormat, THREE.FloatType);
      hdrTex.mapping = THREE.EquirectangularReflectionMapping;
      hdrTex.magFilter = THREE.LinearFilter;
      hdrTex.minFilter = THREE.LinearFilter;
      hdrTex.colorSpace = THREE.LinearSRGBColorSpace;
      hdrTex.needsUpdate = true;
      const target = pmrem.fromEquirectangular(hdrTex);
      hdrTex.dispose();
      pmrem.dispose();
      if (target && target.texture) {
        target.texture.userData = {
          isHdrFloatDome: true,
          presetId: typeof presetOrFlag === 'string' ? presetOrFlag : (presetOrFlag ? 'industrial_dark' : 'studio')
        };
        return target.texture;
      }
    } catch (_) {
      // fallback to LDR below
    }
  }

  const ldrTex = new THREE.DataTexture(byteData, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  ldrTex.mapping = THREE.EquirectangularReflectionMapping;
  ldrTex.magFilter = THREE.LinearFilter;
  ldrTex.minFilter = THREE.LinearFilter;
  ldrTex.colorSpace = THREE.SRGBColorSpace;
  ldrTex.needsUpdate = true;
  const target = pmrem.fromEquirectangular(ldrTex);
  ldrTex.dispose();
  pmrem.dispose();
  return target ? target.texture : null;
}

/**
 * Create a 2D studio gradient backdrop texture.
 * @param {string} presetId
 */
export function createRealViewBackdropTexture(presetId) {
  const preset = resolveRealViewPreset(presetId);
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    // Headless fallback DataTexture so scene.background stays a texture (gradient preserved) in Node tests
    const data = new Uint8Array(4 * 4 * 4);
    const tex = new THREE.DataTexture(data, 4, 4, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.userData = { isRealViewBackdrop: true, presetId: preset.id, stops: preset.backdropStops };
    tex.needsUpdate = true;
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  const stops = preset.backdropStops;
  grad.addColorStop(0.0, stops[0]);
  grad.addColorStop(0.50, stops[1]);
  grad.addColorStop(0.80, stops[2]);
  grad.addColorStop(1.0, stops[3]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 4, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { isRealViewBackdrop: true, presetId: preset.id, stops: preset.backdropStops };
  return tex;
}

/**
 * Create a radial studio floor fade overlay texture.
 * @param {string} presetId
 */
export function createFloorFadeTexture(presetId) {
  const preset = resolveRealViewPreset(presetId);
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    const data = new Uint8Array(4 * 4 * 4);
    const tex = new THREE.DataTexture(data, 4, 4, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(256, 256, 10, 256, 256, 256);
  const rgb = preset.floorFadeRgb;
  grad.addColorStop(0.0, `rgba(${rgb}, 0.0)`);
  grad.addColorStop(0.28, `rgba(${rgb}, 0.0)`);
  grad.addColorStop(0.50, `rgba(${rgb}, 0.12)`);
  grad.addColorStop(0.70, `rgba(${rgb}, 0.45)`);
  grad.addColorStop(0.88, `rgba(${rgb}, 0.85)`);
  grad.addColorStop(1.0, `rgba(${rgb}, 1.0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Expand keyLight directional shadow frustum to fit a bounding box (e.g. during Exploded View).
 * @param {THREE.DirectionalLight | null} keyLight
 * @param {THREE.Box3} box
 */
export function updateKeyLightShadowFrustum(keyLight, box) {
  if (!keyLight || !keyLight.shadow || !box || box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 1.0);

  const lightDir = new THREE.Vector3(1.2, 2.0, 1.5).normalize();
  const d = Math.max(maxDim * 1.5, 0.1);
  const shadowDistance = Math.max(maxDim * 2.5, 10.0);

  keyLight.position.copy(center).addScaledVector(lightDir, shadowDistance);
  keyLight.target.position.copy(center);
  keyLight.shadow.normalBias = Math.max(maxDim * 0.0008, 0.01);
  keyLight.shadow.bias = -0.00025;
  keyLight.shadow.camera.left = -d;
  keyLight.shadow.camera.right = d;
  keyLight.shadow.camera.top = d;
  keyLight.shadow.camera.bottom = -d;
  keyLight.shadow.camera.near = 0.1;
  keyLight.shadow.camera.far = shadowDistance * 2 + d;
  keyLight.shadow.camera.updateProjectionMatrix();
}

/**
 * Create a RealView Studio engine bound to the render context.
 * @param {{
 *   store?: typeof cadStore,
 *   getScene: () => (THREE.Scene | null),
 *   getRenderer: () => (THREE.WebGLRenderer | null),
 *   getModelGroup: () => (THREE.Object3D | null),
 *   getLights: () => { ambientLight: any, keyLight: THREE.DirectionalLight | null, fillLight: any, rimLight: any },
 *   getGridHelper?: () => (THREE.Object3D | null),
 *   getContactShadowMesh?: () => (THREE.Mesh | null),
 *   getStudioEnvTexture?: () => (THREE.Texture | null),
 *   getDisplayMode?: () => string,
 *   onSsaoEvaluate?: () => void,
 *   requestRender?: (frames?: number) => void
 * }} ctx
 */
export function createRealViewEngine(ctx) {
  const store = ctx.store || cadStore;
  const requestRender = ctx.requestRender || (() => {});

  let isRealViewActive = false;
  let activeRealViewScene = 'industrial_dark';
  let userSelectedScene = false;

  /** @type {(Reflector & Record<string, any>) | null} */
  let realViewReflector = null;
  /** @type {THREE.Mesh | null} */
  let realViewFloorDisc = null;
  /** @type {THREE.Mesh | null} */
  let groundShadowPlane = null;
  let floorBaseRadius = 100;

  /** @type {THREE.Texture | null} */
  let realViewBackdropTex = null;
  /** @type {THREE.Color | THREE.Texture | null} */
  let realViewSavedBackground = null;
  /** @type {THREE.Texture | null} */
  let realViewEnvTexture = null;
  /** @type {Record<string, THREE.Texture>} */
  const envCache = Object.create(null);
  /** @type {{ ambient: number, key: number, rim: number } | null} */
  let savedLights = null;

  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function getEnvTextureForPreset(presetId) {
    const id = REALVIEW_SCENE_PRESETS[presetId] ? presetId : 'industrial_dark';
    if (envCache[id]) return envCache[id];
    const renderer = ctx.getRenderer();
    const tex = generatePmremFromProceduralDome(renderer, id);
    if (tex) envCache[id] = tex;
    return tex;
  }

  function disposeFloor() {
    const scene = ctx.getScene();
    if (groundShadowPlane) {
      if (scene) scene.remove(groundShadowPlane);
      if (groundShadowPlane.geometry) groundShadowPlane.geometry.dispose();
      if (groundShadowPlane.material && !Array.isArray(groundShadowPlane.material)) {
        groundShadowPlane.material.dispose();
      }
      groundShadowPlane = null;
    }
    if (realViewFloorDisc) {
      if (scene) scene.remove(realViewFloorDisc);
      if (realViewFloorDisc.geometry) realViewFloorDisc.geometry.dispose();
      if (realViewFloorDisc.material && !Array.isArray(realViewFloorDisc.material)) {
        const mat = /** @type {THREE.MeshBasicMaterial} */ (realViewFloorDisc.material);
        if (mat.map) mat.map.dispose();
        mat.dispose();
      }
      realViewFloorDisc = null;
    }
    if (realViewReflector) {
      if (scene) scene.remove(realViewReflector);
      if (realViewReflector.geometry) realViewReflector.geometry.dispose();
      realViewReflector.dispose();
      realViewReflector = null;
    }
  }

  /**
   * Build floor meshes once for a model bounding box.
   * @param {boolean} active
   */
  function updateRealViewFloor(active) {
    const scene = ctx.getScene();
    const renderer = ctx.getRenderer();
    const modelGroup = ctx.getModelGroup();
    if (!scene) return;

    const contactShadow = ctx.getContactShadowMesh ? ctx.getContactShadowMesh() : null;
    if (!active) {
      disposeFloor();
      if (contactShadow) contactShadow.visible = true;
      requestRender(2);
      return;
    }
    if (!modelGroup || modelGroup.children.length === 0) return;

    const box = new THREE.Box3().setFromObject(modelGroup);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');

    disposeFloor();
    if (contactShadow) contactShadow.visible = false;

    floorBaseRadius = Math.max(maxDim * 5.5, 60);

    // 1. Real-Time Planar Floor Reflection (zero per-frame clippingPlanes mutation)
    const refGeom = new THREE.CircleGeometry(floorBaseRadius, 64);
    realViewReflector = new Reflector(refGeom, {
      clipBias: 0.002,
      textureWidth: 1024,
      textureHeight: 1024,
      color: preset.reflectorColor,
      fadeStart: maxDim * 0.25,
      fadeEnd: floorBaseRadius * 0.82,
      reflectivity: preset.reflectivity,
      verticalFadeHeight: maxDim * 2.5
    });
    realViewReflector.rotation.x = -Math.PI / 2;
    realViewReflector.position.set(center.x, box.min.y - 0.015, center.z);
    realViewReflector.name = 'realview_floor_reflector';
    scene.add(realViewReflector);

    // 2. Soft Radial Studio Fade Overlay above Reflector
    const discGeom = new THREE.CircleGeometry(floorBaseRadius, 64);
    discGeom.rotateX(-Math.PI / 2);
    const fadeTex = createFloorFadeTexture(preset.id);
    const discMat = new THREE.MeshBasicMaterial({
      map: fadeTex,
      transparent: true,
      depthWrite: false
    });
    realViewFloorDisc = new THREE.Mesh(discGeom, discMat);
    realViewFloorDisc.position.set(center.x, box.min.y - 0.010, center.z);
    realViewFloorDisc.name = 'realview_floor_disc';
    scene.add(realViewFloorDisc);

    // 3. Unified Ground Contact Shadow receiving directional keyLight
    const planeGeom = new THREE.PlaneGeometry(floorBaseRadius * 1.8, floorBaseRadius * 1.8);
    planeGeom.rotateX(-Math.PI / 2);
    const planeMat = new THREE.ShadowMaterial({
      opacity: preset.shadowOpacity,
      transparent: true,
      depthWrite: false
    });
    groundShadowPlane = new THREE.Mesh(planeGeom, planeMat);
    groundShadowPlane.position.set(center.x, box.min.y - 0.005, center.z);
    groundShadowPlane.receiveShadow = true;
    groundShadowPlane.name = 'realview_ground_shadow_plane';
    scene.add(groundShadowPlane);

    const lights = ctx.getLights();
    updateKeyLightShadowFrustum(lights.keyLight, box);

    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
  }

  /**
   * Dynamically reposition existing RealView floor meshes & expand keyLight shadow frustum
   * (e.g. during Exploded View) with ZERO per-frame geometry allocation!
   * @param {THREE.Box3} [boxOverride]
   */
  function syncFloorToModelBounds(boxOverride) {
    const modelGroup = ctx.getModelGroup();
    const box = boxOverride || (modelGroup ? new THREE.Box3().setFromObject(modelGroup) : null);
    if (!box || box.isEmpty()) return false;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const targetRadius = Math.max(maxDim * 5.5, 60);
    const scaleRatio = floorBaseRadius > 0 ? Math.max(1.0, targetRadius / floorBaseRadius) : 1.0;

    if (realViewReflector) {
      realViewReflector.position.set(center.x, box.min.y - 0.015, center.z);
      realViewReflector.scale.set(scaleRatio, scaleRatio, 1);
      realViewReflector.setFadeOptions({
        fadeStart: maxDim * 0.25,
        fadeEnd: targetRadius * 0.82,
        verticalFadeHeight: maxDim * 2.5
      });
    }
    if (realViewFloorDisc) {
      realViewFloorDisc.position.set(center.x, box.min.y - 0.010, center.z);
      realViewFloorDisc.scale.set(scaleRatio, 1, scaleRatio);
    }
    if (groundShadowPlane) {
      groundShadowPlane.position.set(center.x, box.min.y - 0.005, center.z);
      groundShadowPlane.scale.set(scaleRatio, 1, scaleRatio);
    }

    const lights = ctx.getLights();
    updateKeyLightShadowFrustum(lights.keyLight, box);

    const renderer = ctx.getRenderer();
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
    return true;
  }

  /**
   * Apply visuals for a RealView preset and emit standardized { presetId } event.
   * @param {string} presetId
   */
  function applyPresetVisuals(presetId) {
    const isLight = store.get('theme') === 'light';
    const preset = resolveRealViewPreset(presetId, isLight);
    activeRealViewScene = preset.id;

    const scene = ctx.getScene();
    const renderer = ctx.getRenderer();
    const displayMode = ctx.getDisplayMode ? ctx.getDisplayMode() : (store.get('displayMode') || 'shaded_edges');

    const envTex = getEnvTextureForPreset(preset.id);
    if (envTex) realViewEnvTexture = envTex;

    if (scene && isRealViewActive) {
      const studioEnv = ctx.getStudioEnvTexture ? ctx.getStudioEnvTexture() : null;
      scene.environment = realViewEnvTexture || studioEnv || null;
      if (!realViewSavedBackground) realViewSavedBackground = scene.background;
      if (realViewBackdropTex) realViewBackdropTex.dispose();
      realViewBackdropTex = createRealViewBackdropTexture(preset.id);
      if (realViewBackdropTex && displayMode !== 'hlr') {
        scene.background = realViewBackdropTex;
      }
    }

    if (renderer && isRealViewActive) {
      renderer.toneMappingExposure = preset.exposure;
    }

    const lights = ctx.getLights();
    if (isRealViewActive && savedLights) {
      if (lights.ambientLight) lights.ambientLight.intensity = savedLights.ambient * preset.ambientMult;
      if (lights.keyLight) lights.keyLight.intensity = savedLights.key * preset.keyMult;
      if (lights.rimLight) lights.rimLight.intensity = savedLights.rim * preset.rimMult;
    }

    if (isRealViewActive) {
      updateRealViewFloor(true);
    }

    store.set('realViewScene', activeRealViewScene, { silent: true });
    // Standardized realViewSceneChanged detail payload: { presetId }
    store.emit('realViewSceneChanged', { presetId: activeRealViewScene });
    requestRender(3);
    return preset;
  }

  /**
   * @param {string} presetId
   * @param {{ enableRealView?: boolean }} [options]
   */
  function setRealViewScene(presetId, options = {}) {
    const normalized = String(presetId || '').trim().toLowerCase();
    if (!REALVIEW_SCENE_PRESETS[normalized]) return null;

    activeRealViewScene = normalized;
    userSelectedScene = true;

    if (options.enableRealView && !isRealViewActive) {
      toggleRealViewMode(true);
    } else {
      applyPresetVisuals(activeRealViewScene);
    }

    return {
      presetId: activeRealViewScene,
      preset: REALVIEW_SCENE_PRESETS[activeRealViewScene],
      active: Boolean(isRealViewActive)
    };
  }

  /** @param {boolean} [forceState] */
  function toggleRealViewMode(forceState) {
    isRealViewActive = typeof forceState === 'boolean' ? forceState : !isRealViewActive;
    const isLight = store.get('theme') === 'light';

    if (isRealViewActive && !userSelectedScene) {
      activeRealViewScene = isLight ? 'sw_studio_light' : 'industrial_dark';
    }

    const preset = resolveRealViewPreset(activeRealViewScene, isLight);
    const scene = ctx.getScene();
    const renderer = ctx.getRenderer();
    const modelGroup = ctx.getModelGroup();
    const gridHelper = ctx.getGridHelper ? ctx.getGridHelper() : null;
    const displayMode = ctx.getDisplayMode ? ctx.getDisplayMode() : (store.get('displayMode') || 'shaded_edges');

    if (isRealViewActive && renderer) {
      const envTex = getEnvTextureForPreset(preset.id);
      if (envTex) realViewEnvTexture = envTex;
    }

    if (scene) {
      const studioEnv = ctx.getStudioEnvTexture ? ctx.getStudioEnvTexture() : null;
      scene.environment = isRealViewActive
        ? (realViewEnvTexture || studioEnv || null)
        : (studioEnv || null);

      if (isRealViewActive) {
        if (!realViewSavedBackground) realViewSavedBackground = scene.background;
        if (realViewBackdropTex) realViewBackdropTex.dispose();
        realViewBackdropTex = createRealViewBackdropTexture(preset.id);
        if (realViewBackdropTex && displayMode !== 'hlr') {
          scene.background = realViewBackdropTex;
        }
      } else {
        if (realViewSavedBackground) {
          scene.background = realViewSavedBackground;
          realViewSavedBackground = null;
        }
        if (realViewBackdropTex) {
          realViewBackdropTex.dispose();
          realViewBackdropTex = null;
        }
      }
    }

    if (gridHelper) {
      gridHelper.visible = !isRealViewActive && displayMode !== 'hlr';
    }

    if (renderer) {
      renderer.toneMappingExposure = isRealViewActive ? preset.exposure : (isLight ? 0.98 : 1.08);
    }

    const lights = ctx.getLights();
    if (isRealViewActive) {
      if (!savedLights) {
        savedLights = {
          ambient: lights.ambientLight ? lights.ambientLight.intensity : (isLight ? 0.38 : 0.35),
          key: lights.keyLight ? lights.keyLight.intensity : (isLight ? 0.92 : 1.05),
          rim: lights.rimLight ? lights.rimLight.intensity : (isLight ? 0.32 : 0.38)
        };
      }
      if (lights.ambientLight) lights.ambientLight.intensity = savedLights.ambient * preset.ambientMult;
      if (lights.keyLight) lights.keyLight.intensity = savedLights.key * preset.keyMult;
      if (lights.rimLight) lights.rimLight.intensity = savedLights.rim * preset.rimMult;
    } else if (savedLights) {
      if (lights.ambientLight) lights.ambientLight.intensity = savedLights.ambient;
      if (lights.keyLight) lights.keyLight.intensity = savedLights.key;
      if (lights.rimLight) lights.rimLight.intensity = savedLights.rim;
      savedLights = null;
    }

    updateRealViewFloor(isRealViewActive);

    if (modelGroup) {
      modelGroup.traverse((child) => {
        const mesh = /** @type {THREE.Mesh} */ (child);
        if (!mesh.isMesh || !mesh.material || mesh.userData?.isGhosted) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const isCustom = Boolean(mesh.userData?.hasCustomMaterial);
        for (const mat of mats) {
          const std = /** @type {any} */ (mat);
          if (!std || std.isShaderMaterial) continue;
          if (isRealViewActive) {
            std.envMapIntensity = isCustom ? 2.2 : 2.5;
            if (!isCustom) {
              std.metalness = 0.65;
              std.roughness = 0.18;
            }
          } else {
            std.envMapIntensity = 1.0;
            if (!isCustom) {
              std.metalness = 0.35;
              std.roughness = 0.34;
            }
          }
          std.needsUpdate = true;
        }
      });
    }

    if (ctx.onSsaoEvaluate) ctx.onSsaoEvaluate();
    store.emit('realViewSceneChanged', { presetId: activeRealViewScene });
    requestRender(3);
    return Boolean(isRealViewActive);
  }

  /**
   * Update lighting & backdrop on theme change while PRESERVING RealView gradient when active.
   * @param {boolean} isLight
   */
  function updateThemeLighting(isLight) {
    const renderer = ctx.getRenderer();
    const scene = ctx.getScene();
    const lights = ctx.getLights();
    const contactShadow = ctx.getContactShadowMesh ? ctx.getContactShadowMesh() : null;
    const displayMode = ctx.getDisplayMode ? ctx.getDisplayMode() : (store.get('displayMode') || 'shaded_edges');

    const baseAmbient = isLight ? 0.38 : 0.35;
    const baseKey = isLight ? 0.92 : 1.05;
    const baseRim = isLight ? 0.32 : 0.38;

    if (isRealViewActive) {
      if (!userSelectedScene && activeRealViewScene !== 'showroom') {
        activeRealViewScene = isLight ? 'sw_studio_light' : 'industrial_dark';
      }
      savedLights = { ambient: baseAmbient, key: baseKey, rim: baseRim };
      // Refresh RealView gradient & lighting (never overwrite with flat solid color!)
      applyPresetVisuals(activeRealViewScene);
    } else {
      if (renderer) renderer.toneMappingExposure = isLight ? 0.98 : 1.08;
      if (lights.ambientLight) lights.ambientLight.intensity = baseAmbient;
      if (lights.keyLight) lights.keyLight.intensity = baseKey;
      if (lights.rimLight) lights.rimLight.intensity = baseRim;
      if (contactShadow && contactShadow.material && !Array.isArray(contactShadow.material)) {
        contactShadow.material.opacity = isLight ? 0.22 : 0.30;
      }
      if (scene) {
        scene.background = new THREE.Color(isLight ? 0xf1f5f9 : 0x191c22);
      }
    }

    if (displayMode === 'hlr' && scene) {
      scene.background = new THREE.Color(isLight ? 0xf8fafc : 0x0b0f17);
    }
    requestRender(3);
  }

  // Subscribe to explodeChanged so floor & shadow frustum track exploded bounds with ZERO geometry allocation
  unsubscribers.push(
    store.on('explodeChanged', () => {
      syncFloorToModelBounds();
    })
  );

  // Subscribe to themeChanged so RealView gradient is always preserved
  unsubscribers.push(
    store.on('themeChanged', (payload) => {
      const theme = payload && (payload.value || payload.theme);
      updateThemeLighting(theme === 'light');
    })
  );

  function dispose() {
    while (unsubscribers.length > 0) {
      const unsub = unsubscribers.pop();
      if (unsub) unsub();
    }
    disposeFloor();
    if (realViewBackdropTex) {
      realViewBackdropTex.dispose();
      realViewBackdropTex = null;
    }
    for (const k of Object.keys(envCache)) {
      if (envCache[k]) envCache[k].dispose();
      delete envCache[k];
    }
    realViewEnvTexture = null;
  }

  return {
    REALVIEW_SCENE_PRESETS,
    isActive: () => Boolean(isRealViewActive),
    getActiveScene: () => activeRealViewScene,
    toggleRealViewMode,
    setRealViewScene,
    updateRealViewFloor,
    syncFloorToModelBounds,
    updateThemeLighting,
    disposeRealViewFloor: disposeFloor,
    getFloorObjects: () => ({
      realViewReflector,
      realViewFloorDisc,
      groundShadowPlane,
      realViewBackdropTex
    }),
    dispose
  };
}
