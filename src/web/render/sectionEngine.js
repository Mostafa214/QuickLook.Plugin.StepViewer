/**
 * QuickLook CAD Studio v4 - Cross-Section & Dual-Plane Quarter-Cut Stencil Engine (Three.js 0.187.0)
 *
 * Fixes over legacy sectionEngine.js:
 * - Distinct hardware stencil bitmasks for Primary (0x01) and Secondary (0x02) Quarter-Cut passes
 *   so intersecting corners never bleed.
 * - Tilted gizmo ray drags project along slideDir (tilted plane normal) instead of axis-aligned coords.
 * - Exposes setSecondaryOffset(ratio) and flipSecondaryPlane(flipped?).
 * - toggleDualSectionPlane(true) cleanly activates section mode if currently inactive, initializing
 *   both planes, stencils, clipping planes, and sectionChanged event.
 * - Studio Light section glass & hatch contrast tuning synced via themeChanged.
 * - Exports getActiveSectionPlanes().
 */

import * as THREE from 'three';
import { cadStore, convertFromMm, convertToMm, formatLength, getUnitMeta } from '../core/cadStore.js';

export const STENCIL_MASK_PRIMARY = 0x0F;
export const STENCIL_MASK_SECONDARY = 0xF0;
export const SECTION_CAP_STYLES = Object.freeze(['hatch', 'solid', 'per_body']);

const PER_BODY_CAP_FALLBACK_HEX = [
  0x60a5fa, 0xf97316, 0x34d399, 0xa78bfa, 0xfbbf24, 0xf472b6, 0x22d3ee
];

const SECTION_COLOR_ORANGE = 0xf97316;
const SECTION_COLOR_ORANGE_HOT = 0xea580c;
const SECTION_COLOR_ORANGE_LIGHT_HOVER = 0xfb923c;
const SECTION_COLOR_SKY_DARK = 0x0ea5e9;
const SECTION_COLOR_SKY_DARK_HOVER = 0x7dd3fc;
const SECTION_COLOR_SKY_LIGHT = 0x0284c7;
const SECTION_COLOR_WHITE = 0xffffff;

export const SECTION_THEME_PALETTES = Object.freeze({
  dark: {
    glassIdleColor: SECTION_COLOR_ORANGE,
    glassIdleOpacity: 0.14,
    glassHoverColor: SECTION_COLOR_ORANGE,
    glassHoverOpacity: 0.26,
    borderIdleColor: SECTION_COLOR_ORANGE,
    borderIdleOpacity: 0.90,
    borderHoverColor: SECTION_COLOR_WHITE,
    borderHoverOpacity: 1.0,
    handleNormalColor: SECTION_COLOR_ORANGE,
    handleHoverColor: SECTION_COLOR_ORANGE_LIGHT_HOVER,
    handleAccentColor: SECTION_COLOR_WHITE,
    handleAccentHoverColor: SECTION_COLOR_WHITE,

    secondaryGlassIdleColor: SECTION_COLOR_SKY_DARK,
    secondaryGlassIdleOpacity: 0.14,
    secondaryGlassHoverColor: SECTION_COLOR_SKY_DARK,
    secondaryGlassHoverOpacity: 0.26,
    secondaryBorderIdleColor: SECTION_COLOR_SKY_DARK,
    secondaryBorderIdleOpacity: 0.90,
    secondaryBorderHoverColor: SECTION_COLOR_WHITE,
    secondaryBorderHoverOpacity: 1.0,
    secondaryHandleNormalColor: SECTION_COLOR_SKY_DARK,
    secondaryHandleHoverColor: SECTION_COLOR_SKY_DARK_HOVER,
    secondaryHandleAccentColor: SECTION_COLOR_WHITE,
    secondaryHandleAccentHoverColor: SECTION_COLOR_WHITE,

    hatchBaseColor: 0x1e293b,
    hatchLineColor: 0xea580c,
    hatchAccentColor: SECTION_COLOR_ORANGE,
    hatchRimColor: SECTION_COLOR_ORANGE
  },
  light: {
    glassIdleColor: SECTION_COLOR_ORANGE_HOT,
    glassIdleOpacity: 0.12,
    glassHoverColor: SECTION_COLOR_ORANGE_HOT,
    glassHoverOpacity: 0.24,
    borderIdleColor: SECTION_COLOR_ORANGE_HOT,
    borderIdleOpacity: 0.90,
    borderHoverColor: 0x9a3412,
    borderHoverOpacity: 1.0,
    handleNormalColor: SECTION_COLOR_ORANGE_HOT,
    handleHoverColor: SECTION_COLOR_ORANGE,
    handleAccentColor: SECTION_COLOR_WHITE,
    handleAccentHoverColor: SECTION_COLOR_WHITE,

    secondaryGlassIdleColor: SECTION_COLOR_SKY_LIGHT,
    secondaryGlassIdleOpacity: 0.12,
    secondaryGlassHoverColor: SECTION_COLOR_SKY_LIGHT,
    secondaryGlassHoverOpacity: 0.24,
    secondaryBorderIdleColor: SECTION_COLOR_SKY_LIGHT,
    secondaryBorderIdleOpacity: 0.90,
    secondaryBorderHoverColor: 0x0369a1,
    secondaryBorderHoverOpacity: 1.0,
    secondaryHandleNormalColor: SECTION_COLOR_SKY_LIGHT,
    secondaryHandleHoverColor: SECTION_COLOR_SKY_DARK,
    secondaryHandleAccentColor: SECTION_COLOR_WHITE,
    secondaryHandleAccentHoverColor: SECTION_COLOR_WHITE,

    hatchBaseColor: 0xdbe3ee,
    hatchLineColor: 0xc2410c,
    hatchAccentColor: 0x9a3412,
    hatchRimColor: SECTION_COLOR_ORANGE_HOT
  }
});

/**
 * @param {'x' | 'y' | 'z'} primaryAxis
 * @param {string} [preferredAxis]
 * @returns {'x' | 'y' | 'z'}
 */
export function getOrthogonalSecondaryAxis(primaryAxis, preferredAxis) {
  /** @type {Array<'x'|'y'|'z'>} */
  const valid = ['x', 'y', 'z'];
  const p = valid.includes(primaryAxis) ? primaryAxis : 'x';
  const pref = /** @type {'x'|'y'|'z'} */ (String(preferredAxis || '').toLowerCase());
  if (valid.includes(pref) && pref !== p) return pref;
  if (p === 'x') return 'y';
  if (p === 'y') return 'z';
  return 'x';
}

/** @param {'x' | 'y' | 'z'} axis */
export function getTiltTangentAxis(axis) {
  if (axis === 'x') return new THREE.Vector3(0, 0, 1);
  if (axis === 'y') return new THREE.Vector3(1, 0, 0);
  return new THREE.Vector3(0, 1, 0);
}

/**
 * Pure Rodrigues rotation around unit axis.
 * @param {THREE.Vector3} vec
 * @param {THREE.Vector3} axisUnit
 * @param {number} angleRad
 */
export function rotateVectorAroundAxis(vec, axisUnit, angleRad) {
  if (!angleRad || Math.abs(angleRad) < 1e-9) return vec.clone();
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kx = axisUnit.x, ky = axisUnit.y, kz = axisUnit.z;
  const vx = vec.x, vy = vec.y, vz = vec.z;
  const dot = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  const omc = 1 - c;
  return new THREE.Vector3(
    vx * c + cx * s + kx * dot * omc,
    vy * c + cy * s + ky * dot * omc,
    vz * c + cz * s + kz * dot * omc
  ).normalize();
}

export function clampSectionTilt(degrees) {
  const n = Number(degrees);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-45, Math.min(45, n));
}

export function snapSectionTilt(degrees, step = 15) {
  const clamped = clampSectionTilt(degrees);
  const s = (typeof step === 'number' && step > 0) ? step : 15;
  return clampSectionTilt(Math.round(clamped / s) * s);
}

/**
 * Compute projected min/max extent of an AABB along an arbitrary unit direction.
 * Used for exact tilted gizmo drag projection along slideDir.
 * @param {THREE.Box3} box
 * @param {THREE.Vector3} dirUnit
 */
export function projectBoxOntoDirection(box, dirUnit) {
  const center = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const cProj = center.dot(dirUnit);
  const extent =
    Math.abs(dirUnit.x) * half.x +
    Math.abs(dirUnit.y) * half.y +
    Math.abs(dirUnit.z) * half.z;
  return { minProj: cProj - extent, maxProj: cProj + extent, centerProj: cProj, span: extent * 2 };
}

/**
 * Create a stencil pass material with an explicit hardware bitmask (0x01 primary, 0x02 secondary).
 * @param {THREE.Plane} plane
 * @param {THREE.Side} side
 * @param {THREE.StencilOp} stencilOp
 * @param {number} bitMask
 * @param {boolean} isDual
 */
export function createSectionStencilPassMaterial(plane, side, stencilOp, bitMask, isDual) {
  const stencilOpts = {
    side,
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    stencilWrite: true,
    stencilWriteMask: bitMask,
    stencilFuncMask: bitMask,
    stencilRef: 0,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: stencilOp,
    stencilZFail: stencilOp,
    stencilZPass: stencilOp
  };

  if (isDual) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uClipPlane: { value: new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant) }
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
        uniform vec4 uClipPlane;
        varying vec3 vWorldPos;
        void main() {
          if (dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) discard;
          gl_FragColor = vec4(0.0);
        }
      `,
      clipping: false,
      ...stencilOpts
    });
    mat.userData.isSectionStencilPass = true;
    mat.userData.stencilBitMask = bitMask;
    return mat;
  }

  const mat = new THREE.MeshBasicMaterial(stencilOpts);
  mat.clippingPlanes = [plane];
  mat.userData.isSectionStencilPass = true;
  mat.userData.stencilBitMask = bitMask;
  return mat;
}

/**
 * Create an ANSI/ISO 45-degree cross-hatch section cap material isolated to bitMask (0x01 or 0x02)
 * with theme-aware contrast for Industrial Dark & Studio Light.
 * @param {number} maxDim
 * @param {THREE.Plane | null} otherPlane
 * @param {number} bitMask
 * @param {boolean} [isLightTheme=false]
 */
export function createSectionHatchCapMaterial(maxDim, otherPlane, bitMask = STENCIL_MASK_PRIMARY, isLightTheme = false) {
  const palette = isLightTheme ? SECTION_THEME_PALETTES.light : SECTION_THEME_PALETTES.dark;
  const spacing = Math.max((maxDim || 100) * 0.025, 1.5);
  const useOther = Boolean(otherPlane);
  const otherVec4 = new THREE.Vector4(
    otherPlane ? otherPlane.normal.x : 0,
    otherPlane ? otherPlane.normal.y : 0,
    otherPlane ? otherPlane.normal.z : 0,
    otherPlane ? otherPlane.constant : 0
  );

  const shaderMat = new THREE.ShaderMaterial({
    uniforms: {
      uBaseColor: { value: new THREE.Color(palette.hatchBaseColor) },
      uHatchColor: { value: new THREE.Color(palette.hatchLineColor) },
      uAccentColor: { value: new THREE.Color(palette.hatchAccentColor) },
      uRimColor: { value: new THREE.Color(palette.hatchRimColor) },
      uHatchSpacing: { value: spacing },
      uHatchWidth: { value: 0.24 },
      uUseOtherClip: { value: useOther ? 1.0 : 0.0 },
      uOtherClipPlane: { value: otherVec4 }
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vec4 mvPos = viewMatrix * worldPosition;
        vViewPos = -mvPos.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uBaseColor;
      uniform vec3 uHatchColor;
      uniform vec3 uAccentColor;
      uniform vec3 uRimColor;
      uniform float uHatchSpacing;
      uniform float uHatchWidth;
      uniform float uUseOtherClip;
      uniform vec4 uOtherClipPlane;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        if (uUseOtherClip > 0.5) {
          float dOther = dot(vWorldPos, uOtherClipPlane.xyz) + uOtherClipPlane.w;
          if (dOther < 0.0) discard;
        }
        float pitch = max(uHatchSpacing, 0.001);
        float diagPrimary = (vWorldPos.x + vWorldPos.y + vWorldPos.z) * 0.70710678 / pitch;
        float fracPrimary = fract(diagPrimary);
        float edgeSmooth = 0.04;
        float line1 = smoothstep(0.0, edgeSmooth, fracPrimary) * (1.0 - smoothstep(uHatchWidth, uHatchWidth + edgeSmooth, fracPrimary));
        float fracSecondary = fract(diagPrimary + 0.5);
        float line2 = smoothstep(0.0, edgeSmooth, fracSecondary) * (1.0 - smoothstep(uHatchWidth * 0.45, uHatchWidth * 0.45 + edgeSmooth, fracSecondary)) * 0.45;
        vec3 col = mix(uBaseColor, uHatchColor, line1);
        col = mix(col, uAccentColor, line2);
        float rimHighlight = 0.0;
        if (uUseOtherClip > 0.5) {
          float seamDist = abs(dot(vWorldPos, uOtherClipPlane.xyz) + uOtherClipPlane.w);
          rimHighlight = max(rimHighlight, 1.0 - smoothstep(0.0, pitch * 0.35, seamDist));
        }
        float fresnel = pow(1.0 - abs(dot(normalize(vViewNormal), normalize(vViewPos))), 3.0) * 0.35;
        col = mix(col, uRimColor, clamp(rimHighlight * 0.85 + fresnel, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    stencilWrite: true,
    stencilWriteMask: bitMask,
    stencilFuncMask: bitMask,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    side: THREE.DoubleSide,
    clipping: false
  });
  shaderMat.userData.isSectionHatchShader = true;
  shaderMat.userData.stencilBitMask = bitMask;
  return shaderMat;
}

/**
 * Create a solid matte stencil cap material (used by 'solid' and 'per_body' cap styles).
 * @param {number | THREE.Color} baseColor
 * @param {THREE.Plane | null} otherPlane
 * @param {number} bitMask
 * @param {boolean} [isLightTheme=false]
 */
export function createSectionSolidCapMaterial(baseColor, otherPlane, bitMask = STENCIL_MASK_PRIMARY, isLightTheme = false) {
  const col = baseColor instanceof THREE.Color ? baseColor.clone() : new THREE.Color(baseColor);
  const rimCol = new THREE.Color(isLightTheme ? 0x1e293b : 0xf8fafc);
  const useOther = Boolean(otherPlane);
  const otherVec4 = new THREE.Vector4(
    otherPlane ? otherPlane.normal.x : 0,
    otherPlane ? otherPlane.normal.y : 0,
    otherPlane ? otherPlane.normal.z : 0,
    otherPlane ? otherPlane.constant : 0
  );

  const shaderMat = new THREE.ShaderMaterial({
    uniforms: {
      uBaseColor: { value: col },
      uRimColor: { value: rimCol },
      uUseOtherClip: { value: useOther ? 1.0 : 0.0 },
      uOtherClipPlane: { value: otherVec4 }
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPosition.xyz;
        vec4 mvPos = viewMatrix * worldPosition;
        vViewPos = -mvPos.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uBaseColor;
      uniform vec3 uRimColor;
      uniform float uUseOtherClip;
      uniform vec4 uOtherClipPlane;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        if (uUseOtherClip > 0.5) {
          float dOther = dot(vWorldPos, uOtherClipPlane.xyz) + uOtherClipPlane.w;
          if (dOther < 0.0) discard;
        }
        float fresnel = pow(1.0 - abs(dot(normalize(vViewNormal), normalize(vViewPos))), 3.5) * 0.18;
        vec3 col = mix(uBaseColor, uRimColor, clamp(fresnel, 0.0, 0.25));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    stencilWrite: true,
    stencilWriteMask: bitMask,
    stencilFuncMask: bitMask,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    side: THREE.DoubleSide,
    clipping: false
  });
  shaderMat.userData.isSectionSolidCapShader = true;
  shaderMat.userData.stencilBitMask = bitMask;
  return shaderMat;
}

function createUnclippedGlassMaterial(colorHex, opacity) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity }
    },
    vertexShader: /* glsl */ `
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    clipping: false
  });
  mat.userData.isSectionGlassMaterial = true;
  return mat;
}

