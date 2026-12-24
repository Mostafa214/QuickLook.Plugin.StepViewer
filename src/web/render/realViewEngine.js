/**
 * QuickLook CAD Studio v4.5 - RealView v3 Studio Lighting, Physical PBR & Planar Floor Engine (Three.js 0.187.0)
 *
 * - 5 Float32 procedural 512x256 HDRI PMREM studio presets:
 *   sw_studio_light, industrial_dark, showroom, warm_workshop, white_cyclorama.
 * - Live HDRI + key/rim rotation, floor reflectivity/blur, shadow softness, and exposure override.
 * - Lossless MeshPhysicalMaterial PBR upgrade/restore when toggling RealView.
 * - Coordinate-preserving Up-Axis floor alignment via computeFloorFrameForBox.
 * - Dedicated transparent-background Alpha Shadow-Catcher pass for Capture Studio.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';
import { Reflector } from './reflector.js';
import { computeFloorFrameForBox } from './upAxisFrame.js';

export const REALVIEW_SCENE_PRESETS = Object.freeze({
  sw_studio_light: {
    id: 'sw_studio_light',
    label: 'SolidWorks Studio Light',
    isLight: true,
    backdropStops: ['#c8d6e8', '#e6edf5', '#f8fafc', '#f8fafc'],
    floorFadeRgb: '248, 250, 252',
    reflectorColor: 0xf4f7fb,
    reflectivity: 0.32,
    floorBlur: 0.52,
    fresnelF0: 0.10,
    depthFalloff: 2.25,
    floorGrainStrength: 0.03,
    shadowOpacity: 0.24,
    contactAoOpacity: 0.36,
    exposure: 1.14,
    keyMult: 1.16,
    rimMult: 1.45,
    ambientMult: 0.88,
    horizonTint: { cool: [0.36, 0.44, 0.56], warm: [0.56, 0.52, 0.46] },
    floorTint: [0.08, 0.10, 0.13],
    floorBounce: [0.16, 0.19, 0.24],
    domeTint: [0.12, 0.14, 0.18],
    softboxes: [
      { u0: 0.22, v0: 0.84, su: 0.14, sv: 0.10, r: 5.4, g: 5.35, b: 5.2 },
      { u0: 0.70, v0: 0.82, su: 0.13, sv: 0.10, r: 4.8, g: 5.0, b: 5.3 },
      { u0: 0.14, v0: 0.54, su: 0.045, sv: 0.16, r: 4.6, g: 4.45, b: 4.2 },
      { u0: 0.58, v0: 0.56, su: 0.045, sv: 0.16, r: 4.2, g: 4.5, b: 5.0 },
      { u0: 0.88, v0: 0.62, su: 0.04, sv: 0.14, r: 3.6, g: 3.8, b: 4.1 }
    ],
    rimStrips: [
      { u0: 0.36, v0: 0.52, su: 0.22, sv: 0.022, r: 3.4, g: 3.55, b: 3.8 }
    ]
  },
  industrial_dark: {
    id: 'industrial_dark',
    label: 'Industrial Graphite Dark',
    isLight: false,
    backdropStops: ['#0a0d14', '#141a26', '#181f2c', '#181f2c'],
    floorFadeRgb: '24, 31, 44',
    reflectorColor: 0x64748b,
    reflectivity: 0.34,
    floorBlur: 0.48,
    fresnelF0: 0.12,
    depthFalloff: 2.15,
    floorGrainStrength: 0.035,
    shadowOpacity: 0.38,
    contactAoOpacity: 0.48,
    exposure: 1.16,
    keyMult: 1.20,
    rimMult: 1.55,
    ambientMult: 0.78,
    horizonTint: { cool: [0.20, 0.32, 0.48], warm: [0.42, 0.32, 0.24] },
    floorTint: [0.025, 0.032, 0.048],
    floorBounce: [0.07, 0.09, 0.13],
    domeTint: [0.055, 0.068, 0.095],
    softboxes: [
      { u0: 0.21, v0: 0.82, su: 0.12, sv: 0.09, r: 5.2, g: 5.05, b: 4.85 },
      { u0: 0.69, v0: 0.82, su: 0.12, sv: 0.09, r: 4.6, g: 4.85, b: 5.25 },
      { u0: 0.16, v0: 0.54, su: 0.04, sv: 0.16, r: 4.5, g: 4.15, b: 3.7 },
      { u0: 0.61, v0: 0.56, su: 0.04, sv: 0.16, r: 3.6, g: 4.3, b: 5.1 },
      { u0: 0.87, v0: 0.60, su: 0.035, sv: 0.12, r: 3.2, g: 3.5, b: 4.0 }
    ],
    rimStrips: [
      { u0: 0.38, v0: 0.52, su: 0.22, sv: 0.02, r: 2.6, g: 3.1, b: 3.8 },
      { u0: 0.84, v0: 0.50, su: 0.14, sv: 0.022, r: 3.2, g: 2.45, b: 1.85 }
    ]
  },
  showroom: {
    id: 'showroom',
    label: 'Showroom Dual-Strip',
    isLight: false,
    backdropStops: ['#0e1118', '#1b202b', '#242a36', '#1f2531'],
    floorFadeRgb: '31, 37, 49',
    reflectorColor: 0xdbe4f0,
    reflectivity: 0.56,
    floorBlur: 0.14,
    fresnelF0: 0.24,
    depthFalloff: 1.55,
    floorGrainStrength: 0.01,
    shadowOpacity: 0.34,
    contactAoOpacity: 0.42,
    exposure: 1.18,
    keyMult: 1.24,
    rimMult: 1.65,
    ambientMult: 0.80,
    horizonTint: { cool: [0.38, 0.56, 0.78], warm: [0.76, 0.56, 0.38] },
    floorTint: [0.05, 0.06, 0.08],
    floorBounce: [0.14, 0.17, 0.22],
    domeTint: [0.07, 0.08, 0.11],
    softboxes: [
      { u0: 0.26, v0: 0.86, su: 0.22, sv: 0.055, r: 4.1, g: 3.45, b: 2.65 },
      { u0: 0.74, v0: 0.86, su: 0.22, sv: 0.055, r: 2.55, g: 3.35, b: 4.25 },
      { u0: 0.12, v0: 0.62, su: 0.04, sv: 0.18, r: 3.6, g: 2.85, b: 2.0 },
      { u0: 0.62, v0: 0.62, su: 0.04, sv: 0.18, r: 2.1, g: 3.05, b: 4.0 },
      { u0: 0.90, v0: 0.72, su: 0.05, sv: 0.14, r: 2.8, g: 2.9, b: 3.2 }
    ],
    rimStrips: [
      { u0: 0.50, v0: 0.91, su: 0.36, sv: 0.025, r: 3.2, g: 3.4, b: 3.7 },
      { u0: 0.32, v0: 0.52, su: 0.20, sv: 0.02, r: 1.8, g: 1.5, b: 1.2 }
    ]
  },
  warm_workshop: {
    id: 'warm_workshop',
    label: 'CNC Warm Workshop',
    isLight: false,
    backdropStops: ['#12100e', '#1e1a16', '#26211c', '#1a1714'],
    floorFadeRgb: '26, 23, 20',
    reflectorColor: 0xd6c7b2,
    reflectivity: 0.30,
    floorBlur: 0.58,
    fresnelF0: 0.09,
    depthFalloff: 2.40,
    floorGrainStrength: 0.045,
    shadowOpacity: 0.36,
    contactAoOpacity: 0.46,
    exposure: 1.16,
    keyMult: 1.22,
    rimMult: 1.50,
    ambientMult: 0.78,
    horizonTint: { cool: [0.34, 0.44, 0.58], warm: [0.92, 0.64, 0.38] },
    floorTint: [0.055, 0.048, 0.042],
    floorBounce: [0.16, 0.12, 0.09],
    domeTint: [0.10, 0.09, 0.085],
    softboxes: [
      { u0: 0.24, v0: 0.80, su: 0.15, sv: 0.10, r: 4.2, g: 3.25, b: 2.25 },
      { u0: 0.72, v0: 0.82, su: 0.13, sv: 0.09, r: 2.15, g: 2.65, b: 3.35 },
      { u0: 0.14, v0: 0.64, su: 0.06, sv: 0.15, r: 3.4, g: 2.55, b: 1.7 },
      { u0: 0.62, v0: 0.66, su: 0.05, sv: 0.16, r: 1.85, g: 2.35, b: 3.05 },
      { u0: 0.88, v0: 0.70, su: 0.045, sv: 0.11, r: 2.2, g: 2.4, b: 2.8 }
    ],
    rimStrips: [
      { u0: 0.44, v0: 0.55, su: 0.24, sv: 0.022, r: 1.9, g: 1.45, b: 1.05 },
      { u0: 0.78, v0: 0.56, su: 0.18, sv: 0.02, r: 1.3, g: 1.65, b: 2.15 }
    ]
  },
  white_cyclorama: {
    id: 'white_cyclorama',
    label: 'White Infinity Cyclorama',
    isLight: true,
    backdropStops: ['#e8edf2', '#f4f7fa', '#ffffff', '#ffffff'],
    floorFadeRgb: '255, 255, 255',
    reflectorColor: 0xffffff,
    reflectivity: 0.28,
    floorBlur: 0.50,
    fresnelF0: 0.09,
    depthFalloff: 2.35,
    floorGrainStrength: 0.025,
    shadowOpacity: 0.20,
    contactAoOpacity: 0.32,
    exposure: 1.12,
    keyMult: 1.12,
    rimMult: 1.38,
    ambientMult: 0.92,
    horizonTint: { cool: [0.84, 0.88, 0.94], warm: [0.96, 0.94, 0.91] },
    floorTint: [0.38, 0.40, 0.44],
    floorBounce: [0.58, 0.60, 0.64],
    domeTint: [0.46, 0.49, 0.54],
    softboxes: [
      { u0: 0.25, v0: 0.85, su: 0.20, sv: 0.12, r: 4.1, g: 4.1, b: 4.05 },
      { u0: 0.75, v0: 0.84, su: 0.20, sv: 0.12, r: 3.9, g: 3.95, b: 4.05 },
      { u0: 0.10, v0: 0.66, su: 0.07, sv: 0.16, r: 3.1, g: 3.1, b: 3.05 },
      { u0: 0.56, v0: 0.68, su: 0.08, sv: 0.14, r: 3.0, g: 3.05, b: 3.15 },
      { u0: 0.90, v0: 0.68, su: 0.06, sv: 0.14, r: 2.9, g: 2.95, b: 3.1 }
    ],
    rimStrips: [
      { u0: 0.50, v0: 0.56, su: 0.34, sv: 0.028, r: 2.2, g: 2.25, b: 2.35 }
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
 * Build 512x256 (or custom size) procedural Float32 HDR & LDR byte equirectangular dome data
 * with smooth cosine-weighted softboxes, directional rim strips, horizon balance, and floor bounce.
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
  const rimStrips = preset && Array.isArray(preset.rimStrips) ? preset.rimStrips : [];

  const floorTint = preset ? preset.floorTint : [0.04, 0.05, 0.07];
  const floorBounce = preset && preset.floorBounce ? preset.floorBounce : [0.10, 0.12, 0.15];
  const domeTint = preset ? preset.domeTint : [0.09, 0.105, 0.14];
  const horizonCool = preset ? preset.horizonTint.cool : [0.32, 0.48, 0.65];
  const horizonWarm = preset ? preset.horizonTint.warm : [0.58, 0.46, 0.36];

  for (let y = 0; y < height; y++) {
    const v = height > 1 ? y / (height - 1) : 0.5;
    for (let x = 0; x < width; x++) {
      const u = width > 1 ? x / (width - 1) : 0.5;
      const phi = u * Math.PI * 2;

      let r = domeTint[0];
      let g = domeTint[1];
      let b = domeTint[2];

      if (v < 0.44) {
        const t = Math.pow(v / 0.44, 1.8);
        const bounceLobe = 0.5 + 0.5 * Math.cos((1.0 - v / 0.44) * Math.PI * 0.85);
        r = floorTint[0] + t * domeTint[0] + floorBounce[0] * bounceLobe * 0.45;
        g = floorTint[1] + t * domeTint[1] + floorBounce[1] * bounceLobe * 0.45;
        b = floorTint[2] + t * domeTint[2] + floorBounce[2] * bounceLobe * 0.45;
      } else if (v <= 0.58) {
        const band = Math.max(0, 1.0 - Math.abs((v - 0.50) / 0.08));
        const smoothBand = 0.5 - 0.5 * Math.cos(band * Math.PI);
        const warmFactor = 0.5 + 0.5 * Math.cos(phi - 0.6);
        const hr = horizonCool[0] + (horizonWarm[0] - horizonCool[0]) * warmFactor;
        const hg = horizonCool[1] + (horizonWarm[1] - horizonCool[1]) * warmFactor;
        const hb = horizonCool[2] + (horizonWarm[2] - horizonCool[2]) * warmFactor;
        r = domeTint[0] + hr * smoothBand * 0.78;
        g = domeTint[1] + hg * smoothBand * 0.78;
        b = domeTint[2] + hb * smoothBand * 0.78;
      } else {
        const domeT = (v - 0.58) / 0.42;
        const zenithCurve = 0.5 - 0.5 * Math.cos(domeT * Math.PI * 0.5);
        r = domeTint[0] + zenithCurve * 0.09;
        g = domeTint[1] + zenithCurve * 0.10;
        b = domeTint[2] + zenithCurve * 0.13;
      }

      // Studio photography dark negative-fill flags between softboxes so metallic cylinders & bevels
      // catch crisp dark-to-bright studio contrast ribbons (real SolidWorks RealView / KeyShot look)
      const negFlag1 = Math.exp(-Math.pow((u - 0.38) / 0.06, 2)) * Math.exp(-Math.pow((v - 0.56) / 0.24, 2));
      const negFlag2 = Math.exp(-Math.pow((u - 0.78) / 0.055, 2)) * Math.exp(-Math.pow((v - 0.54) / 0.24, 2));
      const negAtten = 1.0 - Math.min(0.72, (negFlag1 + negFlag2) * 0.68);
      r *= negAtten;
      g *= negAtten;
      b *= negAtten;

      for (let s = 0; s < softboxes.length; s++) {
        const sb = softboxes[s];
        let du = Math.abs(u - sb.u0);
        if (du > 0.5) du = 1.0 - du;
        const dv = Math.abs(v - sb.v0);
        // Superellipse rectangular softbox profile (crisp studio light panel edges instead of mushy blobs)
        const nu = du / sb.su;
        const nv = dv / sb.sv;
        const boxMetric = Math.pow(nu * nu * nu * nu + nv * nv * nv * nv, 0.25);
        if (boxMetric < 1.0) {
          const edge = Math.max(0.0, Math.min(1.0, (1.0 - boxMetric) / 0.28));
          const w = edge * edge * (3.0 - 2.0 * edge);
          r += sb.r * w;
          g += sb.g * w;
          b += sb.b * w;
        }
      }

      for (let s = 0; s < rimStrips.length; s++) {
        const rs = rimStrips[s];
        let du = Math.abs(u - rs.u0);
        if (du > 0.5) du = 1.0 - du;
        const dv = Math.abs(v - rs.v0);
        const normU = Math.min(1.0, du / rs.su);
        const normV = Math.min(1.0, dv / rs.sv);
        if (normU < 1.0 && normV < 1.0) {
          const wu = 0.5 + 0.5 * Math.cos(normU * Math.PI);
          const wv = 0.5 + 0.5 * Math.cos(normV * Math.PI);
          const w = wu * wv * wv;
          r += rs.r * w;
          g += rs.g * w;
          b += rs.b * w;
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
 * Build a pinch-free 3D studio lightbox scene for PMREMGenerator.fromScene().
 * Places HDR emissive softbox panels, rim strips, bounce floor, and dark negative-fill
 * gobos in 3D space so metallic curvatures reflect sharp studio light ribbons without
 * equirectangular pole pinching.
 * @param {string} presetId
 */
export function buildStudioPmremScene(presetId) {
  const preset = resolveRealViewPreset(presetId);
  const studioScene = new THREE.Scene();

  const bgRgb = preset.domeTint || [0.06, 0.07, 0.09];
  const bgColor = new THREE.Color().setRGB(bgRgb[0], bgRgb[1], bgRgb[2], THREE.LinearSRGBColorSpace);
  studioScene.background = bgColor;

  // Inner enclosure dome gives smooth ambient horizon/zenith wrap without pole artifacts
  const domeGeom = new THREE.SphereGeometry(28, 24, 16);
  const domeMat = new THREE.MeshBasicMaterial({
    color: bgColor.clone().multiplyScalar(0.85),
    side: THREE.BackSide
  });
  const domeMesh = new THREE.Mesh(domeGeom, domeMat);
  domeMesh.name = 'studio_pmrem_dome';
  studioScene.add(domeMesh);

  // Soft bounce floor below origin
  const bounceRgb = preset.floorBounce || preset.floorTint || [0.1, 0.12, 0.15];
  const bounceGeom = new THREE.PlaneGeometry(36, 36);
  bounceGeom.rotateX(-Math.PI / 2);
  const bounceMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color().setRGB(bounceRgb[0], bounceRgb[1], bounceRgb[2], THREE.LinearSRGBColorSpace),
    side: THREE.DoubleSide
  });
  const bounceFloor = new THREE.Mesh(bounceGeom, bounceMat);
  bounceFloor.position.set(0, -6.5, 0);
  bounceFloor.name = 'studio_pmrem_bounce_floor';
  bounceFloor.userData.isStudioBounceFloor = true;
  studioScene.add(bounceFloor);

  // Helper to place an oriented rectangular light panel from equirectangular (u0, v0)
  const addLightPanel = (box, radius, tag, idx) => {
    const theta = (box.u0 - 0.5) * Math.PI * 2.0;
    const phi = (1.0 - box.v0) * Math.PI;
    const sinPhi = Math.sin(phi);
    const x = radius * sinPhi * Math.sin(theta);
    const y = radius * Math.cos(phi);
    const z = radius * sinPhi * Math.cos(theta);

    const w = Math.max(1.2, box.su * radius * 2.4);
    const h = Math.max(0.45, box.sv * radius * 2.2);
    const geom = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(box.r, box.g, box.b, THREE.LinearSRGBColorSpace),
      side: THREE.DoubleSide
    });
    const panel = new THREE.Mesh(geom, mat);
    panel.position.set(x, y, z);
    panel.lookAt(0, 0, 0);
    panel.name = `${tag}_${idx}`;
    panel.userData.isSoftboxPanel = true;
    studioScene.add(panel);
  };

  for (let i = 0; i < preset.softboxes.length; i++) {
    addLightPanel(preset.softboxes[i], 14.0, 'studio_softbox', i);
  }
  for (let i = 0; i < preset.rimStrips.length; i++) {
    addLightPanel(preset.rimStrips[i], 13.0, 'studio_rim_strip', i);
  }

  // Dark negative-fill gobo absorbers carve crisp dark reflection bands into curved metals
  const goboSpecs = [
    { pos: [-11.5, 1.5, 0], size: [6.0, 9.0] },
    { pos: [11.5, 1.2, -3.5], size: [5.5, 8.0] }
  ];
  const goboColor = preset.isLight ? 0x1a1f28 : 0x020305;
  for (let i = 0; i < goboSpecs.length; i++) {
    const g = goboSpecs[i];
    const geom = new THREE.PlaneGeometry(g.size[0], g.size[1]);
    const mat = new THREE.MeshBasicMaterial({ color: goboColor, side: THREE.DoubleSide });
    const gobo = new THREE.Mesh(geom, mat);
    gobo.position.set(g.pos[0], g.pos[1], g.pos[2]);
    gobo.lookAt(0, 0, 0);
    gobo.name = `studio_negative_fill_${i}`;
    gobo.userData.isNegativeFillGobo = true;
    studioScene.add(gobo);
  }

  return studioScene;
}