function createUnclippedSolidMaterial(colorHex, opacity = 1.0) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity }
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalView;
      void main() {
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec3 vNormalView;
      void main() {
        float ndl = abs(dot(normalize(vNormalView), normalize(vec3(0.35, 0.75, 0.55))));
        vec3 lit = uColor * (0.72 + 0.36 * ndl);
        gl_FragColor = vec4(lit, uOpacity);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    clipping: false
  });
  mat.userData.isUnclippedManipulatorMaterial = true;
  return mat;
}

function computeFrameDimensions(boxSize, axis) {
  if (axis === 'x') return { width: Math.max(boxSize.z * 1.28, 24), height: Math.max(boxSize.y * 1.28, 24) };
  if (axis === 'y') return { width: Math.max(boxSize.x * 1.28, 24), height: Math.max(boxSize.z * 1.28, 24) };
  return { width: Math.max(boxSize.x * 1.28, 24), height: Math.max(boxSize.y * 1.28, 24) };
}

function isBodyGhostedOrTransparent(b) {
  if (!b || !b.mesh) return false;
  if (b.isGhosted || b.mesh.userData?.isGhosted) return true;
  const mat = b.mesh.material;
  if (!mat) return false;
  const mats = Array.isArray(mat) ? mat : [mat];
  return mats.some((m) => m && (m.transparent === true || (typeof m.opacity === 'number' && m.opacity < 0.999)));
}

/**
 * Create a SectionEngine instance bound to the render context.
 * @param {{
 *   store?: typeof cadStore,
 *   getRenderer?: () => (THREE.WebGLRenderer | null),
 *   getCamera?: () => (THREE.Camera | null),
 *   getControls?: () => any,
 *   getModelGroup?: () => (THREE.Object3D | null),
 *   getModelBodies?: () => any[],
 *   getSectionStencilGroup?: () => THREE.Group,
 *   getMaterialPipeline?: () => (any | null),
 *   requestRender?: (frames?: number) => void
 * }} [ctx]
 */