/**
 * Dispose all geometries and materials inside a temporary studio PMREM scene.
 * @param {THREE.Scene} studioScene
 */
function disposeStudioPmremScene(studioScene) {
  studioScene.traverse((obj) => {
    const mesh = /** @type {THREE.Mesh} */ (obj);
    if (!mesh.isMesh) return;
    if (mesh.geometry && typeof mesh.geometry.dispose === 'function') {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && typeof m.dispose === 'function') m.dispose();
      }
    }
  });
}

/**
 * Generate a PMREM environment texture from the geometric 3D studio lightbox scene
 * (falling back cleanly to the 512x256 procedural equirectangular dome when unavailable).
 * @param {THREE.WebGLRenderer | null} renderer
 * @param {string | boolean} presetOrFlag
 */
export function generatePmremFromProceduralDome(renderer, presetOrFlag) {
  if (!renderer || typeof renderer.compile !== 'function' || typeof THREE.PMREMGenerator !== 'function') {
    return null;
  }
  const width = 512;
  const height = 256;
  const presetId = typeof presetOrFlag === 'string'
    ? presetOrFlag
    : (presetOrFlag ? 'industrial_dark' : 'sw_studio_light');

  const pmrem = new THREE.PMREMGenerator(renderer);

  if (typeof pmrem.fromScene === 'function' && renderer.capabilities && renderer.capabilities.isWebGL2) {
    let studioScene = null;
    try {
      studioScene = buildStudioPmremScene(presetId);
      const target = pmrem.fromScene(studioScene, 0.035);
      disposeStudioPmremScene(studioScene);
      pmrem.dispose();
      if (target && target.texture) {
        target.texture.userData = {
          isHdrFloatDome: true,
          isGeometricStudioPmrem: true,
          domeWidth: width,
          domeHeight: height,
          presetId
        };
        return target.texture;
      }
    } catch (_) {
      if (studioScene) disposeStudioPmremScene(studioScene);
    }
  }

  const { floatData, byteData } = buildProceduralHdrEquirectData(width, height, presetOrFlag);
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
          domeWidth: width,
          domeHeight: height,
          presetId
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

  // Subtle center studio floor pool that smoothly fades to alpha=0 well before the disc perimeter,
  // guaranteeing an infinite seamless cyclorama with ZERO visible saucer edge against gradient backdrops.
  const grad = ctx.createRadialGradient(256, 256, 4, 256, 256, 256);
  const rgb = preset.floorFadeRgb;
  const centerAlpha = preset.isLight ? 0.14 : 0.18;
  grad.addColorStop(0.0, `rgba(${rgb}, ${centerAlpha})`);
  grad.addColorStop(0.32, `rgba(${rgb}, ${(centerAlpha * 0.55).toFixed(3)})`);
  grad.addColorStop(0.62, `rgba(${rgb}, ${(centerAlpha * 0.12).toFixed(3)})`);
  grad.addColorStop(0.82, `rgba(${rgb}, 0.0)`);
  grad.addColorStop(1.0, `rgba(${rgb}, 0.0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Expand keyLight directional shadow frustum to fit a bounding box (e.g. during Exploded View),
 * optionally aligning light azimuth to an active Up-Axis floor frame and studio HDRI rotation.
 * @param {THREE.DirectionalLight | null} keyLight
 * @param {THREE.Box3} box
 * @param {{ frame?: { quaternion: THREE.Quaternion, normal: THREE.Vector3 }, envRotationRad?: number }} [opts]
 */
export function updateKeyLightShadowFrustum(keyLight, box, opts = {}) {
  if (!keyLight || !keyLight.shadow || !box || box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 1.0);

  const lightDir = new THREE.Vector3(1.2, 2.0, 1.5).normalize();
  if (opts && opts.frame && opts.frame.quaternion) {
    lightDir.applyQuaternion(opts.frame.quaternion);
    if (typeof opts.envRotationRad === 'number' && opts.envRotationRad !== 0 && opts.frame.normal) {
      lightDir.applyAxisAngle(opts.frame.normal, opts.envRotationRad);
    }
  } else if (opts && typeof opts.envRotationRad === 'number' && opts.envRotationRad !== 0) {
    lightDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), opts.envRotationRad);
  }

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

const _vecZ = new THREE.Vector3(0, 0, 1);
const _vecY = new THREE.Vector3(0, 1, 0);
const _baseRimDir = new THREE.Vector3(-1.0, 1.5, -2.0).normalize();
const _rotQuat = new THREE.Quaternion();

/**
 * Copy standard material fields onto a MeshPhysicalMaterial instance cleanly.
 * @param {any} src
 * @param {THREE.MeshPhysicalMaterial} dst
 */
function copyMaterialPropsToPhysical(src, dst) {
  if (src.color && dst.color) dst.color.copy(src.color);
  if (src.emissive && dst.emissive) dst.emissive.copy(src.emissive);
  if (typeof src.emissiveIntensity === 'number') dst.emissiveIntensity = src.emissiveIntensity;
  dst.vertexColors = Boolean(src.vertexColors);
  dst.metalness = typeof src.metalness === 'number' ? src.metalness : 0.35;
  dst.roughness = typeof src.roughness === 'number' ? src.roughness : 0.34;
  dst.envMapIntensity = typeof src.envMapIntensity === 'number' ? src.envMapIntensity : 1.0;
  dst.opacity = typeof src.opacity === 'number' ? src.opacity : 1.0;
  dst.transparent = Boolean(src.transparent);
  dst.depthWrite = typeof src.depthWrite === 'boolean' ? src.depthWrite : true;
  dst.depthTest = typeof src.depthTest === 'boolean' ? src.depthTest : true;
  dst.side = src.side !== undefined ? src.side : THREE.FrontSide;
  dst.wireframe = Boolean(src.wireframe);
  dst.flatShading = Boolean(src.flatShading);
  dst.alphaTest = typeof src.alphaTest === 'number' ? src.alphaTest : 0;
  dst.polygonOffset = Boolean(src.polygonOffset);
  dst.polygonOffsetFactor = typeof src.polygonOffsetFactor === 'number' ? src.polygonOffsetFactor : 0;
  dst.polygonOffsetUnits = typeof src.polygonOffsetUnits === 'number' ? src.polygonOffsetUnits : 0;
  dst.clipShadows = Boolean(src.clipShadows);
  if (Array.isArray(src.clippingPlanes)) dst.clippingPlanes = src.clippingPlanes;
  if (src.map) dst.map = src.map;
  if (src.normalMap) dst.normalMap = src.normalMap;
  if (src.normalScale && dst.normalScale) dst.normalScale.copy(src.normalScale);
  if (src.roughnessMap) dst.roughnessMap = src.roughnessMap;
  if (src.metalnessMap) dst.metalnessMap = src.metalnessMap;
  if (src.aoMap) dst.aoMap = src.aoMap;
  if (typeof src.aoMapIntensity === 'number') dst.aoMapIntensity = src.aoMapIntensity;
  if (src.bumpMap) dst.bumpMap = src.bumpMap;
  if (typeof src.bumpScale === 'number') dst.bumpScale = src.bumpScale;
  if (src.userData && typeof src.userData === 'object') {
    dst.userData = { ...src.userData };
  }
  if (typeof src.onBeforeCompile === 'function') {
    dst.onBeforeCompile = src.onBeforeCompile;
  }
  if (typeof src.customProgramCacheKey === 'function') {
    dst.customProgramCacheKey = src.customProgramCacheKey;
  }
}

/**
 * Snapshot RealView-mutable PBR fields from a material before RealView modifies them.
 * @param {any} mat
 */
function snapshotOriginalMaterialAttrs(mat) {
  return {
    metalness: typeof mat.metalness === 'number' ? mat.metalness : 0.35,
    roughness: typeof mat.roughness === 'number' ? mat.roughness : 0.34,
    envMapIntensity: typeof mat.envMapIntensity === 'number' ? mat.envMapIntensity : 1.0,
    clearcoat: typeof mat.clearcoat === 'number' ? mat.clearcoat : 0.0,
    clearcoatRoughness: typeof mat.clearcoatRoughness === 'number' ? mat.clearcoatRoughness : 0.0,
    anisotropy: typeof mat.anisotropy === 'number' ? mat.anisotropy : 0.0,
    sheen: typeof mat.sheen === 'number' ? mat.sheen : 0.0,
    sheenRoughness: typeof mat.sheenRoughness === 'number' ? mat.sheenRoughness : 1.0,
    ior: typeof mat.ior === 'number' ? mat.ior : 1.5,
    specularIntensity: typeof mat.specularIntensity === 'number' ? mat.specularIntensity : 1.0
  };
}

/**
 * Create a RealView Studio engine bound to the render context.
 * @param {{
 *   store?: typeof cadStore,
 *   getScene: () => (THREE.Scene | null),
 *   getRenderer: () => (THREE.WebGLRenderer | null),
 *   getModelGroup: () => (THREE.Object3D | null),
 *   getModelBodies?: () => any[],
 *   getUpAxisController?: () => { getPreset?: () => any, getCustomFloorPlane?: () => any } | null,
 *   getLights: () => { ambientLight: any, keyLight: THREE.DirectionalLight | null, fillLight: any, rimLight: any },
 *   getGridHelper?: () => (THREE.Object3D | null),
 *   getContactShadowMesh?: () => (THREE.Mesh | null),
 *   getStudioEnvTexture?: () => (THREE.Texture | null),
 *   getDisplayMode?: () => string,
 *   getMaterialPipeline?: () => (any | null),
 *   onSsaoEvaluate?: () => void,
 *   onRealViewToggled?: (active: boolean) => void,
 *   requestRender?: (frames?: number) => void
 * }} ctx
 */
export function createRealViewEngine(ctx) {
  const store = ctx.store || cadStore;
  const requestRender = ctx.requestRender || (() => {});
  const getMaterialPipeline = () => (typeof ctx.getMaterialPipeline === 'function' ? ctx.getMaterialPipeline() : null);

  let isRealViewActive = false;
  let activeRealViewScene = 'industrial_dark';
  let userSelectedScene = false;

  // Live studio dial state
  let envRotationDeg = 0;
  /** @type {number | null} */
  let floorReflectivityOverride = null;
  /** @type {number | null} */
  let floorBlurOverride = null;
  let shadowSoftness = 0.5;
  /** @type {number | null} */
  let exposureOverride = null;

  // Alpha Shadow-Catcher state (for transparent cutout PNGs)
  let alphaShadowCatcherEnabled = false;
  /** @type {THREE.Color | THREE.Texture | null | undefined} */
  let alphaCatcherSavedBackground = undefined;
  /** @type {number | null} */
  let alphaCatcherSavedOpacity = null;

  /** @type {any} */
  let lastUpAxisEvent = null;

  /** @type {(Reflector & Record<string, any>) | null} */
  let realViewReflector = null;
  /** @type {THREE.Mesh | null} */
  let realViewFloorDisc = null;
  /** @type {THREE.Mesh | null} */
  let groundShadowPlane = null;
  /** @type {THREE.Mesh | null} */
  let bakedContactShadowPlane = null;
  /** @type {THREE.WebGLRenderTarget | null} */
  let contactAoTarget = null;
  /** @type {THREE.WebGLRenderTarget | null} */
  let contactAoTempTarget = null;
  /** @type {THREE.ShaderMaterial | null} */
  let contactAoHeightMat = null;
  /** @type {THREE.ShaderMaterial | null} */
  let contactAoBlurMat = null;
  /** @type {THREE.PlaneGeometry | null} */
  let contactAoQuadGeom = null;
  /** @type {THREE.Scene | null} */
  let contactAoBlurScene = null;
  /** @type {THREE.OrthographicCamera | null} */
  let contactAoBlurCam = null;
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

  /**
   * Track upgraded material entries for lossless restore on RealView OFF.
   * @type {Array<{ mesh: THREE.Mesh, body: any, slotIndex: number, isArraySlot: boolean, origMat: any, physMat: THREE.MeshPhysicalMaterial, origAttrs: ReturnType<typeof snapshotOriginalMaterialAttrs> }>}
   */
  const upgradedMaterialRecords = [];

  /** @type {Array<() => void>} */
  const unsubscribers = [];

  /**
   * Resolve active Up-Axis floor frame for a bounding box via upAxisController, last event, or store.
   * @param {THREE.Box3 | null} box
   */
  function resolveFloorFrame(box) {
    const upCtrl = ctx.getUpAxisController ? ctx.getUpAxisController() : null;
    if (upCtrl && typeof upCtrl.getPreset === 'function') {
      const customPlane = typeof upCtrl.getCustomFloorPlane === 'function' ? upCtrl.getCustomFloorPlane() : null;
      return computeFloorFrameForBox(box, upCtrl.getPreset(), customPlane);
    }
    if (lastUpAxisEvent) {
      const spec = lastUpAxisEvent.preset || lastUpAxisEvent.effectiveAxisId || lastUpAxisEvent.up || 'Y';
      return computeFloorFrameForBox(box, spec, lastUpAxisEvent.customFloorPlane || null);
    }
    const effAxis = store.get('effectiveUpAxis') || (store.get('upAxisFlipped') ? '-Y' : 'Y');
    return computeFloorFrameForBox(box, effAxis, null);
  }

  function getActiveFloorNormal() {
    const upCtrl = ctx.getUpAxisController ? ctx.getUpAxisController() : null;
    if (upCtrl && typeof upCtrl.getPreset === 'function') {
      const p = upCtrl.getPreset();
      if (p && p.up) return new THREE.Vector3(p.up[0], p.up[1], p.up[2]).normalize();
    }
    if (lastUpAxisEvent && lastUpAxisEvent.up) {
      const u = lastUpAxisEvent.up;
      return new THREE.Vector3(u.x ?? u[0] ?? 0, u.y ?? u[1] ?? 1, u.z ?? u[2] ?? 0).normalize();
    }
    const effAxis = store.get('effectiveUpAxis') || 'Y';
    const frame = computeFloorFrameForBox(null, effAxis, null);
    return frame.normal;
  }

  function getEffectiveReflectivity(preset) {
    return floorReflectivityOverride !== null ? floorReflectivityOverride : preset.reflectivity;
  }

  function getEffectiveFloorBlur(preset) {
    if (floorBlurOverride !== null) return floorBlurOverride;
    return typeof preset.floorBlur === 'number' ? preset.floorBlur : 0.35;
  }

  function getEffectiveExposure(preset) {
    return exposureOverride !== null ? exposureOverride : preset.exposure;
  }

  function applyShadowSoftnessVisuals() {
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
    const lights = ctx.getLights();
    if (lights && lights.keyLight && lights.keyLight.shadow) {
      lights.keyLight.shadow.radius = 1.0 + shadowSoftness * 5.0;
    }
    if (groundShadowPlane && groundShadowPlane.material && !Array.isArray(groundShadowPlane.material)) {
      const mat = /** @type {THREE.ShadowMaterial} */ (groundShadowPlane.material);
      if (alphaShadowCatcherEnabled) {
        mat.opacity = Math.min(0.45, Math.max(0.22, preset.shadowOpacity * 0.90 * (1.15 - shadowSoftness * 0.35)));
      } else {
        mat.opacity = Math.min(0.85, Math.max(0.05, preset.shadowOpacity * (1.15 - shadowSoftness * 0.35)));
      }
      mat.needsUpdate = true;
    }
    const renderer = ctx.getRenderer();
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
  }

  function applyEnvironmentAndLightRotation() {
    const scene = ctx.getScene();
    const rad = THREE.MathUtils.degToRad(envRotationDeg);
    const upVec = getActiveFloorNormal();

    if (scene && scene.environmentRotation) {
      if (Math.abs(upVec.y - 1.0) < 1e-4 && Math.abs(upVec.x) < 1e-4 && Math.abs(upVec.z) < 1e-4) {
        scene.environmentRotation.set(0, rad, 0);
      } else {
        _rotQuat.setFromAxisAngle(upVec, rad);
        scene.environmentRotation.setFromQuaternion(_rotQuat);
      }
    }

    const modelGroup = ctx.getModelGroup();
    const box = modelGroup && modelGroup.children.length > 0 ? new THREE.Box3().setFromObject(modelGroup) : null;
    const hasBox = Boolean(box && !box.isEmpty());
    const frame = resolveFloorFrame(hasBox ? box : null);
    const lights = ctx.getLights();

    if (lights && lights.keyLight) {
      if (hasBox) {
        updateKeyLightShadowFrustum(lights.keyLight, box, { frame, envRotationRad: rad });
      } else {
        const keyDir = new THREE.Vector3(1.2, 2.0, 1.5).normalize().applyQuaternion(frame.quaternion);
        if (rad !== 0) keyDir.applyAxisAngle(frame.normal, rad);
        lights.keyLight.position.copy(keyDir);
      }
    }

    if (lights && lights.rimLight) {
      const rimDir = _baseRimDir.clone().applyQuaternion(frame.quaternion);
      if (rad !== 0) rimDir.applyAxisAngle(frame.normal, rad);
      if (hasBox) {
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 1.0);
        lights.rimLight.position.copy(center).addScaledVector(rimDir, Math.max(maxDim * 2.5, 10.0));
      } else {
        lights.rimLight.position.copy(rimDir);
      }
    }

    const renderer = ctx.getRenderer();
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
  }

  function getEnvTextureForPreset(presetId) {
    const id = REALVIEW_SCENE_PRESETS[presetId] ? presetId : 'industrial_dark';
    if (envCache[id]) return envCache[id];
    const renderer = ctx.getRenderer();
    const tex = generatePmremFromProceduralDome(renderer, id);
    if (tex) envCache[id] = tex;
    return tex;
  }

  function disposeBakedContactAo() {
    const scene = ctx.getScene();
    if (bakedContactShadowPlane) {
      if (scene) scene.remove(bakedContactShadowPlane);
      if (bakedContactShadowPlane.geometry) bakedContactShadowPlane.geometry.dispose();
      if (bakedContactShadowPlane.material && !Array.isArray(bakedContactShadowPlane.material)) {
        bakedContactShadowPlane.material.dispose();
      }
      bakedContactShadowPlane = null;
    }
    if (contactAoTarget) {
      contactAoTarget.dispose();
      contactAoTarget = null;
    }
    if (contactAoTempTarget) {
      contactAoTempTarget.dispose();
      contactAoTempTarget = null;
    }
    if (contactAoHeightMat) {
      contactAoHeightMat.dispose();
      contactAoHeightMat = null;
    }
    if (contactAoBlurMat) {
      contactAoBlurMat.dispose();
      contactAoBlurMat = null;
    }
    if (contactAoQuadGeom) {
      contactAoQuadGeom.dispose();
      contactAoQuadGeom = null;
    }
    contactAoBlurScene = null;
    contactAoBlurCam = null;
  }

  /**
   * Bake a static 512x512 ground contact AO shadow from underneath the model (0 ms/frame).
   * Safe no-op in headless environments without WebGL2 render target support.
   * @param {THREE.WebGLRenderer | null} renderer
   * @param {THREE.Object3D | null} modelGroup
   * @param {THREE.Box3 | null} box
   * @param {{ position: THREE.Vector3, normal: THREE.Vector3, span: number }} frame
   * @param {any} preset
   */
  function bakeGroundContactShadow(renderer, modelGroup, box, frame, preset) {
    const scene = ctx.getScene();
    if (!scene || !renderer || !modelGroup || !box || box.isEmpty()) return null;
    if (
      !renderer.capabilities?.isWebGL2 ||
      typeof renderer.getRenderTarget !== 'function' ||
      typeof renderer.setRenderTarget !== 'function' ||
      typeof renderer.render !== 'function' ||
      typeof THREE.WebGLRenderTarget !== 'function'
    ) {
      return null;
    }

    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const halfSpan = Math.max(frame.span * 0.9, maxDim * 0.9, 5.0);
    const farDist = Math.max(maxDim * 0.65, 5.0);
    const aoRes = 512;

    if (!contactAoTarget) {
      contactAoTarget = new THREE.WebGLRenderTarget(aoRes, aoRes, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: true,
        stencilBuffer: false
      });
    }
    if (!contactAoTempTarget) {
      contactAoTempTarget = new THREE.WebGLRenderTarget(aoRes, aoRes, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: false,
        stencilBuffer: false
      });
    }
    if (!contactAoHeightMat) {
      contactAoHeightMat = new THREE.ShaderMaterial({
        uniforms: {
          uFloorOrigin: { value: new THREE.Vector3() },
          uFloorNormal: { value: new THREE.Vector3(0, 1, 0) },
          uMaxHeight: { value: farDist }
        },
        vertexShader: /* glsl */ `
          varying vec3 vWorldPos;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uFloorOrigin;
          uniform vec3 uFloorNormal;
          uniform float uMaxHeight;
          varying vec3 vWorldPos;
          void main() {
            float h = max(0.0, dot(vWorldPos - uFloorOrigin, normalize(uFloorNormal)));
            float ao = pow(clamp(1.0 - h / max(uMaxHeight, 0.001), 0.0, 1.0), 1.65);
            gl_FragColor = vec4(ao, ao, ao, 1.0);
          }
        `,
        side: THREE.DoubleSide,
        depthWrite: true,
        depthTest: true,
        toneMapped: false
      });
    }
    if (!contactAoBlurMat || !contactAoBlurScene || !contactAoBlurCam) {
      contactAoQuadGeom = new THREE.PlaneGeometry(2, 2);
      contactAoBlurCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
      contactAoBlurMat = new THREE.ShaderMaterial({
        uniforms: {
          tSource: { value: contactAoTarget.texture },
          uTexelSize: { value: new THREE.Vector2(1.0 / aoRes, 1.0 / aoRes) },
          uDirection: { value: new THREE.Vector2(1, 0) }
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D tSource;
          uniform vec2 uTexelSize;
          uniform vec2 uDirection;
          varying vec2 vUv;
          void main() {
            vec2 s1 = uDirection * uTexelSize * 2.2;
            vec2 s2 = uDirection * uTexelSize * 5.2;
            vec4 sum = texture2D(tSource, clamp(vUv, vec2(0.001), vec2(0.999))) * 0.227027;
            sum += texture2D(tSource, clamp(vUv + s1, vec2(0.001), vec2(0.999))) * 0.316216;
            sum += texture2D(tSource, clamp(vUv - s1, vec2(0.001), vec2(0.999))) * 0.316216;
            sum += texture2D(tSource, clamp(vUv + s2, vec2(0.001), vec2(0.999))) * 0.070270;
            sum += texture2D(tSource, clamp(vUv - s2, vec2(0.001), vec2(0.999))) * 0.070270;
            gl_FragColor = sum;
          }
        `,
        depthTest: false,
        depthWrite: false,
        toneMapped: false
      });
      contactAoBlurScene = new THREE.Scene();
      contactAoBlurScene.add(new THREE.Mesh(contactAoQuadGeom, contactAoBlurMat));
    }

    const bakeCam = new THREE.OrthographicCamera(
      -halfSpan,
      halfSpan,
      halfSpan,
      -halfSpan,
      0.001,
      farDist
    );
    const upCand = Math.abs(frame.normal.y) > 0.9 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    bakeCam.up.copy(upCand);
    bakeCam.position.copy(frame.position).addScaledVector(frame.normal, -0.01);
    const lookTarget = frame.position.clone().addScaledVector(frame.normal, 1.0);
    bakeCam.lookAt(lookTarget);
    bakeCam.updateMatrixWorld(true);
    bakeCam.updateProjectionMatrix();

    contactAoHeightMat.uniforms.uFloorOrigin.value.copy(frame.position);
    contactAoHeightMat.uniforms.uFloorNormal.value.copy(frame.normal);
    contactAoHeightMat.uniforms.uMaxHeight.value = farDist;

    const prevRT = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBg = scene.background;
    const canManageClear = typeof renderer.getClearColor === 'function' &&
      typeof renderer.getClearAlpha === 'function' &&
      typeof renderer.setClearColor === 'function';
    const prevClearColor = canManageClear ? new THREE.Color() : null;
    const prevClearAlpha = canManageClear ? renderer.getClearAlpha() : 1;
    if (canManageClear && prevClearColor) renderer.getClearColor(prevClearColor);

    /** @type {Array<{ obj: THREE.Object3D, visible: boolean }>} */
    const hidden = [];
    for (let i = 0; i < scene.children.length; i++) {
      const ch = scene.children[i];
      if (!ch || ch === modelGroup || !ch.visible) continue;
      hidden.push({ obj: ch, visible: ch.visible });
      ch.visible = false;
    }

    try {
      scene.background = null;
      scene.overrideMaterial = contactAoHeightMat;
      renderer.setRenderTarget(contactAoTarget);
      if (canManageClear) renderer.setClearColor(0x000000, 0);
      if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
      renderer.render(scene, bakeCam);

      scene.overrideMaterial = null;

      // 2-pass separable Gaussian blur for soft grounded contact penumbra
      contactAoBlurMat.uniforms.tSource.value = contactAoTarget.texture;
      contactAoBlurMat.uniforms.uDirection.value.set(1, 0);
      renderer.setRenderTarget(contactAoTempTarget);
      renderer.render(contactAoBlurScene, contactAoBlurCam);

      contactAoBlurMat.uniforms.tSource.value = contactAoTempTarget.texture;
      contactAoBlurMat.uniforms.uDirection.value.set(0, 1);
      renderer.setRenderTarget(contactAoTarget);
      renderer.render(contactAoBlurScene, contactAoBlurCam);
    } finally {
      scene.overrideMaterial = prevOverride;
      scene.background = prevBg;
      if (canManageClear && prevClearColor) renderer.setClearColor(prevClearColor, prevClearAlpha);
      for (let i = 0; i < hidden.length; i++) {
        hidden[i].obj.visible = hidden[i].visible;
      }
      renderer.setRenderTarget(prevRT);
    }

    const aoOpacity = typeof preset.contactAoOpacity === 'number' ? preset.contactAoOpacity : 0.42;
    if (!bakedContactShadowPlane) {
      const aoGeom = new THREE.PlaneGeometry(halfSpan * 2, halfSpan * 2);
      const aoMat = new THREE.MeshBasicMaterial({
        color: 0x05070c,
        alphaMap: contactAoTarget.texture,
        transparent: true,
        opacity: aoOpacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      });
      bakedContactShadowPlane = new THREE.Mesh(aoGeom, aoMat);
      bakedContactShadowPlane.name = 'realview_baked_contact_ao';
      bakedContactShadowPlane.renderOrder = 3;
      scene.add(bakedContactShadowPlane);
    } else {
      if (bakedContactShadowPlane.geometry) bakedContactShadowPlane.geometry.dispose();
      bakedContactShadowPlane.geometry = new THREE.PlaneGeometry(halfSpan * 2, halfSpan * 2);
      const aoMat = /** @type {THREE.MeshBasicMaterial} */ (bakedContactShadowPlane.material);
      aoMat.alphaMap = contactAoTarget.texture;
      aoMat.opacity = aoOpacity;
      aoMat.needsUpdate = true;
    }

    // Align plane basis 1:1 with bakeCam so footprint matches without UV mirroring across all Up-Axes
    bakedContactShadowPlane.quaternion.copy(bakeCam.quaternion);
    bakedContactShadowPlane.position.copy(frame.position).addScaledVector(frame.normal, -0.008);
    bakedContactShadowPlane.visible = true;
    return bakedContactShadowPlane;
  }

  function disposeFloor() {
    const scene = ctx.getScene();
    disposeBakedContactAo();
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
   * Build floor meshes once for a model bounding box aligned via computeFloorFrameForBox.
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
      const userShadowVisible = store.get('contactShadowVisible') !== undefined ? Boolean(store.get('contactShadowVisible')) : true;
      const dm = ctx.getDisplayMode ? ctx.getDisplayMode() : (store.get('displayMode') || 'shaded_edges');
      if (contactShadow) contactShadow.visible = userShadowVisible && dm !== 'hlr';
      requestRender(2);
      return;
    }
    if (!modelGroup || modelGroup.children.length === 0) return;

    const box = new THREE.Box3().setFromObject(modelGroup);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const frame = resolveFloorFrame(box);
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');

    disposeFloor();
    if (contactShadow) contactShadow.visible = false;

    floorBaseRadius = Math.max(frame.span * 5.5, maxDim * 5.5, 60);

    // Aspect-matched reflection target avoids non-uniform texel stretch in Orthographic mode
    let reflW = 1024;
    let reflH = 1024;
    if (renderer && typeof renderer.getSize === 'function') {
      const sz = new THREE.Vector2();
      renderer.getSize(sz);
      if (sz.x > 0 && sz.y > 0) {
        const aspect = Math.max(0.5, Math.min(2.5, sz.x / sz.y));
        if (aspect >= 1) {
          reflW = 1024;
          reflH = Math.max(256, Math.round(1024 / aspect));
        } else {
          reflH = 1024;
          reflW = Math.max(256, Math.round(1024 * aspect));
        }
      }
    }

    // 1. Real-Time Depth-Driven Dual-Kawase Fresnel Planar Reflection
    const refGeom = new THREE.CircleGeometry(floorBaseRadius, 64);
    realViewReflector = new Reflector(refGeom, {
      clipBias: 0.002,
      textureWidth: reflW,
      textureHeight: reflH,
      color: preset.reflectorColor,
      fadeStart: maxDim * 0.25,
      fadeEnd: floorBaseRadius * 0.82,
      reflectivity: getEffectiveReflectivity(preset),
      blurStrength: getEffectiveFloorBlur(preset),
      fresnelF0: preset.fresnelF0,
      depthFalloff: preset.depthFalloff,
      floorGrainStrength: preset.floorGrainStrength,
      verticalFadeHeight: maxDim * 2.5
    });
    realViewReflector.quaternion.setFromUnitVectors(_vecZ, frame.normal);
    realViewReflector.position.copy(frame.position).addScaledVector(frame.normal, -0.015);
    realViewReflector.visible = !alphaShadowCatcherEnabled;
    realViewReflector.renderOrder = 2;
    realViewReflector.name = 'realview_floor_reflector';
    scene.add(realViewReflector);

    // 2. Soft Radial Center Studio Pool (fades to alpha=0 before perimeter -> zero visible disc edge)
    const discGeom = new THREE.CircleGeometry(floorBaseRadius, 64);
    discGeom.rotateX(-Math.PI / 2);
    const fadeTex = createFloorFadeTexture(preset.id);
    const discMat = new THREE.MeshBasicMaterial({
      map: fadeTex,
      transparent: true,
      depthWrite: false,
      toneMapped: false
    });
    realViewFloorDisc = new THREE.Mesh(discGeom, discMat);
    realViewFloorDisc.quaternion.copy(frame.quaternion);
    realViewFloorDisc.position.copy(frame.position).addScaledVector(frame.normal, -0.010);
    realViewFloorDisc.visible = !alphaShadowCatcherEnabled;
    realViewFloorDisc.renderOrder = 1;
    realViewFloorDisc.name = 'realview_floor_disc';
    scene.add(realViewFloorDisc);

    // 3. Baked Ground Contact AO (512x512 blurred height-proximity shadow, 0 ms/frame)
    bakeGroundContactShadow(renderer, modelGroup, box, frame, preset);

    // 4. Unified Ground Contact Shadow receiving directional keyLight
    const planeGeom = new THREE.PlaneGeometry(floorBaseRadius * 1.8, floorBaseRadius * 1.8);
    planeGeom.rotateX(-Math.PI / 2);
    const planeMat = new THREE.ShadowMaterial({
      opacity: preset.shadowOpacity,
      transparent: true,
      depthWrite: false
    });
    groundShadowPlane = new THREE.Mesh(planeGeom, planeMat);
    groundShadowPlane.quaternion.copy(frame.quaternion);
    groundShadowPlane.position.copy(frame.position).addScaledVector(frame.normal, -0.005);
    groundShadowPlane.receiveShadow = true;
    groundShadowPlane.renderOrder = 4;
    groundShadowPlane.name = 'realview_ground_shadow_plane';
    scene.add(groundShadowPlane);

    applyShadowSoftnessVisuals();
    applyEnvironmentAndLightRotation();

    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
  }

  /**
   * Dynamically reposition existing RealView floor meshes & expand keyLight shadow frustum
   * (e.g. during Exploded View or Up-Axis change) with ZERO per-frame geometry allocation!
   * @param {THREE.Box3} [boxOverride]
   */
  function syncFloorToModelBounds(boxOverride) {
    const modelGroup = ctx.getModelGroup();
    const box = boxOverride || (modelGroup ? new THREE.Box3().setFromObject(modelGroup) : null);
    if (!box || box.isEmpty()) return false;

    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const frame = resolveFloorFrame(box);
    const targetRadius = Math.max(frame.span * 5.5, maxDim * 5.5, 60);
    const scaleRatio = floorBaseRadius > 0 ? Math.max(1.0, targetRadius / floorBaseRadius) : 1.0;

    if (realViewReflector) {
      realViewReflector.quaternion.setFromUnitVectors(_vecZ, frame.normal);
      realViewReflector.position.copy(frame.position).addScaledVector(frame.normal, -0.015);
      realViewReflector.scale.set(scaleRatio, scaleRatio, 1);
      realViewReflector.setFadeOptions({
        fadeStart: maxDim * 0.25,
        fadeEnd: targetRadius * 0.82,
        verticalFadeHeight: maxDim * 2.5
      });
    }
    if (realViewFloorDisc) {
      realViewFloorDisc.quaternion.copy(frame.quaternion);
      realViewFloorDisc.position.copy(frame.position).addScaledVector(frame.normal, -0.010);
      realViewFloorDisc.scale.set(scaleRatio, 1, scaleRatio);
    }
    if (groundShadowPlane) {
      groundShadowPlane.quaternion.copy(frame.quaternion);
      groundShadowPlane.position.copy(frame.position).addScaledVector(frame.normal, -0.005);
      groundShadowPlane.scale.set(scaleRatio, 1, scaleRatio);
    }

    const renderer = ctx.getRenderer();
    if (isRealViewActive && modelGroup && modelGroup.children.length > 0) {
      const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
      bakeGroundContactShadow(renderer, modelGroup, box, frame, preset);
    }

    applyEnvironmentAndLightRotation();

    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
    return true;
  }

  /**
   * Collect unique CAD body/mesh targets for Physical PBR upgrade and lossless restoration.
   */
  function collectPbrTargetEntries() {
    /** @type {Array<{ mesh: THREE.Mesh, body: any }>} */
    const entries = [];
    /** @type {Set<THREE.Object3D>} */
    const seenMeshes = new Set();

    const bodies = (ctx.getModelBodies ? ctx.getModelBodies() : null) || store.get('modelBodies') || [];
    if (Array.isArray(bodies)) {
      for (const body of bodies) {
        if (!body || !body.mesh || !body.mesh.isMesh) continue;
        if (body.isGhosted || body.mesh.userData?.isGhosted) continue;
        seenMeshes.add(body.mesh);
        entries.push({ mesh: body.mesh, body });
      }
    }

    const modelGroup = ctx.getModelGroup();
    if (modelGroup) {
      modelGroup.traverse((child) => {
        const mesh = /** @type {THREE.Mesh} */ (child);
        if (!mesh.isMesh || seenMeshes.has(mesh)) return;
        if (mesh.userData?.isGhosted || mesh.userData?.isEdgeOverlay) return;
        if (typeof mesh.name === 'string' && mesh.name.startsWith('realview_')) return;
        seenMeshes.add(mesh);
        entries.push({ mesh, body: null });
      });
    }
    return entries;
  }

  /**
   * Apply calibrated Physical PBR attributes (clearcoat, anisotropy, sheen, IOR/reflectivity)
   * on a MeshPhysicalMaterial instance using cached pre-RealView baseline attributes.
   * @param {THREE.MeshPhysicalMaterial} physMat
   * @param {ReturnType<typeof snapshotOriginalMaterialAttrs>} origAttrs
   * @param {THREE.Mesh} mesh
   * @param {any} body
   */
  function applyPhysicalPbrTuning(physMat, origAttrs, mesh, body) {
    const isCustom = Boolean(mesh.userData?.hasCustomMaterial || body?.materialPreset);
    const opacity = typeof physMat.opacity === 'number' ? physMat.opacity : 1.0;
    const baseMetalness = origAttrs.metalness;
    const triSurface = physMat.userData?.triplanarMicroSurface;
    const presetName = String(body?.materialPreset || '');
    const hsl = { h: 0, s: 0, l: 0 };
    if (physMat.color && typeof physMat.color.getHSL === 'function') {
      physMat.color.getHSL(hsl, THREE.SRGBColorSpace);
    }
    const isNeutralDefault = hsl.s < 0.22;

    if (opacity < 0.99) {
      physMat.ior = 1.49;
      physMat.specularIntensity = 0.85;
      physMat.clearcoat = 0.85;
      physMat.clearcoatRoughness = Math.min(origAttrs.clearcoatRoughness || 0.08, 0.12);
      physMat.envMapIntensity = isCustom ? 2.2 : 2.3;
    } else if (isCustom ? baseMetalness >= 0.5 : isNeutralDefault) {
      if (!isCustom) {
        physMat.metalness = 0.72;
        physMat.roughness = 0.22;
      }
      physMat.clearcoat = 0.14;
      physMat.clearcoatRoughness = 0.18;
      physMat.envMapIntensity = 2.3;
      const hasValidUvOrTangent = Boolean(
        mesh &&
        mesh.geometry &&
        mesh.geometry.attributes &&
        (mesh.geometry.attributes.tangent || mesh.geometry.attributes.uv)
      );
      const isBrushed =
        triSurface === 'brushed_metal' ||
        /brushed|steel|aluminum|titanium|copper|brass|bronze/i.test(presetName) ||
        (!triSurface && (!isCustom || baseMetalness >= 0.5));
      if (isBrushed && hasValidUvOrTangent) {
        physMat.anisotropy = 0.35;
      } else {
        // Three.js MeshPhysicalMaterial USE_ANISOTROPY computes tangent frames from dFdx(vUv) when
        // no tangent attribute exists; on UV-less CAD B-Rep/STL meshes T=B=0 -> normalize(0)=NaN -> black model!
        physMat.anisotropy = 0.0;
      }
    } else if (!isCustom) {
      // Saturated colored default CAD parts: crisp painted/polymer dielectric (never chrome-tinted)
      physMat.metalness = 0.08;
      physMat.roughness = 0.28;
      physMat.clearcoat = 0.38;
      physMat.clearcoatRoughness = 0.14;
      physMat.envMapIntensity = 1.85;
      physMat.anisotropy = 0.0;
    } else {
      physMat.sheen = 0.18;
      physMat.sheenRoughness = 0.55;
      physMat.envMapIntensity = Math.max(origAttrs.envMapIntensity, 2.0);
    }
    physMat.needsUpdate = true;
  }

  function upgradeMaterialsToPhysical() {
    const pipeline = getMaterialPipeline();
    if (pipeline && typeof pipeline.setRealViewProvider === 'function') {
      pipeline.setRealViewProvider((body, effectiveL1Mat) => {
        if (!effectiveL1Mat || effectiveL1Mat.isShaderMaterial) return effectiveL1Mat;
        const origAttrs = snapshotOriginalMaterialAttrs(effectiveL1Mat);
        /** @type {THREE.MeshPhysicalMaterial} */
        let physMat;
        if (effectiveL1Mat.isMeshPhysicalMaterial && effectiveL1Mat.userData && effectiveL1Mat.userData._rvPipelineOwned) {
          physMat = effectiveL1Mat;
        } else {
          physMat = new THREE.MeshPhysicalMaterial();
          copyMaterialPropsToPhysical(effectiveL1Mat, physMat);
          physMat.userData._rvPipelineOwned = true;
          physMat.userData._rvUpgraded = true;
        }
        applyPhysicalPbrTuning(physMat, origAttrs, body?.mesh, body);
        return physMat;
      });
      return;
    }

    // Prune stale records belonging to disposed/cleared models before re-tuning
    for (let idx = upgradedMaterialRecords.length - 1; idx >= 0; idx--) {
      const rec = upgradedMaterialRecords[idx];
      if (!rec || !rec.mesh || !rec.mesh.parent) {
        upgradedMaterialRecords.splice(idx, 1);
      }
    }

    if (upgradedMaterialRecords.length > 0) {
      for (const rec of upgradedMaterialRecords) {
        applyPhysicalPbrTuning(rec.physMat, rec.origAttrs, rec.mesh, rec.body);
      }
      return;
    }

    const entries = collectPbrTargetEntries();
    for (const { mesh, body } of entries) {
      // Prefer body.material if available so displayMode overrides (matcap/zebra/hlr) stay intact
      const bodyMat = body && body.material ? body.material : null;
      const sourceRaw = bodyMat || mesh.material;
      if (!sourceRaw) continue;

      const isArray = Array.isArray(sourceRaw);
      const mats = isArray ? sourceRaw : [sourceRaw];
      for (let i = 0; i < mats.length; i++) {
        const origMat = /** @type {any} */ (mats[i]);
        if (!origMat || origMat.isShaderMaterial) continue;

        const origAttrs = origMat.userData?._rvOriginalAttrs
          ? { ...origMat.userData._rvOriginalAttrs }
          : snapshotOriginalMaterialAttrs(origMat);
        origMat.userData = origMat.userData || {};
        origMat.userData._rvOriginalAttrs = origAttrs;

        if (!mesh.userData) mesh.userData = {};
        if (!mesh.userData.realViewOriginalMaterials) mesh.userData.realViewOriginalMaterials = [];
        mesh.userData.realViewOriginalMaterials[i] = { material: origMat, attrs: { ...origAttrs } };

        /** @type {THREE.MeshPhysicalMaterial} */
        let physMat;
        if (origMat.isMeshPhysicalMaterial) {
          physMat = origMat;
        } else {
          physMat = new THREE.MeshPhysicalMaterial();
          copyMaterialPropsToPhysical(origMat, physMat);
          physMat.userData._rvSourceMaterial = origMat;
          physMat.userData._rvUpgraded = true;

          if (isArray) {
            if (body && Array.isArray(body.material)) body.material[i] = physMat;
            if (Array.isArray(mesh.material) && mesh.material[i] === origMat) {
              mesh.material[i] = physMat;
            }
          } else {
            if (body && body.material === origMat) body.material = physMat;
            if (mesh.material === origMat) mesh.material = physMat;
          }
        }

        applyPhysicalPbrTuning(physMat, origAttrs, mesh, body);
        upgradedMaterialRecords.push({
          mesh,
          body,
          slotIndex: i,
          isArraySlot: isArray,
          origMat,
          physMat,
          origAttrs
        });
      }
    }
  }

  function restoreMaterialsFromPhysical() {
    const pipeline = getMaterialPipeline();
    if (pipeline && typeof pipeline.setRealViewProvider === 'function') {
      pipeline.setRealViewProvider(null);
    }
    while (upgradedMaterialRecords.length > 0) {
      const rec = upgradedMaterialRecords.pop();
      if (!rec) continue;
      const { mesh, body, slotIndex, isArraySlot, origMat, physMat, origAttrs } = rec;

      // Sync any user color / wireframe / clipping changes made while RealView was active
      if (physMat && origMat && physMat !== origMat) {
        if (physMat.color && origMat.color) origMat.color.copy(physMat.color);
        origMat.wireframe = Boolean(physMat.wireframe);
        origMat.vertexColors = Boolean(physMat.vertexColors);
        if (Array.isArray(physMat.clippingPlanes)) origMat.clippingPlanes = physMat.clippingPlanes;
      }

      origMat.metalness = origAttrs.metalness;
      origMat.roughness = origAttrs.roughness;
      origMat.envMapIntensity = origAttrs.envMapIntensity;
      if ('clearcoat' in origMat) origMat.clearcoat = origAttrs.clearcoat;
      if ('clearcoatRoughness' in origMat) origMat.clearcoatRoughness = origAttrs.clearcoatRoughness;
      if ('anisotropy' in origMat) origMat.anisotropy = origAttrs.anisotropy;
      if ('sheen' in origMat) origMat.sheen = origAttrs.sheen;
      if ('sheenRoughness' in origMat) origMat.sheenRoughness = origAttrs.sheenRoughness;
      if ('ior' in origMat) origMat.ior = origAttrs.ior;
      if ('specularIntensity' in origMat) origMat.specularIntensity = origAttrs.specularIntensity;
      origMat.needsUpdate = true;

      if (origMat.userData) delete origMat.userData._rvOriginalAttrs;
      if (mesh.userData && mesh.userData.realViewOriginalMaterials) {
        delete mesh.userData.realViewOriginalMaterials;
      }

      if (physMat && physMat !== origMat) {
        if (isArraySlot) {
          if (body && Array.isArray(body.material) && body.material[slotIndex] === physMat) {
            body.material[slotIndex] = origMat;
          }
          if (Array.isArray(mesh.material) && mesh.material[slotIndex] === physMat) {
            mesh.material[slotIndex] = origMat;
          }
        } else {
          if (body && body.material === physMat) body.material = origMat;
          if (mesh.material === physMat) mesh.material = origMat;
        }
        physMat.dispose();
      }
    }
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
      if (!alphaShadowCatcherEnabled) {
        if (!realViewSavedBackground) realViewSavedBackground = scene.background;
        if (realViewBackdropTex) realViewBackdropTex.dispose();
        realViewBackdropTex = createRealViewBackdropTexture(preset.id);
        if (realViewBackdropTex && displayMode !== 'hlr') {
          scene.background = realViewBackdropTex;
        }
      }
    }

    if (renderer && isRealViewActive) {
      renderer.toneMappingExposure = getEffectiveExposure(preset);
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
    // Reset per-preset floor overrides so newly chosen scenes show their calibrated defaults
    floorReflectivityOverride = null;
    floorBlurOverride = null;
    const preset = REALVIEW_SCENE_PRESETS[normalized];
    store.set('realViewFloorReflectivity', preset.reflectivity, { silent: true });
    store.set('realViewFloorBlur', preset.floorBlur, { silent: true });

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
        if (!alphaShadowCatcherEnabled) {
          if (!realViewSavedBackground) realViewSavedBackground = scene.background;
          if (realViewBackdropTex) realViewBackdropTex.dispose();
          realViewBackdropTex = createRealViewBackdropTexture(preset.id);
          if (realViewBackdropTex && displayMode !== 'hlr') {
            scene.background = realViewBackdropTex;
          }
        }
      } else {
        if (realViewSavedBackground) {
          if (!alphaShadowCatcherEnabled) {
            scene.background = realViewSavedBackground;
          } else {
            alphaCatcherSavedBackground = realViewSavedBackground;
          }
          realViewSavedBackground = null;
        }
        if (realViewBackdropTex) {
          realViewBackdropTex.dispose();
          realViewBackdropTex = null;
        }
      }
    }

    if (gridHelper) {
      const userGridVisible = store.get('gridVisible') !== undefined ? Boolean(store.get('gridVisible')) : true;
      gridHelper.visible = !isRealViewActive && userGridVisible && displayMode !== 'hlr';
    }
    const contactShadow = ctx.getContactShadowMesh ? ctx.getContactShadowMesh() : null;
    if (contactShadow) {
      const userShadowVisible = store.get('contactShadowVisible') !== undefined ? Boolean(store.get('contactShadowVisible')) : true;
      contactShadow.visible = !isRealViewActive && userShadowVisible && displayMode !== 'hlr';
    }

    if (renderer) {
      renderer.toneMappingExposure = isRealViewActive
        ? getEffectiveExposure(preset)
        : (exposureOverride !== null ? exposureOverride : (isLight ? 0.98 : 1.08));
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

    if (isRealViewActive) {
      upgradeMaterialsToPhysical();
      applyEnvironmentAndLightRotation();
    } else {
      restoreMaterialsFromPhysical();
    }

    if (ctx.onSsaoEvaluate) ctx.onSsaoEvaluate();
    if (typeof ctx.onRealViewToggled === 'function') ctx.onRealViewToggled(Boolean(isRealViewActive));
    store.emit('realViewSceneChanged', { presetId: activeRealViewScene });
    requestRender(3);
    return Boolean(isRealViewActive);
  }

  /**
   * Rotate studio HDRI environment around the active Up-Axis and sweep keyLight/rimLight azimuth in lockstep.
   * @param {number} degrees
   */
  function setEnvRotation(degrees) {
    const num = Number(degrees);
    envRotationDeg = Number.isFinite(num) ? (((num % 360) + 360) % 360) : 0;
    applyEnvironmentAndLightRotation();
    store.set('realViewEnvRotation', envRotationDeg, { silent: true });
    store.emit('realViewSettingsChanged', {
      envRotation: envRotationDeg,
      floorReflectivity: getFloorReflectivity(),
      floorBlur: getFloorBlur(),
      shadowSoftness,
      exposureOverride
    });
    requestRender(2);
    return envRotationDeg;
  }

  function getEnvRotation() {
    return envRotationDeg;
  }

  /**
   * Override planar floor reflectivity in [0.0 .. 1.0] (or pass null to reset to preset default).
   * @param {number | null} value
   */
  function setFloorReflectivity(value) {
    if (value === null || value === undefined) {
      floorReflectivityOverride = null;
    } else {
      const num = Number(value);
      floorReflectivityOverride = Number.isFinite(num) ? Math.max(0.0, Math.min(1.0, num)) : null;
    }
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
    const eff = getEffectiveReflectivity(preset);
    if (realViewReflector && typeof realViewReflector.setFadeOptions === 'function') {
      realViewReflector.setFadeOptions({ reflectivity: eff });
    }
    store.set('realViewFloorReflectivity', eff, { silent: true });
    requestRender(2);
    return eff;
  }

  function getFloorReflectivity() {
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
    return getEffectiveReflectivity(preset);
  }

  /**
   * Override planar floor satin roughness blur in [0.0 .. 1.0] (or null to reset to preset default).
   * @param {number | null} value
   */
  function setFloorBlur(value) {
    if (value === null || value === undefined) {
      floorBlurOverride = null;
    } else {
      const num = Number(value);
      floorBlurOverride = Number.isFinite(num) ? Math.max(0.0, Math.min(1.0, num)) : null;
    }
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
    const eff = getEffectiveFloorBlur(preset);
    if (realViewReflector && typeof realViewReflector.setBlurStrength === 'function') {
      realViewReflector.setBlurStrength(eff);
    }
    store.set('realViewFloorBlur', eff, { silent: true });
    requestRender(2);
    return eff;
  }

  function getFloorBlur() {
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');
    return getEffectiveFloorBlur(preset);
  }

  /**
   * Adjust shadow penumbra softness in [0.0 .. 1.0] (updates keyLight.shadow.radius & ground shadow opacity).
   * @param {number | null} value
   */
  function setShadowSoftness(value) {
    if (value === null || value === undefined) {
      shadowSoftness = 0.5;
    } else {
      const num = Number(value);
      shadowSoftness = Number.isFinite(num) ? Math.max(0.0, Math.min(1.0, num)) : 0.5;
    }
    applyShadowSoftnessVisuals();
    store.set('realViewShadowSoftness', shadowSoftness, { silent: true });
    requestRender(2);
    return shadowSoftness;
  }

  function getShadowSoftness() {
    return shadowSoftness;
  }

  /**
   * Override toneMappingExposure in [0.6 .. 1.8], or pass null to restore preset/theme default.
   * @param {number | string | null} value
   */
  function setExposureOverride(value) {
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
      exposureOverride = null;
    } else {
      const num = Number(value);
      exposureOverride = Number.isFinite(num) ? Math.max(0.6, Math.min(1.8, num)) : null;
    }
    const renderer = ctx.getRenderer();
    const isLight = store.get('theme') === 'light';
    const preset = resolveRealViewPreset(activeRealViewScene, isLight);
    if (renderer) {
      renderer.toneMappingExposure = exposureOverride !== null
        ? exposureOverride
        : (isRealViewActive ? preset.exposure : (isLight ? 0.98 : 1.08));
    }
    store.set('realViewExposureOverride', exposureOverride, { silent: true });
    requestRender(2);
    return exposureOverride;
  }

  function getExposureOverride() {
    return exposureOverride;
  }

  /**
   * Enable or disable dedicated transparent-background shadow-catcher mode for Capture Studio
   * transparent PNG cutouts: hides realViewReflector & realViewFloorDisc while retaining
   * groundShadowPlane with calibrated soft shadow opacity + HDRI PMREM reflections on the model.
   * @param {boolean} enabled
   */
  function configureAlphaShadowCatcher(enabled) {
    const next = Boolean(enabled);
    const scene = ctx.getScene();
    const renderer = ctx.getRenderer();
    const modelGroup = ctx.getModelGroup();
    const preset = resolveRealViewPreset(activeRealViewScene, store.get('theme') === 'light');

    if (next) {
      if (!alphaShadowCatcherEnabled) {
        alphaCatcherSavedBackground = scene ? scene.background : undefined;
      }
      alphaShadowCatcherEnabled = true;

      if (scene) {
        scene.background = null;
        if (!scene.environment) {
          const envTex = realViewEnvTexture || getEnvTextureForPreset(preset.id) || (ctx.getStudioEnvTexture ? ctx.getStudioEnvTexture() : null);
          if (envTex) scene.environment = envTex;
        }
      }

      if (realViewReflector) realViewReflector.visible = false;
      if (realViewFloorDisc) realViewFloorDisc.visible = false;

      if (!groundShadowPlane && scene && modelGroup && modelGroup.children.length > 0) {
        const box = new THREE.Box3().setFromObject(modelGroup);
        if (!box.isEmpty()) {
          const size = box.getSize(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z, 10);
          const frame = resolveFloorFrame(box);
          const radius = Math.max(frame.span * 5.5, maxDim * 5.5, 60);
          const planeGeom = new THREE.PlaneGeometry(radius * 1.8, radius * 1.8);
          planeGeom.rotateX(-Math.PI / 2);
          const planeMat = new THREE.ShadowMaterial({
            opacity: preset.shadowOpacity,
            transparent: true,
            depthWrite: false
          });
          groundShadowPlane = new THREE.Mesh(planeGeom, planeMat);
          groundShadowPlane.quaternion.copy(frame.quaternion);
          groundShadowPlane.position.copy(frame.position).addScaledVector(frame.normal, -0.005);
          groundShadowPlane.receiveShadow = true;
          groundShadowPlane.name = 'realview_ground_shadow_plane';
          groundShadowPlane.userData._createdForAlphaShadowCatcher = true;
          scene.add(groundShadowPlane);
        }
      }

      if (groundShadowPlane) {
        groundShadowPlane.visible = true;
        if (groundShadowPlane.material && !Array.isArray(groundShadowPlane.material)) {
          const mat = /** @type {THREE.ShadowMaterial} */ (groundShadowPlane.material);
          if (alphaCatcherSavedOpacity === null) alphaCatcherSavedOpacity = mat.opacity;
          mat.opacity = Math.min(0.45, Math.max(0.22, preset.shadowOpacity * 0.90 * (1.15 - shadowSoftness * 0.35)));
          mat.needsUpdate = true;
        }
      }
    } else {
      alphaShadowCatcherEnabled = false;
      if (realViewReflector) realViewReflector.visible = Boolean(isRealViewActive);
      if (realViewFloorDisc) realViewFloorDisc.visible = Boolean(isRealViewActive);

      if (groundShadowPlane) {
        if (groundShadowPlane.userData?._createdForAlphaShadowCatcher && !isRealViewActive) {
          if (scene) scene.remove(groundShadowPlane);
          if (groundShadowPlane.geometry) groundShadowPlane.geometry.dispose();
          if (groundShadowPlane.material && !Array.isArray(groundShadowPlane.material)) {
            groundShadowPlane.material.dispose();
          }
          groundShadowPlane = null;
        } else if (groundShadowPlane.material && !Array.isArray(groundShadowPlane.material)) {
          const mat = /** @type {THREE.ShadowMaterial} */ (groundShadowPlane.material);
          if (alphaCatcherSavedOpacity !== null) {
            mat.opacity = alphaCatcherSavedOpacity;
          } else {
            applyShadowSoftnessVisuals();
          }
          mat.needsUpdate = true;
        }
      }
      alphaCatcherSavedOpacity = null;

      if (scene && alphaCatcherSavedBackground !== undefined) {
        scene.background = isRealViewActive && realViewBackdropTex
          ? realViewBackdropTex
          : alphaCatcherSavedBackground;
        alphaCatcherSavedBackground = undefined;
      }
    }

    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
    return alphaShadowCatcherEnabled;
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
      // Keep saved background synced with the active theme so RealView OFF restores the right canvas!
      realViewSavedBackground = new THREE.Color(isLight ? 0xf1f4f9 : 0x111317);
      // Refresh RealView gradient & lighting (never overwrite with flat solid color!)
      applyPresetVisuals(activeRealViewScene);
    } else {
      if (renderer) {
        renderer.toneMappingExposure = exposureOverride !== null
          ? exposureOverride
          : (isLight ? 0.98 : 1.08);
      }
      if (lights.ambientLight) lights.ambientLight.intensity = baseAmbient;
      if (lights.keyLight) lights.keyLight.intensity = baseKey;
      if (lights.rimLight) lights.rimLight.intensity = baseRim;
      if (contactShadow && contactShadow.material && !Array.isArray(contactShadow.material)) {
        contactShadow.material.opacity = isLight ? 0.22 : 0.30;
      }
      if (scene && !alphaShadowCatcherEnabled) {
        scene.background = new THREE.Color(isLight ? 0xf1f4f9 : 0x111317);
      }
    }

    if (displayMode === 'hlr' && scene && !alphaShadowCatcherEnabled) {
      scene.background = new THREE.Color(isLight ? 0xf8fafc : 0x111317);
    }
    requestRender(3);
  }

  // Subscribe to explodeChanged so floor & shadow frustum track exploded bounds with ZERO geometry allocation
  unsubscribers.push(
    store.on('explodeChanged', () => {
      syncFloorToModelBounds();
    })
  );

  // Subscribe to upAxisChanged so floor meshes & lighting track Y/Z/X/custom up-axis cleanly
  unsubscribers.push(
    store.on('upAxisChanged', (payload) => {
      lastUpAxisEvent = payload || null;
      if (isRealViewActive) {
        syncFloorToModelBounds();
      } else {
        applyEnvironmentAndLightRotation();
      }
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
    restoreMaterialsFromPhysical();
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
    disposeRealViewFloor: () => {
      upgradedMaterialRecords.length = 0;
      disposeFloor();
    },
    refreshModelMaterials: () => {
      upgradedMaterialRecords.length = 0;
      if (isRealViewActive) {
        upgradeMaterialsToPhysical();
      }
    },
    setEnvRotation,
    getEnvRotation,
    setFloorReflectivity,
    getFloorReflectivity,
    setFloorBlur,
    getFloorBlur,
    setShadowSoftness,
    getShadowSoftness,
    setExposureOverride,
    getExposureOverride,
    configureAlphaShadowCatcher,
    isAlphaShadowCatcherEnabled: () => Boolean(alphaShadowCatcherEnabled),
    getFloorObjects: () => ({
      realViewReflector,
      realViewFloorDisc,
      groundShadowPlane,
      bakedContactShadowPlane,
      realViewBackdropTex
    }),
    applyPhysicalPbrTuning,
    dispose
  };
}