export function createSectionEngine(ctx = {}) {
  const store = ctx.store || cadStore;
  const requestRender = ctx.requestRender || (() => {});
  const sectionStencilGroup = ctx.getSectionStencilGroup ? ctx.getSectionStencilGroup() : new THREE.Group();

  let isSectionActive = false;
  /** @type {'x' | 'y' | 'z'} */
  let sectionAxis = 'x';
  let sectionFlipped = false;
  let sectionRatio = 0.5;
  let sectionTiltDeg = 0;

  let isDualSectionActive = false;
  /** @type {'x' | 'y' | 'z'} */
  let secondarySectionAxis = 'y';
  let secondarySectionFlipped = false;
  let secondarySectionRatio = 0.5;

  let isCappingActive = true;
  /** @type {'hatch' | 'solid' | 'per_body'} */
  let capStyle = 'hatch';
  let isPlaneHelperActive = true;
  let isDraggingGizmo = false;
  let isGizmoHovered = false;
  /** @type {'primary' | 'secondary' | null} */
  let hoveredPlaneRole = null;
  /** @type {'primary' | 'secondary'} */
  let activeDragPlane = 'primary';
  /** @type {{ planeRole: 'primary' | 'secondary', slideDir: THREE.Vector3, dragPlane: THREE.Plane, startHitProj: number, startRatio: number } | null} */
  let dragState = null;

  const sectionBox = new THREE.Box3();
  const primaryPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const secondaryPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  /** @type {THREE.Vector3 | null} */
  let customBaseNormal = null;
  /** @type {THREE.Vector3 | null} */
  let customAnchorPoint = null;
  let cachedCutAreaMm2 = 0;
  let cachedCutAreaKey = '';

  /** @type {THREE.Mesh | null} */
  let primaryCapMesh = null;
  /** @type {THREE.Mesh | null} */
  let secondaryCapMesh = null;
  /** @type {THREE.Mesh[]} */
  let primaryPerBodyCaps = [];
  /** @type {THREE.Mesh[]} */
  let secondaryPerBodyCaps = [];
  /** @type {THREE.Mesh | null} */
  let primaryHelperMesh = null;
  /** @type {THREE.Mesh | null} */
  let secondaryHelperMesh = null;
  /** @type {THREE.Group | null} */
  let gizmoMesh = null;
  /** @type {THREE.Group | null} */
  let secondaryGizmoMesh = null;

  /**
   * Per-plane visual material bundles (replaces shared gizmoMatNormal / gizmoMatHover closure refs).
   * @typedef {{
   *   glassIdle: THREE.ShaderMaterial,
   *   glassHover: THREE.ShaderMaterial,
   *   borderIdle: THREE.LineBasicMaterial,
   *   borderHover: THREE.LineBasicMaterial,
   *   handleNormal: THREE.ShaderMaterial,
   *   handleHover: THREE.ShaderMaterial,
   *   accentNormal: THREE.ShaderMaterial,
   *   accentHover: THREE.ShaderMaterial,
   *   handleBorderNormal: THREE.LineBasicMaterial,
   *   handleBorderHover: THREE.LineBasicMaterial
   * }} PlaneVisualBundle
   */
  /** @type {PlaneVisualBundle | null} */
  let primaryVisuals = null;
  /** @type {PlaneVisualBundle | null} */
  let secondaryVisuals = null;

  /** @type {Array<() => void>} */
  const unsubscribers = [];
  /** @type {(() => void) | null} */
  let domGizmoCleanup = null;
  /** @type {any} */
  let boundCanvasEl = null;

  function isLightTheme() {
    return store.get('theme') === 'light';
  }

  /** @returns {THREE.Plane[]} */
  function getActiveSectionPlanes() {
    if (!isSectionActive) return [];
    if (isDualSectionActive) return [primaryPlane, secondaryPlane];
    return [primaryPlane];
  }

  function applyClippingPlanes() {
    const activePlanes = getActiveSectionPlanes();
    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    if (renderer) {
      // NEVER mutate global renderer.clippingPlanes — keep floor, grid, axes, and measure overlays unclipped!
      renderer.localClippingEnabled = true;
      if (Array.isArray(renderer.clippingPlanes) && renderer.clippingPlanes.length > 0) {
        renderer.clippingPlanes = [];
      }
    }
    const pipeline = typeof ctx.getMaterialPipeline === 'function' ? ctx.getMaterialPipeline() : null;
    if (pipeline && typeof pipeline.setClippingPlanes === 'function') {
      pipeline.setClippingPlanes(activePlanes.length > 0 ? activePlanes.slice() : null);
    }
    const modelGroup = ctx.getModelGroup ? ctx.getModelGroup() : null;
    if (modelGroup) {
      modelGroup.traverse((child) => {
        const mesh = /** @type {any} */ (child);
        if (!isSectionActive && mesh.isMesh && !mesh.userData?.isGhosted) {
          mesh.renderOrder = 0;
        }
        if (!isSectionActive && mesh.name === 'solidworks_edges') {
          mesh.renderOrder = 1;
        }
        // Apply local clipping planes to edge lines (and body meshes when standalone without MaterialPipeline)
        const isEdgeLine = mesh.isLineSegments || mesh.name === 'solidworks_edges';
        if (mesh.material && (isEdgeLine || !pipeline)) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (!m) continue;
            m.clippingPlanes = activePlanes.slice();
            m.needsUpdate = true;
          }
        }
      });
    }
  }

  function updateSecondaryPlane() {
    if (sectionBox.isEmpty()) return;
    const clamped = Number.isFinite(secondarySectionRatio) ? Math.max(0, Math.min(1, secondarySectionRatio)) : 0.5;
    if (customBaseNormal) {
      // Build a guaranteed-orthogonal secondary normal perpendicular to customBaseNormal / primaryPlane.normal
      const pNorm = primaryPlane.normal.lengthSq() > 1e-8 ? primaryPlane.normal : customBaseNormal;
      const ref = Math.abs(pNorm.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      const ortho = new THREE.Vector3().crossVectors(pNorm, ref).normalize();
      if (secondarySectionFlipped) ortho.negate();
      secondaryPlane.normal.copy(ortho);
      const proj = projectBoxOntoDirection(sectionBox, ortho);
      const targetProj = proj.minProj + proj.span * (secondarySectionFlipped ? clamped : (1 - clamped));
      secondaryPlane.constant = -targetProj;
      cachedCutAreaKey = '';
      return;
    }
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
    const min = sectionBox.min;
    const max = sectionBox.max;
    const range = max[secondarySectionAxis] - min[secondarySectionAxis];
    const pos = min[secondarySectionAxis] + range * clamped;
    const normal = new THREE.Vector3();
    if (secondarySectionAxis === 'x') normal.set(secondarySectionFlipped ? 1 : -1, 0, 0);
    else if (secondarySectionAxis === 'y') normal.set(0, secondarySectionFlipped ? 1 : -1, 0);
    else normal.set(0, 0, secondarySectionFlipped ? 1 : -1);
    secondaryPlane.normal.copy(normal);
    secondaryPlane.constant = secondarySectionFlipped ? -pos : pos;
    cachedCutAreaKey = '';
  }

  function syncCapCrossClipUniforms() {
    const capTargets = [];
    if (primaryCapMesh) capTargets.push({ mesh: primaryCapMesh, other: secondaryPlane });
    for (const c of primaryPerBodyCaps) {
      if (c !== primaryCapMesh) capTargets.push({ mesh: c, other: secondaryPlane });
    }
    if (secondaryCapMesh) capTargets.push({ mesh: secondaryCapMesh, other: primaryPlane });
    for (const c of secondaryPerBodyCaps) {
      if (c !== secondaryCapMesh) capTargets.push({ mesh: c, other: primaryPlane });
    }
    for (const item of capTargets) {
      const u = /** @type {THREE.ShaderMaterial} */ (item.mesh.material)?.uniforms;
      if (!u || !u.uUseOtherClip) continue;
      if (isDualSectionActive) {
        u.uUseOtherClip.value = 1.0;
        u.uOtherClipPlane.value.set(item.other.normal.x, item.other.normal.y, item.other.normal.z, item.other.constant);
      } else {
        u.uUseOtherClip.value = 0.0;
      }
    }
    for (const c of sectionStencilGroup.children) {
      const mesh = /** @type {any} */ (c);
      if (mesh?.userData?.stencilPlaneIndex !== undefined && mesh.material?.uniforms?.uClipPlane) {
        const p = mesh.userData.stencilPlaneIndex === 1 ? secondaryPlane : primaryPlane;
        mesh.material.uniforms.uClipPlane.value.set(p.normal.x, p.normal.y, p.normal.z, p.constant);
      }
    }
  }

  function updateSectionGizmos() {
    if (!isSectionActive) return;
    const normal = primaryPlane.normal;
    const center = sectionBox.isEmpty() ? new THREE.Vector3() : sectionBox.getCenter(new THREE.Vector3());
    const dist = normal.dot(center) + primaryPlane.constant;
    const planePos = center.clone().sub(normal.clone().multiplyScalar(dist));
    const lookTarget = planePos.clone().add(normal);

    if (primaryCapMesh) {
      primaryCapMesh.position.copy(planePos);
      primaryCapMesh.lookAt(lookTarget);
      primaryCapMesh.visible = isCappingActive;
      primaryCapMesh.updateMatrixWorld?.(true);
    }
    for (const cap of primaryPerBodyCaps) {
      if (cap === primaryCapMesh) continue;
      cap.position.copy(planePos);
      cap.lookAt(lookTarget);
      cap.visible = isCappingActive;
      cap.updateMatrixWorld?.(true);
    }
    if (primaryHelperMesh) {
      primaryHelperMesh.position.copy(planePos);
      primaryHelperMesh.lookAt(lookTarget);
      primaryHelperMesh.visible = isPlaneHelperActive;
      primaryHelperMesh.updateMatrixWorld?.(true);
    }
    if (gizmoMesh) {
      gizmoMesh.position.copy(planePos);
      gizmoMesh.lookAt(lookTarget);
      gizmoMesh.visible = isPlaneHelperActive;
      gizmoMesh.updateMatrixWorld?.(true);
    }

    if (isDualSectionActive) {
      const sNormal = secondaryPlane.normal;
      const sDist = sNormal.dot(center) + secondaryPlane.constant;
      const sPos = center.clone().sub(sNormal.clone().multiplyScalar(sDist));
      const sLook = sPos.clone().add(sNormal);
      if (secondaryCapMesh) {
        secondaryCapMesh.position.copy(sPos);
        secondaryCapMesh.lookAt(sLook);
        secondaryCapMesh.visible = isCappingActive;
        secondaryCapMesh.updateMatrixWorld?.(true);
      }
      for (const cap of secondaryPerBodyCaps) {
        if (cap === secondaryCapMesh) continue;
        cap.position.copy(sPos);
        cap.lookAt(sLook);
        cap.visible = isCappingActive;
        cap.updateMatrixWorld?.(true);
      }
      if (secondaryHelperMesh) {
        secondaryHelperMesh.position.copy(sPos);
        secondaryHelperMesh.lookAt(sLook);
        secondaryHelperMesh.visible = isPlaneHelperActive;
        secondaryHelperMesh.updateMatrixWorld?.(true);
      }
      if (secondaryGizmoMesh) {
        secondaryGizmoMesh.position.copy(sPos);
        secondaryGizmoMesh.lookAt(sLook);
        secondaryGizmoMesh.visible = isPlaneHelperActive;
        secondaryGizmoMesh.updateMatrixWorld?.(true);
      }
    }
  }

  function updateSectionPlane() {
    if (sectionBox.isEmpty() && !customAnchorPoint) return;
    const clampedVal = Number.isFinite(sectionRatio) ? Math.max(0, Math.min(1, sectionRatio)) : 0.5;

    if (customBaseNormal) {
      const dir = sectionFlipped ? customBaseNormal.clone().negate() : customBaseNormal.clone();
      const tiltRad = (sectionTiltDeg * Math.PI) / 180;
      const tiltAxis = getTiltTangentAxis(Math.abs(dir.y) < 0.9 ? 'y' : 'x');
      const finalNormal = Math.abs(sectionTiltDeg) > 1e-6
        ? rotateVectorAroundAxis(dir, tiltAxis, tiltRad)
        : dir;
      primaryPlane.normal.copy(finalNormal);
      if (customAnchorPoint) {
        primaryPlane.constant = -finalNormal.dot(customAnchorPoint);
      } else if (!sectionBox.isEmpty()) {
        const proj = projectBoxOntoDirection(sectionBox, finalNormal);
        const targetProj = proj.minProj + proj.span * (sectionFlipped ? clampedVal : (1 - clampedVal));
        primaryPlane.constant = -targetProj;
      }
    } else {
      const min = sectionBox.min;
      const max = sectionBox.max;
      const center = sectionBox.getCenter(new THREE.Vector3());
      const baseNormal = new THREE.Vector3();
      const pivotPoint = center.clone();
      let pos = 0;

      if (sectionAxis === 'x') {
        pos = min.x + (max.x - min.x) * clampedVal;
        pivotPoint.x = pos;
        baseNormal.set(sectionFlipped ? 1 : -1, 0, 0);
      } else if (sectionAxis === 'y') {
        pos = min.y + (max.y - min.y) * clampedVal;
        pivotPoint.y = pos;
        baseNormal.set(0, sectionFlipped ? 1 : -1, 0);
      } else {
        pos = min.z + (max.z - min.z) * clampedVal;
        pivotPoint.z = pos;
        baseNormal.set(0, 0, sectionFlipped ? 1 : -1);
      }

      const tiltRad = (sectionTiltDeg * Math.PI) / 180;
      const tiltAxis = getTiltTangentAxis(sectionAxis);
      const finalNormal = rotateVectorAroundAxis(baseNormal, tiltAxis, tiltRad);

      primaryPlane.normal.copy(finalNormal);
      if (Math.abs(sectionTiltDeg) < 1e-6) {
        primaryPlane.constant = sectionFlipped ? -pos : pos;
      } else {
        const proj = projectBoxOntoDirection(sectionBox, finalNormal);
        const targetProj = proj.minProj + proj.span * (sectionFlipped ? clampedVal : (1 - clampedVal));
        primaryPlane.constant = -targetProj;
      }
    }

    if (isDualSectionActive) {
      updateSecondaryPlane();
    }

    cachedCutAreaKey = '';
    syncCapCrossClipUniforms();
    updateSectionGizmos();
    updateSectionAreaReadout();

    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
  }

  /**
   * @param {any} palette
   * @param {boolean} isSecondary
   * @returns {PlaneVisualBundle}
   */
  function createPlaneVisualBundle(palette, isSecondary) {
    const glassIdleColor = isSecondary ? palette.secondaryGlassIdleColor : palette.glassIdleColor;
    const glassIdleOpacity = isSecondary ? palette.secondaryGlassIdleOpacity : palette.glassIdleOpacity;
    const glassHoverColor = isSecondary ? palette.secondaryGlassHoverColor : palette.glassHoverColor;
    const glassHoverOpacity = isSecondary ? palette.secondaryGlassHoverOpacity : palette.glassHoverOpacity;
    const borderIdleColor = isSecondary ? palette.secondaryBorderIdleColor : palette.borderIdleColor;
    const borderIdleOpacity = isSecondary ? palette.secondaryBorderIdleOpacity : palette.borderIdleOpacity;
    const borderHoverColor = isSecondary ? palette.secondaryBorderHoverColor : palette.borderHoverColor;
    const borderHoverOpacity = isSecondary ? palette.secondaryBorderHoverOpacity : palette.borderHoverOpacity;
    const handleNormalColor = isSecondary ? palette.secondaryHandleNormalColor : palette.handleNormalColor;
    const handleHoverColor = isSecondary ? palette.secondaryHandleHoverColor : palette.handleHoverColor;
    const accentNormalColor = isSecondary ? palette.secondaryHandleAccentColor : palette.handleAccentColor;
    const accentHoverColor = isSecondary ? palette.secondaryHandleAccentHoverColor : palette.handleAccentHoverColor;

    return {
      glassIdle: createUnclippedGlassMaterial(glassIdleColor, glassIdleOpacity),
      glassHover: createUnclippedGlassMaterial(glassHoverColor, glassHoverOpacity),
      borderIdle: new THREE.LineBasicMaterial({ color: borderIdleColor, transparent: true, opacity: borderIdleOpacity, depthWrite: false }),
      borderHover: new THREE.LineBasicMaterial({ color: borderHoverColor, transparent: true, opacity: borderHoverOpacity, depthWrite: false }),
      handleNormal: createUnclippedSolidMaterial(handleNormalColor, 0.98),
      handleHover: createUnclippedSolidMaterial(handleHoverColor, 1.0),
      accentNormal: createUnclippedSolidMaterial(accentNormalColor, 0.98),
      accentHover: createUnclippedSolidMaterial(accentHoverColor, 1.0),
      handleBorderNormal: new THREE.LineBasicMaterial({ color: accentNormalColor, transparent: true, opacity: 0.98, depthTest: false, depthWrite: false }),
      handleBorderHover: new THREE.LineBasicMaterial({ color: accentHoverColor, transparent: true, opacity: 1.0, depthTest: false, depthWrite: false })
    };
  }

  /**
   * @param {PlaneVisualBundle | null} bundle
   * @param {(m: any) => void} safeDispose
   */
  function disposeVisualBundle(bundle, safeDispose) {
    if (!bundle) return;
    Object.values(bundle).forEach(safeDispose);
  }

  function disposeSectionGroup() {
    const disposed = new Set();
    const safeDispose = (m) => {
      if (!m || disposed.has(m)) return;
      disposed.add(m);
      if (typeof m.dispose === 'function') m.dispose();
    };

    const bodies = ctx.getModelBodies ? ctx.getModelBodies() : (store.get('modelBodies') || []);
    sectionStencilGroup.traverse((child) => {
      const c = /** @type {any} */ (child);
      if (c.geometry && !c.userData?.sharedBodyGeometry) {
        const isShared = bodies.some((b) => b.mesh && b.mesh.geometry === c.geometry);
        if (!isShared && typeof c.geometry.dispose === 'function') c.geometry.dispose();
      }
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach(safeDispose);
        else safeDispose(c.material);
      }
    });
    sectionStencilGroup.clear();

    // Per-plane visual bundles (primaryVisuals & secondaryVisuals replace shared gizmoMatNormal / gizmoMatHover)
    disposeVisualBundle(primaryVisuals, safeDispose);
    disposeVisualBundle(secondaryVisuals, safeDispose);
    primaryVisuals = null;
    secondaryVisuals = null;

    primaryCapMesh = null;
    secondaryCapMesh = null;
    primaryPerBodyCaps = [];
    secondaryPerBodyCaps = [];
    primaryHelperMesh = null;
    secondaryHelperMesh = null;
    gizmoMesh = null;
    secondaryGizmoMesh = null;
    activeDragPlane = 'primary';
    dragState = null;
    isDraggingGizmo = false;
    isGizmoHovered = false;
    hoveredPlaneRole = null;
    if (boundCanvasEl && boundCanvasEl.style) {
      boundCanvasEl.style.cursor = '';
    }
  }

  /**
   * @param {THREE.Vector3} boxSize
   * @param {{ width: number, height: number }} dims
   * @param {boolean} [isSecondary=false]
   * @param {PlaneVisualBundle | null} [visuals=null]
   */
  function createGizmo(boxSize, dims, isSecondary = false, visuals = null) {
    const w = dims.width;
    const h = dims.height;
    const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);
    const pillW = Math.max(w * 0.24, maxDim * 0.20, 14);
    const pillH = Math.max(maxDim * 0.052, 4.0);
    const pillD = Math.max(maxDim * 0.036, 2.8);
    const handleY = h * 0.5 + pillH * 0.65;
    const planeRole = isSecondary ? 'secondary' : 'primary';

    const palette = isLightTheme() ? SECTION_THEME_PALETTES.light : SECTION_THEME_PALETTES.dark;
    const bundle = visuals || createPlaneVisualBundle(palette, isSecondary);

    const gizmo = new THREE.Group();
    gizmo.name = isSecondary ? 'sectionSecondaryManipulatorGizmo' : 'sectionManipulatorGizmo';
    gizmo.userData = {
      manipulatorType: 'precision_edge_frame',
      handleOffsetY: handleY,
      frameWidth: w,
      frameHeight: h,
      planeRole
    };

    const handleGeom = new THREE.BoxGeometry(pillW, pillH, pillD);
    handleGeom.translate(0, handleY, 0);
    const handleMesh = new THREE.Mesh(handleGeom, bundle.handleNormal);
    handleMesh.name = isSecondary ? 'sectionSecondaryEdgeSliderHandle' : 'sectionEdgeSliderHandle';
    handleMesh.userData = { role: 'handle_body', planeRole };
    handleMesh.renderOrder = 11;
    gizmo.add(handleMesh);

    const accentFrameGeom = new THREE.EdgesGeometry(handleGeom);
    const accentFrame = new THREE.LineSegments(accentFrameGeom, bundle.handleBorderNormal);
    accentFrame.name = 'sectionHandleAccentFrame';
    accentFrame.userData = { role: 'handle_accent', planeRole };
    accentFrame.renderOrder = 12;
    gizmo.add(accentFrame);

    // 3-bar grip chevron (depthTest: false, renderOrder: 12) for crisp Dark & Light contrast
    const barW = Math.max(pillW * 0.065, 1.0);
    const barH = Math.max(pillH * 0.54, 1.8);
    const barD = pillD * 1.18;
    const barOffsets = [-pillW * 0.14, 0, pillW * 0.14];
    for (let bi = 0; bi < barOffsets.length; bi++) {
      const barGeom = new THREE.BoxGeometry(barW, barH, barD);
      barGeom.translate(barOffsets[bi], handleY, 0);
      const barMesh = new THREE.Mesh(barGeom, bundle.accentNormal);
      barMesh.name = bi === 1 ? 'sectionHandleChevron' : `sectionHandleChevronBar_${bi}`;
      barMesh.userData = { role: 'handle_chevron', planeRole };
      barMesh.renderOrder = 12;
      gizmo.add(barMesh);
    }

    const proxyGeom = new THREE.BoxGeometry(
      Math.max(w * 0.92, pillW * 2.4),
      Math.max(pillH * 3.4, maxDim * 0.14),
      Math.max(pillD * 3.0, maxDim * 0.16)
    );
    proxyGeom.translate(0, handleY, 0);
    const proxyMesh = new THREE.Mesh(
      proxyGeom,
      new THREE.MeshBasicMaterial({ visible: false, depthTest: false, depthWrite: false })
    );
    proxyMesh.name = 'sectionEdgeHandleHitProxy';
    proxyMesh.userData = { role: 'hit_proxy', isHitProxy: true, planeRole };
    gizmo.add(proxyMesh);

    gizmo.renderOrder = 10;
    return gizmo;
  }

  /**
   * Add isolated back/front stencil pass meshes for a single section plane with its dedicated bitMask.
   * @param {THREE.Plane} plane
   * @param {0 | 1} planeIndex
   * @param {number} bitMask
   * @param {number} baseOrder
   */
  function addStencilPassForPlane(plane, planeIndex, bitMask, baseOrder) {
    const bodies = ctx.getModelBodies ? ctx.getModelBodies() : (store.get('modelBodies') || []);
    for (const b of bodies) {
      if (!b || !b.mesh || !b.mesh.geometry || !b.mesh.visible) continue;
      const edgeLines = b.edgeLines || b.edgeMesh || b.mesh.userData?.edgeLines || null;

      if (isBodyGhostedOrTransparent(b)) {
        b.mesh.renderOrder = b.isGhosted ? 10 : 2;
        if (edgeLines) edgeLines.renderOrder = 3;
        continue;
      }

      const matBack = createSectionStencilPassMaterial(plane, THREE.BackSide, THREE.IncrementWrapStencilOp, bitMask, isDualSectionActive);
      const meshBack = new THREE.Mesh(b.mesh.geometry, matBack);
      meshBack.userData = { sharedBodyGeometry: true, sourceMesh: b.mesh, sourceBodyId: b.id, stencilPlaneIndex: planeIndex, stencilBitMask: bitMask };
      meshBack.position.copy(b.mesh.position);
      meshBack.rotation.copy(b.mesh.rotation);
      meshBack.scale.copy(b.mesh.scale);
      meshBack.renderOrder = baseOrder;
      sectionStencilGroup.add(meshBack);

      const matFront = createSectionStencilPassMaterial(plane, THREE.FrontSide, THREE.DecrementWrapStencilOp, bitMask, isDualSectionActive);
      const meshFront = new THREE.Mesh(b.mesh.geometry, matFront);
      meshFront.userData = { sharedBodyGeometry: true, sourceMesh: b.mesh, sourceBodyId: b.id, stencilPlaneIndex: planeIndex, stencilBitMask: bitMask };
      meshFront.position.copy(b.mesh.position);
      meshFront.rotation.copy(b.mesh.rotation);
      meshFront.scale.copy(b.mesh.scale);
      meshFront.renderOrder = baseOrder;
      sectionStencilGroup.add(meshFront);

      b.mesh.renderOrder = 2;
      if (edgeLines) edgeLines.renderOrder = 3;
    }
  }

  /**
   * Resolve a body's display color for per-body stencil capping.
   * @param {any} body
   * @param {number} idx
   * @returns {THREE.Color}
   */
  function resolveBodyCapColor(body, idx) {
    if (body && body.customColor) {
      return new THREE.Color(body.customColor);
    }
    if (body && body.data && Array.isArray(body.data.color) && body.data.color.length >= 3) {
      return new THREE.Color().setRGB(body.data.color[0], body.data.color[1], body.data.color[2], THREE.SRGBColorSpace);
    }
    if (body && body.mesh && body.mesh.userData && body.mesh.userData.originalColor instanceof THREE.Color) {
      return body.mesh.userData.originalColor.clone();
    }
    if (body && body.mesh && body.mesh.material && !Array.isArray(body.mesh.material) && body.mesh.material.color instanceof THREE.Color && !body.mesh.material.vertexColors) {
      return body.mesh.material.color.clone();
    }
    return new THREE.Color(PER_BODY_CAP_FALLBACK_HEX[idx % PER_BODY_CAP_FALLBACK_HEX.length]);
  }

  /**
   * Build per-body sequential stencil + solid cap passes so each body gets its own color
   * while reusing the same bitMask (cap quad resets stencil bitMask to 0 via ReplaceStencilOp).
   */
  function addPerBodyStencilAndCaps(plane, otherPlane, planeIndex, bitMask, baseOrder, sharedCapGeom, isLight, outCapMeshes) {
    const bodies = ctx.getModelBodies ? ctx.getModelBodies() : (store.get('modelBodies') || []);
    let idx = 0;
    for (const b of bodies) {
      if (!b || !b.mesh || !b.mesh.geometry || !b.mesh.visible) continue;
      const edgeLines = b.edgeLines || b.edgeMesh || b.mesh.userData?.edgeLines || null;

      if (isBodyGhostedOrTransparent(b)) {
        b.mesh.renderOrder = b.isGhosted ? 10 : 2;
        if (edgeLines) edgeLines.renderOrder = 3;
        continue;
      }

      const order = baseOrder + idx * 0.001;
      const matBack = createSectionStencilPassMaterial(plane, THREE.BackSide, THREE.IncrementWrapStencilOp, bitMask, isDualSectionActive);
      const meshBack = new THREE.Mesh(b.mesh.geometry, matBack);
      meshBack.userData = { sharedBodyGeometry: true, sourceMesh: b.mesh, sourceBodyId: b.id, stencilPlaneIndex: planeIndex, stencilBitMask: bitMask };
      meshBack.position.copy(b.mesh.position);
      meshBack.rotation.copy(b.mesh.rotation);
      meshBack.scale.copy(b.mesh.scale);
      meshBack.renderOrder = order;
      sectionStencilGroup.add(meshBack);

      const matFront = createSectionStencilPassMaterial(plane, THREE.FrontSide, THREE.DecrementWrapStencilOp, bitMask, isDualSectionActive);
      const meshFront = new THREE.Mesh(b.mesh.geometry, matFront);
      meshFront.userData = { sharedBodyGeometry: true, sourceMesh: b.mesh, sourceBodyId: b.id, stencilPlaneIndex: planeIndex, stencilBitMask: bitMask };
      meshFront.position.copy(b.mesh.position);
      meshFront.rotation.copy(b.mesh.rotation);
      meshFront.scale.copy(b.mesh.scale);
      meshFront.renderOrder = order;
      sectionStencilGroup.add(meshFront);

      const bodyColor = resolveBodyCapColor(b, idx);
      const capMat = createSectionSolidCapMaterial(bodyColor, otherPlane, bitMask, isLight);
      capMat.userData.bodyCapColor = '#' + bodyColor.getHexString();
      const capMesh = new THREE.Mesh(sharedCapGeom, capMat);
      capMesh.name = `sectionCapMeshPerBody_${planeIndex}_${b.id ?? idx}`;
      capMesh.userData = { isPerBodyCap: true, bodyId: b.id, sharedCapGeometry: true };
      capMesh.renderOrder = order + 0.0005;
      sectionStencilGroup.add(capMesh);
      outCapMeshes.push(capMesh);

      b.mesh.renderOrder = 2;
      if (edgeLines) edgeLines.renderOrder = 3;
      idx++;
    }
  }

  function rebuildSectionStencilMeshes() {
    disposeSectionGroup();
    isDraggingGizmo = false;
    if (!isSectionActive) return;

    const boxSize = sectionBox.isEmpty() ? new THREE.Vector3(100, 100, 100) : sectionBox.getSize(new THREE.Vector3());
    const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);
    const light = isLightTheme();
    const palette = light ? SECTION_THEME_PALETTES.light : SECTION_THEME_PALETTES.dark;

    if (isCappingActive) {
      if (capStyle === 'per_body') {
        const sharedCapGeom = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
        addPerBodyStencilAndCaps(
          primaryPlane,
          isDualSectionActive ? secondaryPlane : null,
          0,
          STENCIL_MASK_PRIMARY,
          1.0,
          sharedCapGeom,
          light,
          primaryPerBodyCaps
        );
        primaryCapMesh = primaryPerBodyCaps[0] || null;
        if (!primaryCapMesh) sharedCapGeom.dispose();

        if (isDualSectionActive) {
          const sharedCapGeom2 = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
          addPerBodyStencilAndCaps(
            secondaryPlane,
            primaryPlane,
            1,
            STENCIL_MASK_SECONDARY,
            2.5,
            sharedCapGeom2,
            light,
            secondaryPerBodyCaps
          );
          secondaryCapMesh = secondaryPerBodyCaps[0] || null;
          if (!secondaryCapMesh) sharedCapGeom2.dispose();
        }
      } else {
        // Primary stencil pass isolated to hardware bitmask 0x01
        addStencilPassForPlane(primaryPlane, 0, STENCIL_MASK_PRIMARY, 1.0);
        const capGeom = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
        const capMat = capStyle === 'solid'
          ? createSectionSolidCapMaterial(palette.hatchBaseColor, isDualSectionActive ? secondaryPlane : null, STENCIL_MASK_PRIMARY, light)
          : createSectionHatchCapMaterial(maxDim, isDualSectionActive ? secondaryPlane : null, STENCIL_MASK_PRIMARY, light);
        primaryCapMesh = new THREE.Mesh(capGeom, capMat);
        primaryCapMesh.name = 'sectionCapMeshPrimary';
        primaryCapMesh.renderOrder = 1.1;
        sectionStencilGroup.add(primaryCapMesh);

        // Secondary Quarter-Cut stencil pass isolated to hardware bitmask 0x02 (never bleeds into 0x01!)
        if (isDualSectionActive) {
          addStencilPassForPlane(secondaryPlane, 1, STENCIL_MASK_SECONDARY, 1.2);
          const capGeom2 = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
          const capMat2 = capStyle === 'solid'
            ? createSectionSolidCapMaterial(palette.hatchBaseColor, primaryPlane, STENCIL_MASK_SECONDARY, light)
            : createSectionHatchCapMaterial(maxDim, primaryPlane, STENCIL_MASK_SECONDARY, light);
          secondaryCapMesh = new THREE.Mesh(capGeom2, capMat2);
          secondaryCapMesh.name = 'sectionCapMeshSecondary';
          secondaryCapMesh.renderOrder = 1.3;
          sectionStencilGroup.add(secondaryCapMesh);
        }
      }
    }

    if (isPlaneHelperActive) {
      const dims = customBaseNormal
        ? { width: Math.max(boxSize.x, boxSize.y, boxSize.z, 24) * 1.28, height: Math.max(boxSize.x, boxSize.y, boxSize.z, 24) * 1.28 }
        : computeFrameDimensions(boxSize, sectionAxis);
      const helperGeom = new THREE.PlaneGeometry(dims.width, dims.height);

      primaryVisuals = createPlaneVisualBundle(palette, false);
      primaryHelperMesh = new THREE.Mesh(helperGeom, primaryVisuals.glassIdle);
      primaryHelperMesh.name = 'sectionPrecisionGlassPlane';
      primaryHelperMesh.userData = { role: 'glass_plane', planeRole: 'primary', isViewportHelper: true };

      const edgeGeom = new THREE.EdgesGeometry(helperGeom);
      const edgeLine = new THREE.LineSegments(edgeGeom, primaryVisuals.borderIdle);
      edgeLine.name = 'sectionPrecisionFrameBorder';
      edgeLine.userData = { role: 'frame_border', planeRole: 'primary', isViewportHelper: true };
      primaryHelperMesh.add(edgeLine);
      primaryHelperMesh.renderOrder = 4;
      sectionStencilGroup.add(primaryHelperMesh);

      gizmoMesh = createGizmo(boxSize, dims, false, primaryVisuals);
      gizmoMesh.userData = { ...(gizmoMesh.userData || {}), isViewportHelper: true };
      sectionStencilGroup.add(gizmoMesh);

      if (isDualSectionActive) {
        const secDims = computeFrameDimensions(boxSize, secondarySectionAxis);
        const secHelperGeom = new THREE.PlaneGeometry(secDims.width, secDims.height);
        secondaryVisuals = createPlaneVisualBundle(palette, true);
        secondaryHelperMesh = new THREE.Mesh(secHelperGeom, secondaryVisuals.glassIdle);
        secondaryHelperMesh.name = 'sectionSecondaryGlassPlane';
        secondaryHelperMesh.userData = { role: 'glass_plane', planeRole: 'secondary', isViewportHelper: true };
        const secEdgeLine = new THREE.LineSegments(
          new THREE.EdgesGeometry(secHelperGeom),
          secondaryVisuals.borderIdle
        );
        secEdgeLine.name = 'sectionSecondaryFrameBorder';
        secEdgeLine.userData = { role: 'frame_border', planeRole: 'secondary', isViewportHelper: true };
        secondaryHelperMesh.add(secEdgeLine);
        secondaryHelperMesh.renderOrder = 4;
        sectionStencilGroup.add(secondaryHelperMesh);

        secondaryGizmoMesh = createGizmo(boxSize, secDims, true, secondaryVisuals);
        secondaryGizmoMesh.userData = { ...(secondaryGizmoMesh.userData || {}), isViewportHelper: true };
        sectionStencilGroup.add(secondaryGizmoMesh);
      }
    }

    sectionStencilGroup.userData = { ...(sectionStencilGroup.userData || {}), isViewportHelper: true };
    const activeDm = String(store.get('displayMode') || 'shaded_edges').toLowerCase();
    sectionStencilGroup.visible = isSectionActive && activeDm !== 'wireframe' && activeDm !== 'hlr' && activeDm !== 'xray_all';
    syncCapCrossClipUniforms();
    updateSectionGizmos();
    requestRender(2);
  }

  function syncSectionStencilTransforms() {
    if (!isSectionActive) return;
    cachedCutAreaKey = '';
    for (const child of sectionStencilGroup.children) {
      const src = child.userData?.sourceMesh;
      if (src) {
        child.position.copy(src.position);
        child.rotation.copy(src.rotation);
        child.scale.copy(src.scale);
        child.updateMatrixWorld(true);
      }
    }
    updateSectionAreaReadout();
    requestRender(2);
  }

  /**
   * @param {THREE.Vector3} slideDir
   * @param {THREE.Vector3} camDir
   */
  function computeDragPlaneNormal(slideDir, camDir) {
    const n = new THREE.Vector3().crossVectors(slideDir, camDir).cross(slideDir);
    if (n.lengthSq() < 1e-8) {
      return camDir.clone().negate().normalize();
    }
    return n.normalize();
  }

  /**
   * Record initial grab hit projection & starting ratio on pointerdown so dragging anywhere
   * on a glass plane or handle tracks 1:1 with zero initial jump.
   * @param {'primary' | 'secondary'} planeRole
   * @param {THREE.Raycaster} raycaster
   * @param {THREE.Vector3 | null | undefined} hitPoint
   */
  function initDragGrabState(planeRole, raycaster, hitPoint) {
    if (!isSectionActive || sectionBox.isEmpty() || !raycaster) {
      dragState = null;
      return null;
    }
    const camera = ctx.getCamera ? ctx.getCamera() : null;
    if (!camera) {
      dragState = null;
      return null;
    }

    const isSecondary = planeRole === 'secondary' && isDualSectionActive;
    const planeKey = isSecondary ? 'secondary' : 'primary';
    const activePlane = isSecondary ? secondaryPlane : primaryPlane;
    const activeGizmo = isSecondary ? secondaryGizmoMesh : gizmoMesh;
    const center = sectionBox.getCenter(new THREE.Vector3());
    const slideDir = activePlane.normal.clone().normalize();
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    const dragPlaneNormal = computeDragPlaneNormal(slideDir, camDir);
    const anchor = hitPoint ? hitPoint.clone() : (activeGizmo ? activeGizmo.position.clone() : center.clone());
    const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(dragPlaneNormal, anchor);
    const startHit = new THREE.Vector3();
    const intersected = raycaster.ray.intersectPlane(dragPlane, startHit);
    const startPoint = intersected ? startHit : anchor;

    dragState = {
      planeRole: planeKey,
      slideDir: slideDir.clone(),
      dragPlane,
      startHitProj: startPoint.dot(slideDir),
      startRatio: isSecondary ? secondarySectionRatio : sectionRatio
    };
    return dragState;
  }

  /**
   * Project gizmo/plane ray drags cleanly along slideDir (tilted or orthogonal plane normal).
   * Uses smooth relative grab-offset delta when initiated by pointerdown, and preserves
   * direct-call absolute projection when invoked standalone in unit tests.
   * @param {THREE.Raycaster} raycaster
   * @param {'primary' | 'secondary'} [targetPlane]
   */
  function dragSectionGizmoWithRay(raycaster, targetPlane) {
    if (!isSectionActive || sectionBox.isEmpty() || !raycaster) return null;
    const camera = ctx.getCamera ? ctx.getCamera() : null;
    if (!camera) return null;

    const planeKey = targetPlane || activeDragPlane || 'primary';
    const isSecondary = planeKey === 'secondary' && isDualSectionActive;
    const activePlane = isSecondary ? secondaryPlane : primaryPlane;
    const activeGizmo = isSecondary ? secondaryGizmoMesh : gizmoMesh;

    const useRelativeGrab = Boolean(dragState && dragState.planeRole === planeKey);
    const slideDir = useRelativeGrab ? dragState.slideDir.clone() : activePlane.normal.clone().normalize();
    const hitPoint = new THREE.Vector3();

    if (useRelativeGrab && dragState) {
      if (!raycaster.ray.intersectPlane(dragState.dragPlane, hitPoint)) return null;
    } else {
      const center = sectionBox.getCenter(new THREE.Vector3());
      const camDir = camera.getWorldDirection(new THREE.Vector3());
      const dragPlaneNormal = computeDragPlaneNormal(slideDir, camDir);
      const planePos = activeGizmo ? activeGizmo.position : center;
      const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(dragPlaneNormal, planePos);
      if (!raycaster.ray.intersectPlane(dragPlane, hitPoint)) return null;
    }

    const { minProj, span } = projectBoxOntoDirection(sectionBox, slideDir);
    if (span <= 1e-4) return null;

    const hitProj = hitPoint.dot(slideDir);
    let nextRatio;

    if (useRelativeGrab && dragState) {
      const deltaProj = hitProj - dragState.startHitProj;
      const deltaNorm = deltaProj / span;
      const flipped = isSecondary ? secondarySectionFlipped : sectionFlipped;
      nextRatio = Math.max(0, Math.min(1, dragState.startRatio + (flipped ? deltaNorm : -deltaNorm)));
    } else {
      let normAlongDir = (hitProj - minProj) / span;
      normAlongDir = Math.max(0, Math.min(1, normAlongDir));
      const flipped = isSecondary ? secondarySectionFlipped : sectionFlipped;
      nextRatio = flipped ? normAlongDir : (1 - normAlongDir);
    }

    if (isSecondary) {
      setSecondaryOffset(nextRatio);
      return { plane: 'secondary', ratio: secondarySectionRatio, hitPoint: hitPoint.clone(), slideDir: slideDir.clone() };
    }

    customAnchorPoint = null;
    sectionRatio = nextRatio;
    updateSectionPlane();
    return { plane: 'primary', ratio: sectionRatio, hitPoint: hitPoint.clone(), slideDir: slideDir.clone() };
  }

  /** @param {boolean} [enable] */
  function toggleSectionView(enable) {
    isSectionActive = enable !== undefined ? Boolean(enable) : !isSectionActive;
    cachedCutAreaKey = '';
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
    } else {
      disposeSectionGroup();
      isDraggingGizmo = false;
      isGizmoHovered = false;
      const controls = ctx.getControls ? ctx.getControls() : null;
      if (controls) controls.enabled = true;
    }
    applyClippingPlanes();
    store.set('isSectionActive', isSectionActive, { silent: true });
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(3);
    return isSectionActive;
  }

  /**
   * Toggle Dual-Plane Quarter Cut. If enable === true while section mode is inactive,
   * activates section mode AND fully configures dual planes, stencil bitmasks, and emits sectionChanged.
   * @param {boolean} [enable]
   * @param {'x' | 'y' | 'z'} [secAxis]
   */
  function toggleDualSectionPlane(enable, secAxis) {
    const nextState = typeof enable === 'boolean' ? enable : !isDualSectionActive;
    isDualSectionActive = nextState;
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secAxis || secondarySectionAxis);
    cachedCutAreaKey = '';

    if (isDualSectionActive && !isSectionActive) {
      // Activate section mode first, then ensure dual planes & stencils are built cleanly
      isSectionActive = true;
      store.set('isSectionActive', true, { silent: true });
    }

    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
    }
    applyClippingPlanes();
    syncDomFromState();

    const state = getState();
    store.emit('sectionChanged', state);
    requestRender(3);
    return state;
  }

  /** @param {number} ratio  [0..1] or [0..100] */
  function setPrimaryOffset(ratio) {
    const n = Number(ratio);
    if (!Number.isFinite(n)) return sectionRatio;
    customAnchorPoint = null;
    sectionRatio = Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
    if (isSectionActive) updateSectionPlane();
    return sectionRatio;
  }

  /**
   * Set normalized primary section offset ratio (0..1 or 0..100) and emit sectionChanged.
   * @param {number} ratio
   */
  function setOffsetRatio(ratio) {
    const next = setPrimaryOffset(ratio);
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return next;
  }

  /**
   * Nudge primary section plane along its active normal/axis by `deltaMm`.
   * @param {number} deltaMm
   * @returns {number} updated offset in mm from box center
   */
  function nudgeOffsetMm(deltaMm) {
    const delta = Number(deltaMm);
    if (!Number.isFinite(delta) || sectionBox.isEmpty()) return getCurrentOffsetMm();
    let span = 0;
    if (customBaseNormal || Math.abs(sectionTiltDeg) > 1e-6) {
      span = projectBoxOntoDirection(sectionBox, primaryPlane.normal).span;
    } else {
      span = sectionBox.max[sectionAxis] - sectionBox.min[sectionAxis];
    }
    if (span <= 1e-6) return getCurrentOffsetMm();
    customAnchorPoint = null;
    sectionRatio = Math.max(0, Math.min(1, sectionRatio + delta / span));
    if (isSectionActive) updateSectionPlane();
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return getCurrentOffsetMm();
  }

  /**
   * Align the primary section plane parallel to a clicked face's world normal at `hitPoint`.
   * @param {THREE.Vector3 | readonly number[]} worldNormal
   * @param {THREE.Vector3 | readonly number[] | null} [hitPoint]
   */
  function alignToFace(worldNormal, hitPoint = null) {
    const n = worldNormal instanceof THREE.Vector3
      ? worldNormal.clone()
      : (Array.isArray(worldNormal)
        ? new THREE.Vector3(Number(worldNormal[0]) || 0, Number(worldNormal[1]) || 0, Number(worldNormal[2]) || 0)
        : new THREE.Vector3(0, 1, 0));
    if (n.lengthSq() < 1e-10) return null;
    n.normalize();

    const anchor = hitPoint instanceof THREE.Vector3
      ? hitPoint.clone()
      : (Array.isArray(hitPoint)
        ? new THREE.Vector3(Number(hitPoint[0]) || 0, Number(hitPoint[1]) || 0, Number(hitPoint[2]) || 0)
        : (sectionBox.isEmpty() ? new THREE.Vector3() : sectionBox.getCenter(new THREE.Vector3())));

    customBaseNormal = n.clone().negate().normalize();
    customAnchorPoint = anchor.clone();
    sectionFlipped = false;
    sectionTiltDeg = 0;

    if (!sectionBox.isEmpty()) {
      const proj = projectBoxOntoDirection(sectionBox, customBaseNormal);
      if (proj.span > 1e-6) {
        const hitProj = anchor.dot(customBaseNormal);
        sectionRatio = Math.max(0, Math.min(1, 1 - (hitProj - proj.minProj) / proj.span));
      }
    }

    const wasActive = isSectionActive;
    isSectionActive = true;
    store.set('isSectionActive', true, { silent: true });
    updateSectionPlane();
    if (!wasActive) {
      rebuildSectionStencilMeshes();
    } else {
      syncCapCrossClipUniforms();
      updateSectionGizmos();
    }
    applyClippingPlanes();
    syncDomFromState();
    const state = getState();
    store.emit('sectionChanged', state);
    requestRender(3);
    return {
      normal: primaryPlane.normal.clone(),
      constant: primaryPlane.constant,
      ratio: sectionRatio,
      cutAreaMm2: state.cutAreaMm2
    };
  }

  /**
   * Set section cap visual style ('hatch' | 'solid' | 'per_body').
   * @param {'hatch' | 'solid' | 'per_body'} style
   */
  function setCapStyle(style) {
    const normalized = String(style || 'hatch').toLowerCase();
    capStyle = SECTION_CAP_STYLES.includes(/** @type {any} */ (normalized))
      ? /** @type {'hatch' | 'solid' | 'per_body'} */ (normalized)
      : 'hatch';
    if (isSectionActive) {
      rebuildSectionStencilMeshes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(2);
    return capStyle;
  }

  /**
   * Compute cross-sectional cut area in mm^2 on `cutPlane`, optionally clipped to the kept
   * half-space `clipPlane.distanceToPoint(p) >= -1e-6`.
   * Placing `originRef` on `cutPlane ∩ clipPlane` makes Stokes contributions along any missing
   * closing chord on the intersection line vanish identically.
   * @param {THREE.Mesh[]} meshes
   * @param {THREE.Plane} cutPlane
   * @param {THREE.Plane | null} [clipPlane]
   * @returns {number}
   */
  function computePlaneCutAreaMm2(meshes, cutPlane, clipPlane = null) {
    const n = cutPlane.normal;
    const c = cutPlane.constant;

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const triN = new THREE.Vector3();
    const edgeDir = new THREE.Vector3();
    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    const pClip = new THREE.Vector3();
    const segVec = new THREE.Vector3();
    const relA = new THREE.Vector3();
    const relB = new THREE.Vector3();
    const crossAB = new THREE.Vector3();
    const originRef = new THREE.Vector3();

    let fixedOriginOnClipLine = false;
    if (clipPlane) {
      const n2 = clipPlane.normal;
      const c2 = clipPlane.constant;
      const dot12 = n.dot(n2);
      const denom = 1 - dot12 * dot12;
      if (denom > 1e-8) {
        const a = (-c + c2 * dot12) / denom;
        const b = (-c2 + c * dot12) / denom;
        originRef.set(
          a * n.x + b * n2.x,
          a * n.y + b * n2.y,
          a * n.z + b * n2.z
        );
        if (!sectionBox.isEmpty()) {
          const lineDir = new THREE.Vector3().crossVectors(n, n2).normalize();
          const boxCenter = sectionBox.getCenter(new THREE.Vector3());
          const proj = boxCenter.sub(originRef).dot(lineDir);
          originRef.addScaledVector(lineDir, proj);
        }
        fixedOriginOnClipLine = true;
      }
    }

    const CLIP_EPS = 1e-6;
    const perturbDist = (/** @type {number} */ d) => (Math.abs(d) < 1e-7 ? 1e-7 : d);
    const interpEdge = (
      /** @type {THREE.Vector3} */ va,
      /** @type {number} */ da,
      /** @type {THREE.Vector3} */ vb,
      /** @type {number} */ db,
      /** @type {THREE.Vector3} */ out
    ) => {
      const t = da / (da - db);
      out.copy(va).lerp(vb, t);
    };

    let totalArea = 0;

    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const mesh = meshes[mIdx];
      mesh.updateMatrixWorld?.(true);
      const geom = mesh.geometry;
      const posAttr = geom.attributes && geom.attributes.position;
      if (!posAttr || posAttr.count < 3) continue;
      const idxAttr = geom.index;
      const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
      const matWorld = mesh.matrixWorld;

      let signedArea = 0;
      let hasRef = fixedOriginOnClipLine;

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = idxAttr ? idxAttr.getX(base) : base;
        const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
        const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;

        v0.fromBufferAttribute(posAttr, i0).applyMatrix4(matWorld);
        v1.fromBufferAttribute(posAttr, i1).applyMatrix4(matWorld);
        v2.fromBufferAttribute(posAttr, i2).applyMatrix4(matWorld);

        const d0 = perturbDist(n.dot(v0) + c);
        const d1 = perturbDist(n.dot(v1) + c);
        const d2 = perturbDist(n.dot(v2) + c);

        const s0 = d0 > 0;
        const s1 = d1 > 0;
        const s2 = d2 > 0;
        if (s0 === s1 && s1 === s2) continue;

        let got = 0;
        if (s0 !== s1) { interpEdge(v0, d0, v1, d1, got === 0 ? pA : pB); got++; }
        if (s1 !== s2) { interpEdge(v1, d1, v2, d2, got === 0 ? pA : pB); got++; }
        if (s2 !== s0 && got < 2) { interpEdge(v2, d2, v0, d0, got === 0 ? pA : pB); got++; }
        if (got < 2) continue;

        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        triN.crossVectors(e1, e2);
        edgeDir.crossVectors(n, triN);
        segVec.subVectors(pB, pA);
        const isForward = segVec.dot(edgeDir) >= 0;

        if (clipPlane) {
          const clipA = clipPlane.distanceToPoint(pA);
          const clipB = clipPlane.distanceToPoint(pB);
          if (clipA < -CLIP_EPS && clipB < -CLIP_EPS) continue;
          if (clipA < -CLIP_EPS || clipB < -CLIP_EPS) {
            const denomClip = clipA - clipB;
            if (Math.abs(denomClip) <= 1e-12) continue;
            const frac = Math.max(0, Math.min(1, clipA / denomClip));
            pClip.copy(pA).lerp(pB, frac);
            if (clipA < -CLIP_EPS) pA.copy(pClip);
            else pB.copy(pClip);
          }
        }

        if (!hasRef) {
          originRef.copy(pA);
          hasRef = true;
        }

        if (isForward) {
          relA.subVectors(pA, originRef);
          relB.subVectors(pB, originRef);
        } else {
          relA.subVectors(pB, originRef);
          relB.subVectors(pA, originRef);
        }
        crossAB.crossVectors(relA, relB);
        signedArea += 0.5 * n.dot(crossAB);
      }

      totalArea += Math.abs(signedArea);
    }

    return totalArea;
  }

  /**
   * Compute approximate cross-sectional cut area in mm^2 across all visible opaque bodies.
   * In Dual-Plane Quarter Cut, sums primary area clipped by secondary plus secondary area
   * clipped by primary to report total exposed cut area.
   * @returns {number}
   */
  function computeApproximateCutAreaMm2() {
    if (!isSectionActive) return 0;
    const n = primaryPlane.normal;
    const c = primaryPlane.constant;
    const sn = secondaryPlane.normal;
    const sc = secondaryPlane.constant;
    const sig = isDualSectionActive
      ? `${n.x.toFixed(5)},${n.y.toFixed(5)},${n.z.toFixed(5)},${c.toFixed(4)}|1|${sn.x.toFixed(5)},${sn.y.toFixed(5)},${sn.z.toFixed(5)},${sc.toFixed(4)}`
      : `${n.x.toFixed(5)},${n.y.toFixed(5)},${n.z.toFixed(5)},${c.toFixed(4)}|0`;
    if (cachedCutAreaKey === sig) return cachedCutAreaMm2;

    const bodies = ctx.getModelBodies ? ctx.getModelBodies() : (store.get('modelBodies') || []);
    /** @type {THREE.Mesh[]} */
    const meshes = [];
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh || !b.mesh.geometry || !b.mesh.visible) continue;
      if (isBodyGhostedOrTransparent(b)) continue;
      meshes.push(b.mesh);
    }
    if (meshes.length === 0) {
      const mg = ctx.getModelGroup ? ctx.getModelGroup() : null;
      if (mg && typeof mg.traverse === 'function') {
        mg.traverse((/** @type {any} */ child) => {
          if (child.isMesh && child.visible && child.name !== 'solidworks_edges') meshes.push(child);
        });
      }
    }

    const totalArea = isDualSectionActive
      ? (
          computePlaneCutAreaMm2(meshes, primaryPlane, secondaryPlane) +
          computePlaneCutAreaMm2(meshes, secondaryPlane, primaryPlane)
        )
      : computePlaneCutAreaMm2(meshes, primaryPlane, null);

    cachedCutAreaMm2 = totalArea;
    cachedCutAreaKey = sig;
    return totalArea;
  }

  function updateSectionAreaReadout() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const areaReadout = document.getElementById('sec-area-readout');
    if (!areaReadout) return;
    if (!isSectionActive) {
      areaReadout.textContent = 'Area: -';
      return;
    }
    const unitMeta = getUnitMeta(store.get('currentUnit'));
    const areaMm2 = computeApproximateCutAreaMm2();
    const factorSq = unitMeta.factor * unitMeta.factor;
    const converted = areaMm2 * factorSq;
    areaReadout.textContent = `Area: ${converted.toFixed(unitMeta.areaDecimals)} ${unitMeta.label}²`;
  }

  /** @param {number} ratio  [0..1] or [0..100] */
  function setSecondaryOffset(ratio) {
    const n = Number(ratio);
    if (!Number.isFinite(n)) return secondarySectionRatio;
    secondarySectionRatio = Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
    if (isSectionActive && isDualSectionActive) {
      updateSecondaryPlane();
      syncCapCrossClipUniforms();
      updateSectionGizmos();
      syncDomFromState();
      const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
      if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
      requestRender(3);
    }
    return secondarySectionRatio;
  }

  /** @param {'x' | 'y' | 'z'} axis */
  function setSecondaryAxis(axis) {
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return secondarySectionAxis;
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, axis);
    cachedCutAreaKey = '';
    if (isSectionActive && isDualSectionActive) {
      updateSecondaryPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(3);
    return secondarySectionAxis;
  }

  /** @param {boolean} [flipped] */
  function flipPrimaryPlane(flipped) {
    sectionFlipped = typeof flipped === 'boolean' ? flipped : !sectionFlipped;
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return sectionFlipped;
  }

  /** @param {boolean} [flipped] */
  function flipSecondaryPlane(flipped) {
    secondarySectionFlipped = typeof flipped === 'boolean' ? flipped : !secondarySectionFlipped;
    if (isSectionActive && isDualSectionActive) {
      updateSecondaryPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return secondarySectionFlipped;
  }

  /** @param {'x' | 'y' | 'z'} axis */
  function setSectionAxis(axis) {
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return sectionAxis;
    customBaseNormal = null;
    customAnchorPoint = null;
    sectionAxis = axis;
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return sectionAxis;
  }

  /** @param {number} degrees @param {{ snap?: boolean, step?: number } | boolean} [options] */
  function setSectionTilt(degrees, options) {
    const snap = options === true || Boolean(options && options.snap);
    const step = (options && typeof options === 'object' && typeof options.step === 'number') ? options.step : 15;
    sectionTiltDeg = snap ? snapSectionTilt(degrees, step) : clampSectionTilt(degrees);
    if (isSectionActive) updateSectionPlane();
    syncDomFromState();
    store.emit('sectionChanged', getState());
    return sectionTiltDeg;
  }

  /** @param {THREE.Box3} box */
  function setSectionBox(box) {
    if (!box || box.isEmpty()) return;
    sectionBox.copy(box);
    cachedCutAreaKey = '';
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
    }
  }

  /**
   * @param {'primary' | 'secondary'} role
   * @param {boolean} active
   */
  function applyPlaneVisualHighlight(role, active) {
    const isSec = role === 'secondary';
    const visuals = isSec ? secondaryVisuals : primaryVisuals;
    const helperMesh = isSec ? secondaryHelperMesh : primaryHelperMesh;
    const gizmoGroup = isSec ? secondaryGizmoMesh : gizmoMesh;
    if (!visuals) return;

    if (helperMesh) {
      helperMesh.material = active ? visuals.glassHover : visuals.glassIdle;
      if (Array.isArray(helperMesh.children)) {
        for (const ch of helperMesh.children) {
          if (ch.userData && ch.userData.role === 'frame_border') {
            /** @type {any} */ (ch).material = active ? visuals.borderHover : visuals.borderIdle;
          }
        }
      }
    }

    if (gizmoGroup && Array.isArray(gizmoGroup.children)) {
      for (const ch of gizmoGroup.children) {
        const c = /** @type {any} */ (ch);
        const r = c.userData && c.userData.role;
        if (r === 'handle_body') {
          c.material = active ? visuals.handleHover : visuals.handleNormal;
        } else if (r === 'handle_chevron') {
          c.material = active ? visuals.accentHover : visuals.accentNormal;
        } else if (r === 'handle_accent') {
          c.material = active ? visuals.handleBorderHover : visuals.handleBorderNormal;
        }
      }
    }
  }

  /**
   * @param {boolean} active
   * @param {'primary' | 'secondary'} [planeRole='primary']
   */
  function highlightSectionGizmo(active, planeRole = 'primary') {
    const role = planeRole === 'secondary' ? 'secondary' : 'primary';
    isGizmoHovered = Boolean(active);
    hoveredPlaneRole = isGizmoHovered ? role : null;

    if (isGizmoHovered) {
      applyPlaneVisualHighlight('primary', role === 'primary');
      applyPlaneVisualHighlight('secondary', role === 'secondary');
    } else {
      applyPlaneVisualHighlight('primary', false);
      applyPlaneVisualHighlight('secondary', false);
    }

    if (boundCanvasEl && boundCanvasEl.style) {
      boundCanvasEl.style.cursor = isDraggingGizmo ? 'grabbing' : (isGizmoHovered ? 'grab' : '');
    }
    requestRender(2);
  }

  function getCurrentOffsetMm() {
    if (sectionBox.isEmpty()) return 0;
    const center = sectionBox.getCenter(new THREE.Vector3());
    if (customBaseNormal) {
      const dist = primaryPlane.normal.dot(center) + primaryPlane.constant;
      return -dist;
    }
    const min = sectionBox.min[sectionAxis];
    const max = sectionBox.max[sectionAxis];
    const pos = min + (max - min) * sectionRatio;
    return pos - center[sectionAxis];
  }

  /** @param {string} [unit] */
  function getFormattedOffset(unit) {
    if (sectionBox.isEmpty()) return '0.00 mm';
    return formatLength(getCurrentOffsetMm(), unit || store.get('currentUnit'));
  }

  /**
   * Synchronize section panel DOM controls from internal state (safe in headless Node).
   */
  function syncDomFromState() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const unitMeta = getUnitMeta(store.get('currentUnit'));
    const offsetMm = getCurrentOffsetMm();
    const offsetInUnit = convertFromMm(offsetMm, unitMeta.id);

    const btnX = document.getElementById('btn-sec-x');
    const btnY = document.getElementById('btn-sec-y');
    const btnZ = document.getElementById('btn-sec-z');
    const isFaceAligned = Boolean(customBaseNormal);
    if (btnX && btnX.classList) btnX.classList.toggle('active', !isFaceAligned && sectionAxis === 'x');
    if (btnY && btnY.classList) btnY.classList.toggle('active', !isFaceAligned && sectionAxis === 'y');
    if (btnZ && btnZ.classList) btnZ.classList.toggle('active', !isFaceAligned && sectionAxis === 'z');

    const btnFlip = document.getElementById('btn-sec-flip');
    if (btnFlip && btnFlip.classList) btnFlip.classList.toggle('active', Boolean(sectionFlipped));

    const btnDualFlip = document.getElementById('btn-sec-dual-flip');
    if (btnDualFlip && btnDualFlip.classList) btnDualFlip.classList.toggle('active', Boolean(secondarySectionFlipped));

    const btnCap = document.getElementById('btn-sec-cap');
    if (btnCap && btnCap.classList) btnCap.classList.toggle('active', Boolean(isCappingActive));

    const btnPlane = document.getElementById('btn-sec-plane');
    if (btnPlane && btnPlane.classList) btnPlane.classList.toggle('active', Boolean(isPlaneHelperActive));

    const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-slider'));
    if (slider) {
      slider.value = String(Math.round(sectionRatio * 1000) / 10);
    }

    const offsetUnit = document.getElementById('sec-offset-unit');
    if (offsetUnit) {
      offsetUnit.textContent = unitMeta.label;
    }

    const offsetInput = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-offset-input'));
    if (offsetInput) {
      offsetInput.step = unitMeta.step;
      if (document.activeElement !== offsetInput) {
        offsetInput.value = offsetInUnit.toFixed(unitMeta.decimals);
      }
    }

    const offsetVal = document.getElementById('sec-offset-val');
    if (offsetVal) {
      const sign = offsetInUnit >= 0 ? '+' : '';
      const axisLbl = customBaseNormal ? 'FACE' : sectionAxis.toUpperCase();
      offsetVal.textContent = `${axisLbl}: ${sign}${offsetInUnit.toFixed(unitMeta.decimals)} ${unitMeta.label}`;
    }

    const dualSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-dual-slider'));
    if (dualSlider && document.activeElement !== dualSlider) {
      dualSlider.value = String(Math.round(secondarySectionRatio * 1000) / 10);
    }

    const dualOffsetVal = document.getElementById('sec-dual-offset-val');
    if (dualOffsetVal) {
      dualOffsetVal.textContent = `${Math.round(secondarySectionRatio * 100)}%`;
    }

    updateSectionAreaReadout();

    const activePill = document.getElementById('btn-section-active-toggle');
    if (activePill && activePill.classList) {
      activePill.classList.toggle('active', Boolean(isSectionActive));
      activePill.setAttribute?.('aria-pressed', String(Boolean(isSectionActive)));
    }

    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.sec-cap-style-btn').forEach((btn) => {
        const styleVal = btn.getAttribute('data-cap-style');
        btn.classList.toggle('active', styleVal === capStyle);
      });
    }
  }

  /** @param {boolean} visible */
  function setCapVisible(visible) {
    isCappingActive = Boolean(visible);
    store.set('isSectionCappingActive', isCappingActive, { silent: true });
    if (isSectionActive) {
      rebuildSectionStencilMeshes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(2);
    return isCappingActive;
  }

  function isCapVisible() {
    return isCappingActive;
  }

  /** @param {boolean} visible */
  function setPlaneHelperVisible(visible) {
    isPlaneHelperActive = Boolean(visible);
    store.set('isSectionPlaneHelperActive', isPlaneHelperActive, { silent: true });
    if (isSectionActive) {
      rebuildSectionStencilMeshes();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(2);
    return isPlaneHelperActive;
  }

  function isPlaneHelperVisible() {
    return isPlaneHelperActive;
  }

  function centerSectionPlane() {
    customAnchorPoint = null;
    sectionRatio = 0.5;
    if (isSectionActive) {
      updateSectionPlane();
    }
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(2);
    return sectionRatio;
  }

  /**
   * Nudge primary section offset by an intelligent model-scaled step (direction: +1 or -1).
   * @param {number} [direction=1]
   */
  function nudgeOffsetStep(direction = 1) {
    if (sectionBox.isEmpty()) return sectionRatio;
    const sz = sectionBox.getSize(new THREE.Vector3());
    const span = Math.max(sz.x, sz.y, sz.z, 1);
    const stepMm = Math.max(0.1, Math.min(5.0, span * 0.005));
    const proj = projectBoxOntoDirection(sectionBox, primaryPlane.normal);
    if (proj.span <= 1e-6) return sectionRatio;
    const dirSign = direction >= 0 ? 1 : -1;
    customAnchorPoint = null;
    sectionRatio = Math.max(0, Math.min(1, sectionRatio + (dirSign * stepMm) / proj.span));
    if (isSectionActive) updateSectionPlane();
    syncDomFromState();
    store.emit('sectionChanged', getState());
    requestRender(2);
    return sectionRatio;
  }

  /**
   * Idempotently bind section panel DOM controls and 3D canvas gizmo hover/drag pointer events.
   * Cleaned up automatically in dispose().
   * @param {HTMLElement | EventTarget | null} [canvasEl]
   * @returns {() => void}
   */
  function bindDomAndGizmo(canvasEl) {
    if (domGizmoCleanup && boundCanvasEl === (canvasEl || null)) {
      syncDomFromState();
      return domGizmoCleanup;
    }
    if (domGizmoCleanup) {
      domGizmoCleanup();
      domGizmoCleanup = null;
      boundCanvasEl = null;
    }

    /** @type {Array<() => void>} */
    const cleanups = [];
    /**
     * @param {EventTarget | null | undefined} el
     * @param {string} type
     * @param {EventListener} handler
     * @param {boolean | AddEventListenerOptions} [listenerOpts]
     */
    const addListener = (el, type, handler, listenerOpts) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      if (listenerOpts !== undefined) el.addEventListener(type, handler, listenerOpts);
      else el.addEventListener(type, handler);
      cleanups.push(() => {
        if (typeof el.removeEventListener === 'function') {
          if (listenerOpts !== undefined) el.removeEventListener(type, handler, listenerOpts);
          else el.removeEventListener(type, handler);
        }
      });
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      addListener(document.getElementById('btn-sec-x'), 'click', () => {
        setSectionAxis('x');
        syncDomFromState();
      });
      addListener(document.getElementById('btn-sec-y'), 'click', () => {
        setSectionAxis('y');
        syncDomFromState();
      });
      addListener(document.getElementById('btn-sec-z'), 'click', () => {
        setSectionAxis('z');
        syncDomFromState();
      });
      addListener(document.getElementById('btn-sec-flip'), 'click', () => {
        flipPrimaryPlane();
        syncDomFromState();
      });
      addListener(document.getElementById('btn-sec-center'), 'click', () => {
        centerSectionPlane();
      });

      const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-slider'));
      addListener(slider, 'input', () => {
        if (!slider) return;
        const pct = Number(slider.value);
        if (Number.isFinite(pct)) {
          setPrimaryOffset(pct / 100);
          syncDomFromState();
        }
      });

      const offsetInput = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-offset-input'));
      const commitOffsetInput = () => {
        if (!offsetInput) return;
        const v = Number(offsetInput.value);
        if (Number.isFinite(v)) {
          applyOffsetInUnit(v);
        }
        syncDomFromState();
      };
      addListener(offsetInput, 'change', commitOffsetInput);
      addListener(offsetInput, 'keydown', (ev) => {
        const ke = /** @type {KeyboardEvent} */ (ev);
        if (ke && ke.key === 'Enter') {
          commitOffsetInput();
          if (offsetInput && typeof offsetInput.blur === 'function') offsetInput.blur();
        }
      });

      addListener(document.getElementById('btn-sec-cap'), 'click', () => {
        setCapVisible(!isCappingActive);
      });
      addListener(document.getElementById('btn-sec-plane'), 'click', () => {
        setPlaneHelperVisible(!isPlaneHelperActive);
      });
    }

    if (canvasEl && typeof canvasEl.addEventListener === 'function') {
      const raycaster = new THREE.Raycaster();
      const pointerNdc = new THREE.Vector2();
      /** @type {number | null} */
      let activePointerId = null;

      /** @param {any} ev */
      const buildRay = (ev) => {
        const camera = ctx.getCamera ? ctx.getCamera() : null;
        if (!camera || !ev) return false;
        const rect = typeof (/** @type {any} */ (canvasEl)).getBoundingClientRect === 'function'
          ? (/** @type {any} */ (canvasEl)).getBoundingClientRect()
          : { left: 0, top: 0, width: 1280, height: 800 };
        const width = rect.width > 0 ? rect.width : 1;
        const height = rect.height > 0 ? rect.height : 1;
        pointerNdc.x = ((ev.clientX - rect.left) / width) * 2 - 1;
        pointerNdc.y = -((ev.clientY - rect.top) / height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, camera);
        return true;
      };

      const collectHitTargets = () => {
        /** @type {THREE.Object3D[]} */
        const targets = [];
        if (gizmoMesh && gizmoMesh.visible) targets.push(...gizmoMesh.children);
        if (primaryHelperMesh && primaryHelperMesh.visible) targets.push(primaryHelperMesh);
        if (isDualSectionActive) {
          if (secondaryGizmoMesh && secondaryGizmoMesh.visible) targets.push(...secondaryGizmoMesh.children);
          if (secondaryHelperMesh && secondaryHelperMesh.visible) targets.push(secondaryHelperMesh);
        }
        return targets;
      };

      const resolveHitPlaneRole = (hitObj) => {
        let cur = hitObj;
        while (cur) {
          if (cur === secondaryGizmoMesh || cur === secondaryHelperMesh || cur.userData?.planeRole === 'secondary') {
            return 'secondary';
          }
          if (cur === gizmoMesh || cur === primaryHelperMesh || cur.userData?.planeRole === 'primary') {
            return 'primary';
          }
          cur = cur.parent;
        }
        return 'primary';
      };

      /** @param {THREE.Intersection[]} hits */
      const pickBestSectionHit = (hits) => {
        if (!Array.isArray(hits) || hits.length === 0) return null;
        // Handle-only pointer capture: let clicks pass through the giant translucent glass plane
        const handleHit = hits.find((h) => {
          const role = h?.object?.userData?.role;
          return (
            role === 'handle_body' ||
            role === 'hit_proxy' ||
            role === 'handle_chevron' ||
            role === 'handle_accent' ||
            role === 'gizmo_ring'
          );
        });
        return handleHit || null;
      };

      const onPointerDown = (ev) => {
        const pe = /** @type {any} */ (ev);
        if (!isSectionActive) return;
        const targets = collectHitTargets();
        if (targets.length === 0) return;
        if (typeof pe.button === 'number' && pe.button !== 0) return;
        if (!buildRay(pe)) return;
        const hits = raycaster.intersectObjects(targets, true);
        const bestHit = pickBestSectionHit(hits);
        if (bestHit) {
          activeDragPlane = resolveHitPlaneRole(bestHit.object);
          isDraggingGizmo = true;
          activePointerId = typeof pe.pointerId === 'number' ? pe.pointerId : null;
          const controls = ctx.getControls ? ctx.getControls() : null;
          if (controls) controls.enabled = false;
          initDragGrabState(activeDragPlane, raycaster, bestHit.point);
          highlightSectionGizmo(true, activeDragPlane);
          if (activePointerId !== null && typeof (/** @type {any} */ (canvasEl)).setPointerCapture === 'function') {
            try { (/** @type {any} */ (canvasEl)).setPointerCapture(activePointerId); } catch (_) { /* ignore */ }
          }
          if (typeof pe.stopImmediatePropagation === 'function') pe.stopImmediatePropagation();
          if (typeof pe.stopPropagation === 'function') pe.stopPropagation();
          if (typeof pe.preventDefault === 'function') pe.preventDefault();
        }
      };

      const onPointerMove = (ev) => {
        const pe = /** @type {any} */ (ev);
        if (!isSectionActive) return;
        const targets = collectHitTargets();
        if (targets.length === 0 && !isDraggingGizmo) return;
        if (!buildRay(pe)) return;
        if (isDraggingGizmo) {
          if (activePointerId !== null && typeof pe.pointerId === 'number' && pe.pointerId !== activePointerId) {
            return;
          }
          if (typeof pe.stopImmediatePropagation === 'function') pe.stopImmediatePropagation();
          if (typeof pe.stopPropagation === 'function') pe.stopPropagation();
          if (typeof pe.preventDefault === 'function') pe.preventDefault();
          dragSectionGizmoWithRay(raycaster, activeDragPlane);
          syncDomFromState();
          return;
        }
        const hits = raycaster.intersectObjects(targets, true);
        const bestHit = pickBestSectionHit(hits);
        if (bestHit) {
          const hoverRole = resolveHitPlaneRole(bestHit.object);
          if (!isGizmoHovered || hoveredPlaneRole !== hoverRole) {
            highlightSectionGizmo(true, hoverRole);
          }
        } else if (isGizmoHovered || hoveredPlaneRole !== null) {
          highlightSectionGizmo(false);
        }
      };

      const finishDrag = (ev) => {
        const pe = /** @type {any} */ (ev);
        if (!isDraggingGizmo) return;
        if (activePointerId !== null && pe && typeof pe.pointerId === 'number' && pe.pointerId !== activePointerId) {
          return;
        }
        if (pe && typeof pe.stopImmediatePropagation === 'function') pe.stopImmediatePropagation();
        if (pe && typeof pe.stopPropagation === 'function') pe.stopPropagation();
        isDraggingGizmo = false;
        dragState = null;
        activeDragPlane = 'primary';
        const controls = ctx.getControls ? ctx.getControls() : null;
        if (controls) controls.enabled = true;
        if (activePointerId !== null && typeof (/** @type {any} */ (canvasEl)).releasePointerCapture === 'function') {
          try { (/** @type {any} */ (canvasEl)).releasePointerCapture(activePointerId); } catch (_) { /* ignore */ }
        }
        activePointerId = null;

        let stillHovering = false;
        if (pe && typeof pe.clientX === 'number' && typeof pe.clientY === 'number' && buildRay(pe)) {
          const bestHit = pickBestSectionHit(raycaster.intersectObjects(collectHitTargets(), true));
          if (bestHit) {
            stillHovering = true;
            highlightSectionGizmo(true, resolveHitPlaneRole(bestHit.object));
          }
        }
        if (!stillHovering) {
          highlightSectionGizmo(false);
        }
        syncDomFromState();
        store.emit('sectionChanged', getState());
      };

      const captureOpts = { capture: true };
      addListener(canvasEl, 'pointerdown', onPointerDown, captureOpts);
      addListener(canvasEl, 'pointermove', onPointerMove, captureOpts);
      addListener(canvasEl, 'pointerup', finishDrag, captureOpts);
      addListener(canvasEl, 'pointercancel', finishDrag, captureOpts);
    }

    boundCanvasEl = canvasEl || null;
    domGizmoCleanup = () => {
      if (boundCanvasEl && boundCanvasEl.style) {
        boundCanvasEl.style.cursor = '';
      }
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        if (fn) fn();
      }
      domGizmoCleanup = null;
      boundCanvasEl = null;
    };

    syncDomFromState();
    return domGizmoCleanup;
  }

  /** @param {number} valueInUnit @param {string} [unit] */
  function applyOffsetInUnit(valueInUnit, unit) {
    if (sectionBox.isEmpty()) return false;
    const u = getUnitMeta(unit || store.get('currentUnit')).id;
    const offsetMm = convertToMm(valueInUnit, u);
    const center = sectionBox.getCenter(new THREE.Vector3());
    customAnchorPoint = null;
    if (customBaseNormal || Math.abs(sectionTiltDeg) > 1e-6) {
      const proj = projectBoxOntoDirection(sectionBox, primaryPlane.normal);
      if (proj.span <= 1e-6) return false;
      const midProj = proj.minProj + proj.span * 0.5;
      const desiredProj = midProj + offsetMm;
      const normAlong = (desiredProj - proj.minProj) / proj.span;
      sectionRatio = Math.max(0, Math.min(1, sectionFlipped ? normAlong : (1 - normAlong)));
    } else {
      const min = sectionBox.min[sectionAxis];
      const max = sectionBox.max[sectionAxis];
      const range = max - min;
      if (range <= 1e-6) return false;
      sectionRatio = Math.max(0, Math.min(1, (center[sectionAxis] + offsetMm - min) / range));
    }
    if (isSectionActive) updateSectionPlane();
    return true;
  }

  function getState() {
    const cutAreaMm2 = isSectionActive ? computeApproximateCutAreaMm2() : 0;
    const faceAligned = Boolean(customBaseNormal);
    return {
      isSectionActive: Boolean(isSectionActive),
      active: Boolean(isDualSectionActive),
      dual: Boolean(isDualSectionActive),
      isDualSectionActive: Boolean(isDualSectionActive),
      sectionAxis,
      primaryAxis: sectionAxis,
      isCustomFaceAligned: faceAligned,
      isFaceAligned: faceAligned,
      sectionFlipped: Boolean(sectionFlipped),
      sectionRatio,
      offsetMm: getCurrentOffsetMm(),
      capStyle,
      cutAreaMm2,
      secondarySectionAxis,
      secondaryAxis: secondarySectionAxis,
      secondarySectionFlipped: Boolean(secondarySectionFlipped),
      secondarySectionRatio,
      sectionTiltDeg,
      tiltDeg: sectionTiltDeg,
      activePlaneCount: getActiveSectionPlanes().length,
      planeCount: getActiveSectionPlanes().length
    };
  }

  // Re-tune glass & hatch contrast on theme change
  unsubscribers.push(
    store.on('themeChanged', () => {
      if (isSectionActive) rebuildSectionStencilMeshes();
    })
  );
  unsubscribers.push(
    store.on('displayModeChanged', (payload) => {
      const mode = String((payload && (payload.value || payload.displayMode)) || store.get('displayMode') || 'shaded_edges').toLowerCase();
      const hideCaps = mode === 'wireframe' || mode === 'hlr' || mode === 'xray_all';
      if (sectionStencilGroup) {
        sectionStencilGroup.visible = isSectionActive && !hideCaps;
      }
      requestRender(2);
    })
  );
  unsubscribers.push(
    store.on('explodeChanged', () => {
      if (isSectionActive) {
        const mg = ctx.getModelGroup ? ctx.getModelGroup() : null;
        if (mg && mg.children && mg.children.length > 0) {
          const expBox = new THREE.Box3().setFromObject(mg);
          if (!expBox.isEmpty()) sectionBox.copy(expBox);
        }
        syncSectionStencilTransforms();
      }
    })
  );
  unsubscribers.push(
    store.on('visibilityChanged', () => {
      cachedCutAreaKey = '';
      if (isSectionActive) {
        rebuildSectionStencilMeshes();
        updateSectionAreaReadout();
      }
    })
  );
  unsubscribers.push(
    store.on('ghostChanged', () => {
      cachedCutAreaKey = '';
      if (isSectionActive) {
        rebuildSectionStencilMeshes();
        updateSectionAreaReadout();
      }
    })
  );
  unsubscribers.push(
    store.on('unitChanged', () => {
      syncDomFromState();
    })
  );

  function dispose() {
    if (domGizmoCleanup) {
      domGizmoCleanup();
      domGizmoCleanup = null;
      boundCanvasEl = null;
    }
    while (unsubscribers.length > 0) {
      const u = unsubscribers.pop();
      if (u) u();
    }
    disposeSectionGroup();
  }

  return {
    STENCIL_MASK_PRIMARY,
    STENCIL_MASK_SECONDARY,
    SECTION_CAP_STYLES,
    getActiveSectionPlanes,
    getState,
    setSectionBox,
    toggleSectionView,
    toggleDualSectionPlane,
    nudgeOffsetStep,
    setSectionAxis,
    alignToFace,
    setPrimaryOffset,
    setOffsetRatio,
    nudgeOffsetMm,
    setSecondaryOffset,
    setSecondarySectionOffset: setSecondaryOffset,
    setSecondaryAxis,
    flipPrimaryPlane,
    flipSecondaryPlane,
    setSectionTilt,
    snapSectionTilt,
    getSectionTilt: () => sectionTiltDeg,
    setCapVisible,
    isCapVisible,
    setCapStyle,
    getCapStyle: () => capStyle,
    computeApproximateCutAreaMm2,
    updateSectionAreaReadout,
    setPlaneHelperVisible,
    isPlaneHelperVisible,
    centerSectionPlane,
    syncDomFromState,
    bindDomAndGizmo,
    updateSectionPlane,
    rebuildSectionStencilMeshes,
    syncSectionStencilTransforms,
    dragSectionGizmoWithRay,
    highlightSectionGizmo,
    getFormattedOffset,
    applyOffsetInUnit,
    getStencilGroup: () => sectionStencilGroup,
    getGizmoMesh: () => gizmoMesh,
    getSecondaryGizmoMesh: () => secondaryGizmoMesh,
    getCapMeshes: () => ({ primaryCapMesh, secondaryCapMesh, primaryPerBodyCaps, secondaryPerBodyCaps }),
    getHelperMeshes: () => ({ primaryHelperMesh, secondaryHelperMesh }),
    getVisualBundles: () => ({ primaryVisuals, secondaryVisuals }),
    getPlanes: () => ({ primaryPlane, secondaryPlane }),
    setDragging: (val) => { isDraggingGizmo = Boolean(val); },
    isDragging: () => isDraggingGizmo,
    isHovered: () => isGizmoHovered,
    dispose,
    convertFromMm
  };
}
