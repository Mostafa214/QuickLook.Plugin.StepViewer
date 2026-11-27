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

export const STENCIL_MASK_PRIMARY = 0x01;
export const STENCIL_MASK_SECONDARY = 0x02;

const SECTION_COLOR_ORANGE = 0xf97316;
const SECTION_COLOR_ORANGE_HOT = 0xea580c;
const SECTION_COLOR_GRAPHITE = 0x334155;
const SECTION_COLOR_CHEVRON_IDLE = 0xcbd5e1;

export const SECTION_THEME_PALETTES = Object.freeze({
  dark: {
    glassIdleColor: 0xf8fafc,
    glassIdleOpacity: 0.035,
    glassSecondaryOpacity: 0.025,
    glassHoverColor: SECTION_COLOR_ORANGE_HOT,
    glassHoverOpacity: 0.085,
    borderIdleColor: 0x94a3b8,
    borderIdleOpacity: 0.45,
    hatchBaseColor: 0x1e293b,
    hatchLineColor: 0xea580c,
    hatchAccentColor: SECTION_COLOR_ORANGE,
    hatchRimColor: SECTION_COLOR_ORANGE
  },
  light: {
    glassIdleColor: 0x334155,
    glassIdleOpacity: 0.085,
    glassSecondaryOpacity: 0.065,
    glassHoverColor: SECTION_COLOR_ORANGE_HOT,
    glassHoverOpacity: 0.14,
    borderIdleColor: 0x475569,
    borderIdleOpacity: 0.72,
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
  let isPlaneHelperActive = true;
  let isDraggingGizmo = false;
  let isGizmoHovered = false;
  /** @type {'primary' | 'secondary'} */
  let activeDragPlane = 'primary';

  const sectionBox = new THREE.Box3();
  const primaryPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const secondaryPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);

  /** @type {THREE.Mesh | null} */
  let primaryCapMesh = null;
  /** @type {THREE.Mesh | null} */
  let secondaryCapMesh = null;
  /** @type {THREE.Mesh | null} */
  let primaryHelperMesh = null;
  /** @type {THREE.Mesh | null} */
  let secondaryHelperMesh = null;
  /** @type {THREE.Group | null} */
  let gizmoMesh = null;
  /** @type {THREE.Group | null} */
  let secondaryGizmoMesh = null;

  /** @type {THREE.ShaderMaterial | null} */
  let glassMatIdle = null;
  /** @type {THREE.ShaderMaterial | null} */
  let glassMatHover = null;
  /** @type {THREE.LineBasicMaterial | null} */
  let borderMatIdle = null;
  /** @type {THREE.LineBasicMaterial | null} */
  let borderMatHover = null;
  /** @type {THREE.ShaderMaterial | null} */
  let gizmoMatNormal = null;
  /** @type {THREE.ShaderMaterial | null} */
  let gizmoMatHover = null;
  /** @type {THREE.ShaderMaterial | null} */
  let bracketMatNormal = null;
  /** @type {THREE.ShaderMaterial | null} */
  let bracketMatHover = null;
  /** @type {THREE.ShaderMaterial | null} */
  let chevronMatNormal = null;
  /** @type {THREE.ShaderMaterial | null} */
  let chevronMatHover = null;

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
      renderer.clippingPlanes = activePlanes.slice();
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
        if (mesh.material) {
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
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
    const min = sectionBox.min;
    const max = sectionBox.max;
    const clamped = Number.isFinite(secondarySectionRatio) ? Math.max(0, Math.min(1, secondarySectionRatio)) : 0.5;
    const range = max[secondarySectionAxis] - min[secondarySectionAxis];
    const pos = min[secondarySectionAxis] + range * clamped;
    const normal = new THREE.Vector3();
    if (secondarySectionAxis === 'x') normal.set(secondarySectionFlipped ? 1 : -1, 0, 0);
    else if (secondarySectionAxis === 'y') normal.set(0, secondarySectionFlipped ? 1 : -1, 0);
    else normal.set(0, 0, secondarySectionFlipped ? 1 : -1);
    secondaryPlane.normal.copy(normal);
    secondaryPlane.constant = secondarySectionFlipped ? -pos : pos;
  }

  function syncCapCrossClipUniforms() {
    if (primaryCapMesh && /** @type {any} */ (primaryCapMesh.material).uniforms?.uUseOtherClip) {
      const u = /** @type {THREE.ShaderMaterial} */ (primaryCapMesh.material).uniforms;
      if (isDualSectionActive) {
        u.uUseOtherClip.value = 1.0;
        u.uOtherClipPlane.value.set(secondaryPlane.normal.x, secondaryPlane.normal.y, secondaryPlane.normal.z, secondaryPlane.constant);
      } else {
        u.uUseOtherClip.value = 0.0;
      }
    }
    if (secondaryCapMesh && /** @type {any} */ (secondaryCapMesh.material).uniforms?.uUseOtherClip) {
      const u = /** @type {THREE.ShaderMaterial} */ (secondaryCapMesh.material).uniforms;
      if (isDualSectionActive) {
        u.uUseOtherClip.value = 1.0;
        u.uOtherClipPlane.value.set(primaryPlane.normal.x, primaryPlane.normal.y, primaryPlane.normal.z, primaryPlane.constant);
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

    if (primaryCapMesh) {
      primaryCapMesh.position.copy(planePos);
      primaryCapMesh.lookAt(planePos.clone().add(normal));
      primaryCapMesh.visible = isCappingActive;
    }
    if (primaryHelperMesh) {
      primaryHelperMesh.position.copy(planePos);
      primaryHelperMesh.lookAt(planePos.clone().add(normal));
      primaryHelperMesh.visible = isPlaneHelperActive;
    }
    if (gizmoMesh) {
      gizmoMesh.position.copy(planePos);
      gizmoMesh.lookAt(planePos.clone().add(normal));
      gizmoMesh.visible = isPlaneHelperActive;
    }

    if (isDualSectionActive) {
      const sNormal = secondaryPlane.normal;
      const sDist = sNormal.dot(center) + secondaryPlane.constant;
      const sPos = center.clone().sub(sNormal.clone().multiplyScalar(sDist));
      if (secondaryCapMesh) {
        secondaryCapMesh.position.copy(sPos);
        secondaryCapMesh.lookAt(sPos.clone().add(sNormal));
        secondaryCapMesh.visible = isCappingActive;
      }
      if (secondaryHelperMesh) {
        secondaryHelperMesh.position.copy(sPos);
        secondaryHelperMesh.lookAt(sPos.clone().add(sNormal));
        secondaryHelperMesh.visible = isPlaneHelperActive;
      }
      if (secondaryGizmoMesh) {
        secondaryGizmoMesh.position.copy(sPos);
        secondaryGizmoMesh.lookAt(sPos.clone().add(sNormal));
        secondaryGizmoMesh.visible = isPlaneHelperActive;
      }
    }
  }

  function updateSectionPlane() {
    if (sectionBox.isEmpty()) return;
    const min = sectionBox.min;
    const max = sectionBox.max;
    const center = sectionBox.getCenter(new THREE.Vector3());
    const clampedVal = Number.isFinite(sectionRatio) ? Math.max(0, Math.min(1, sectionRatio)) : 0.5;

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
      // Position along the tilted slideDir span so ratio [0..1] sweeps cleanly across the box
      const proj = projectBoxOntoDirection(sectionBox, finalNormal);
      const targetProj = proj.minProj + proj.span * (sectionFlipped ? clampedVal : (1 - clampedVal));
      primaryPlane.constant = -targetProj;
    }

    if (isDualSectionActive) {
      updateSecondaryPlane();
    }

    syncCapCrossClipUniforms();
    updateSectionGizmos();

    const renderer = ctx.getRenderer ? ctx.getRenderer() : null;
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    requestRender(2);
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

    [
      glassMatIdle, glassMatHover, borderMatIdle, borderMatHover,
      gizmoMatNormal, gizmoMatHover, bracketMatNormal, bracketMatHover,
      chevronMatNormal, chevronMatHover
    ].forEach(safeDispose);

    glassMatIdle = glassMatHover = null;
    borderMatIdle = borderMatHover = null;
    gizmoMatNormal = gizmoMatHover = null;
    bracketMatNormal = bracketMatHover = null;
    chevronMatNormal = chevronMatHover = null;

    primaryCapMesh = null;
    secondaryCapMesh = null;
    primaryHelperMesh = null;
    secondaryHelperMesh = null;
    gizmoMesh = null;
    secondaryGizmoMesh = null;
    activeDragPlane = 'primary';
  }

  function createGizmo(boxSize, dims, isSecondary = false) {
    const w = dims.width;
    const h = dims.height;
    const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);
    const pillW = Math.max(w * 0.22, maxDim * 0.16, 12);
    const pillH = Math.max(maxDim * 0.042, 3.2);
    const pillD = Math.max(maxDim * 0.032, 2.4);
    const handleY = h * 0.5 + pillH * 0.65;
    const light = isLightTheme();

    const gizmo = new THREE.Group();
    gizmo.name = isSecondary ? 'sectionSecondaryManipulatorGizmo' : 'sectionManipulatorGizmo';
    gizmo.userData = {
      manipulatorType: 'precision_edge_frame',
      handleOffsetY: handleY,
      frameWidth: w,
      frameHeight: h,
      planeRole: isSecondary ? 'secondary' : 'primary'
    };

    const bodyColor = isSecondary
      ? (light ? 0x1e293b : 0xf59e0b)
      : (light ? SECTION_COLOR_GRAPHITE : SECTION_COLOR_ORANGE);
    const accentColor = isSecondary
      ? (light ? 0xf59e0b : 0xf8fafc)
      : (light ? SECTION_COLOR_ORANGE : 0xf8fafc);

    gizmoMatNormal = createUnclippedSolidMaterial(bodyColor, 0.98);
    gizmoMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0);
    bracketMatNormal = createUnclippedSolidMaterial(accentColor, 0.98);
    bracketMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0);
    chevronMatNormal = createUnclippedSolidMaterial(accentColor, 0.98);
    chevronMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0);

    const handleGeom = new THREE.BoxGeometry(pillW, pillH, pillD);
    handleGeom.translate(0, handleY, 0);
    const handleMesh = new THREE.Mesh(handleGeom, gizmoMatNormal);
    handleMesh.name = isSecondary ? 'sectionSecondaryEdgeSliderHandle' : 'sectionEdgeSliderHandle';
    handleMesh.userData = { role: 'handle_body', planeRole: isSecondary ? 'secondary' : 'primary' };
    handleMesh.renderOrder = 11;
    gizmo.add(handleMesh);

    const accentFrameGeom = new THREE.EdgesGeometry(handleGeom);
    const accentFrame = new THREE.LineSegments(
      accentFrameGeom,
      new THREE.LineBasicMaterial({ color: accentColor, transparent: true, opacity: 0.98, depthTest: false })
    );
    accentFrame.name = 'sectionHandleAccentFrame';
    accentFrame.userData = { role: 'handle_accent', planeRole: isSecondary ? 'secondary' : 'primary' };
    accentFrame.renderOrder = 12;
    gizmo.add(accentFrame);

    const chevronGeom = new THREE.BoxGeometry(pillW * 0.42, pillH * 0.24, pillD * 1.15);
    chevronGeom.translate(0, handleY, 0);
    const chevronMesh = new THREE.Mesh(chevronGeom, chevronMatNormal);
    chevronMesh.name = 'sectionHandleChevron';
    chevronMesh.userData = { role: 'handle_chevron', planeRole: isSecondary ? 'secondary' : 'primary' };
    chevronMesh.renderOrder = 12;
    gizmo.add(chevronMesh);

    const proxyGeom = new THREE.BoxGeometry(Math.max(w * 0.92, pillW * 2.4), Math.max(pillH * 3.4, maxDim * 0.14), Math.max(pillD * 3.0, maxDim * 0.16));
    proxyGeom.translate(0, handleY, 0);
    const proxyMesh = new THREE.Mesh(proxyGeom, new THREE.MeshBasicMaterial({ visible: false, depthTest: false, depthWrite: false }));
    proxyMesh.name = 'sectionEdgeHandleHitProxy';
    proxyMesh.userData = { role: 'hit_proxy', isHitProxy: true, planeRole: isSecondary ? 'secondary' : 'primary' };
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

  function rebuildSectionStencilMeshes() {
    disposeSectionGroup();
    isDraggingGizmo = false;
    if (!isSectionActive) return;

    const boxSize = sectionBox.isEmpty() ? new THREE.Vector3(100, 100, 100) : sectionBox.getSize(new THREE.Vector3());
    const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);
    const light = isLightTheme();
    const palette = light ? SECTION_THEME_PALETTES.light : SECTION_THEME_PALETTES.dark;

    if (isCappingActive) {
      // Primary stencil pass isolated to hardware bitmask 0x01
      addStencilPassForPlane(primaryPlane, 0, STENCIL_MASK_PRIMARY, 1.0);
      const capGeom = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
      const capMat = createSectionHatchCapMaterial(maxDim, isDualSectionActive ? secondaryPlane : null, STENCIL_MASK_PRIMARY, light);
      primaryCapMesh = new THREE.Mesh(capGeom, capMat);
      primaryCapMesh.name = 'sectionCapMeshPrimary';
      primaryCapMesh.renderOrder = 1.1;
      sectionStencilGroup.add(primaryCapMesh);

      // Secondary Quarter-Cut stencil pass isolated to hardware bitmask 0x02 (never bleeds into 0x01!)
      if (isDualSectionActive) {
        addStencilPassForPlane(secondaryPlane, 1, STENCIL_MASK_SECONDARY, 1.2);
        const capGeom2 = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
        const capMat2 = createSectionHatchCapMaterial(maxDim, primaryPlane, STENCIL_MASK_SECONDARY, light);
        secondaryCapMesh = new THREE.Mesh(capGeom2, capMat2);
        secondaryCapMesh.name = 'sectionCapMeshSecondary';
        secondaryCapMesh.renderOrder = 1.3;
        sectionStencilGroup.add(secondaryCapMesh);
      }
    }

    if (isPlaneHelperActive) {
      const dims = computeFrameDimensions(boxSize, sectionAxis);
      const helperGeom = new THREE.PlaneGeometry(dims.width, dims.height);

      glassMatIdle = createUnclippedGlassMaterial(palette.glassIdleColor, palette.glassIdleOpacity);
      glassMatHover = createUnclippedGlassMaterial(palette.glassHoverColor, palette.glassHoverOpacity);

      primaryHelperMesh = new THREE.Mesh(helperGeom, glassMatIdle);
      primaryHelperMesh.name = 'sectionPrecisionGlassPlane';

      const edgeGeom = new THREE.EdgesGeometry(helperGeom);
      borderMatIdle = new THREE.LineBasicMaterial({ color: palette.borderIdleColor, transparent: true, opacity: palette.borderIdleOpacity });
      borderMatHover = new THREE.LineBasicMaterial({ color: SECTION_COLOR_ORANGE, transparent: true, opacity: 0.95 });
      const edgeLine = new THREE.LineSegments(edgeGeom, borderMatIdle);
      edgeLine.name = 'sectionPrecisionFrameBorder';
      edgeLine.userData = { role: 'frame_border' };
      primaryHelperMesh.add(edgeLine);
      primaryHelperMesh.renderOrder = 4;
      sectionStencilGroup.add(primaryHelperMesh);

      gizmoMesh = createGizmo(boxSize, dims);
      sectionStencilGroup.add(gizmoMesh);

      if (isDualSectionActive) {
        const secDims = computeFrameDimensions(boxSize, secondarySectionAxis);
        const secHelperGeom = new THREE.PlaneGeometry(secDims.width, secDims.height);
        const secGlassMat = createUnclippedGlassMaterial(palette.glassIdleColor, palette.glassSecondaryOpacity);
        secondaryHelperMesh = new THREE.Mesh(secHelperGeom, secGlassMat);
        secondaryHelperMesh.name = 'sectionSecondaryGlassPlane';
        secondaryHelperMesh.userData = { planeRole: 'secondary' };
        const secEdgeLine = new THREE.LineSegments(
          new THREE.EdgesGeometry(secHelperGeom),
          new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: light ? 0.85 : 0.72 })
        );
        secondaryHelperMesh.add(secEdgeLine);
        secondaryHelperMesh.renderOrder = 4;
        sectionStencilGroup.add(secondaryHelperMesh);

        secondaryGizmoMesh = createGizmo(boxSize, secDims, true);
        sectionStencilGroup.add(secondaryGizmoMesh);
      }
    }

    syncCapCrossClipUniforms();
    updateSectionGizmos();
    requestRender(2);
  }

  function syncSectionStencilTransforms() {
    if (!isSectionActive) return;
    for (const child of sectionStencilGroup.children) {
      const src = child.userData?.sourceMesh;
      if (src) {
        child.position.copy(src.position);
        child.rotation.copy(src.rotation);
        child.scale.copy(src.scale);
        child.updateMatrixWorld(true);
      }
    }
    requestRender(2);
  }

  /**
   * Project tilted gizmo ray drags cleanly along slideDir (tilted plane normal).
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

    const center = sectionBox.getCenter(new THREE.Vector3());
    const slideDir = activePlane.normal.clone().normalize();
    const camDir = camera.getWorldDirection(new THREE.Vector3());

    let dragPlaneNormal = new THREE.Vector3().crossVectors(slideDir, camDir).cross(slideDir);
    if (dragPlaneNormal.lengthSq() < 1e-4) {
      dragPlaneNormal.copy(camDir).negate();
    } else {
      dragPlaneNormal.normalize();
    }

    const planePos = activeGizmo ? activeGizmo.position : center;
    const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(dragPlaneNormal, planePos);
    const hitPoint = new THREE.Vector3();

    if (!raycaster.ray.intersectPlane(dragPlane, hitPoint)) return null;

    // Project hitPoint along slideDir and normalize against the box's projected span along slideDir!
    const { minProj, span } = projectBoxOntoDirection(sectionBox, slideDir);
    if (span <= 1e-4) return null;

    const hitProj = hitPoint.dot(slideDir);
    let normAlongDir = (hitProj - minProj) / span;
    normAlongDir = Math.max(0, Math.min(1, normAlongDir));

    if (isSecondary) {
      const nextRatio = secondarySectionFlipped ? normAlongDir : (1 - normAlongDir);
      setSecondaryOffset(nextRatio);
      return { plane: 'secondary', ratio: secondarySectionRatio, hitPoint: hitPoint.clone(), slideDir: slideDir.clone() };
    }

    // When unflipped, normal points in -axis so higher ratio corresponds to lower projection along normal
    sectionRatio = sectionFlipped ? normAlongDir : (1 - normAlongDir);
    updateSectionPlane();
    return { plane: 'primary', ratio: sectionRatio, hitPoint: hitPoint.clone(), slideDir: slideDir.clone() };
  }

  /** @param {boolean} [enable] */
  function toggleSectionView(enable) {
    isSectionActive = enable !== undefined ? Boolean(enable) : !isSectionActive;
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

    const state = getState();
    store.emit('sectionChanged', state);
    requestRender(3);
    return state;
  }

  /** @param {number} ratio  [0..1] or [0..100] */
  function setPrimaryOffset(ratio) {
    const n = Number(ratio);
    if (!Number.isFinite(n)) return sectionRatio;
    sectionRatio = Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
    if (isSectionActive) updateSectionPlane();
    return sectionRatio;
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
      requestRender(2);
    }
    return secondarySectionRatio;
  }

  /** @param {boolean} [flipped] */
  function flipPrimaryPlane(flipped) {
    sectionFlipped = typeof flipped === 'boolean' ? flipped : !sectionFlipped;
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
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
    store.emit('sectionChanged', getState());
    return secondarySectionFlipped;
  }

  /** @param {'x' | 'y' | 'z'} axis */
  function setSectionAxis(axis) {
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return sectionAxis;
    sectionAxis = axis;
    secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
      applyClippingPlanes();
    }
    store.emit('sectionChanged', getState());
    return sectionAxis;
  }

  /** @param {number} degrees @param {{ snap?: boolean, step?: number } | boolean} [options] */
  function setSectionTilt(degrees, options) {
    const snap = options === true || Boolean(options && options.snap);
    const step = (options && typeof options === 'object' && typeof options.step === 'number') ? options.step : 15;
    sectionTiltDeg = snap ? snapSectionTilt(degrees, step) : clampSectionTilt(degrees);
    if (isSectionActive) updateSectionPlane();
    store.emit('sectionChanged', getState());
    return sectionTiltDeg;
  }

  /** @param {THREE.Box3} box */
  function setSectionBox(box) {
    if (!box || box.isEmpty()) return;
    sectionBox.copy(box);
    if (isSectionActive) {
      updateSectionPlane();
      rebuildSectionStencilMeshes();
    }
  }

  /** @param {boolean} active */
  function highlightSectionGizmo(active) {
    isGizmoHovered = Boolean(active);
    if (primaryHelperMesh && glassMatIdle && glassMatHover) {
      primaryHelperMesh.material = isGizmoHovered ? glassMatHover : glassMatIdle;
    }
    requestRender(2);
  }

  function getCurrentOffsetMm() {
    if (sectionBox.isEmpty()) return 0;
    const center = sectionBox.getCenter(new THREE.Vector3());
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
    if (btnX && btnX.classList) btnX.classList.toggle('active', sectionAxis === 'x');
    if (btnY && btnY.classList) btnY.classList.toggle('active', sectionAxis === 'y');
    if (btnZ && btnZ.classList) btnZ.classList.toggle('active', sectionAxis === 'z');

    const btnFlip = document.getElementById('btn-sec-flip');
    if (btnFlip && btnFlip.classList) btnFlip.classList.toggle('active', Boolean(sectionFlipped));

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
      offsetVal.textContent = `${sectionAxis.toUpperCase()}: ${sign}${offsetInUnit.toFixed(unitMeta.decimals)} ${unitMeta.label}`;
    }

    const dualSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-dual-slider'));
    if (dualSlider) {
      dualSlider.value = String(Math.round(secondarySectionRatio * 1000) / 10);
    }

    const dualOffsetVal = document.getElementById('sec-dual-offset-val');
    if (dualOffsetVal) {
      dualOffsetVal.textContent = `${Math.round(secondarySectionRatio * 100)}%`;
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
     */
    const addListener = (el, type, handler) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener(type, handler);
      cleanups.push(() => {
        if (typeof el.removeEventListener === 'function') {
          el.removeEventListener(type, handler);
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

      const onPointerDown = (ev) => {
        const pe = /** @type {any} */ (ev);
        if (!isSectionActive) return;
        const targets = collectHitTargets();
        if (targets.length === 0) return;
        if (typeof pe.button === 'number' && pe.button !== 0) return;
        if (!buildRay(pe)) return;
        const hits = raycaster.intersectObjects(targets, true);
        if (hits.length > 0) {
          activeDragPlane = resolveHitPlaneRole(hits[0].object);
          isDraggingGizmo = true;
          activePointerId = typeof pe.pointerId === 'number' ? pe.pointerId : null;
          const controls = ctx.getControls ? ctx.getControls() : null;
          if (controls) controls.enabled = false;
          highlightSectionGizmo(true);
          if (activePointerId !== null && typeof (/** @type {any} */ (canvasEl)).setPointerCapture === 'function') {
            try { (/** @type {any} */ (canvasEl)).setPointerCapture(activePointerId); } catch (_) { /* ignore */ }
          }
          if (typeof pe.stopPropagation === 'function') pe.stopPropagation();
        }
      };

      const onPointerMove = (ev) => {
        const pe = /** @type {any} */ (ev);
        if (!isSectionActive) return;
        const targets = collectHitTargets();
        if (targets.length === 0 && !isDraggingGizmo) return;
        if (!buildRay(pe)) return;
        if (isDraggingGizmo) {
          dragSectionGizmoWithRay(raycaster, activeDragPlane);
          syncDomFromState();
          return;
        }
        const hits = raycaster.intersectObjects(targets, true);
        const hovered = hits.length > 0;
        if (hovered !== isGizmoHovered) {
          highlightSectionGizmo(hovered);
        }
      };

      const finishDrag = () => {
        if (!isDraggingGizmo) return;
        isDraggingGizmo = false;
        activeDragPlane = 'primary';
        const controls = ctx.getControls ? ctx.getControls() : null;
        if (controls) controls.enabled = true;
        highlightSectionGizmo(false);
        if (activePointerId !== null && typeof (/** @type {any} */ (canvasEl)).releasePointerCapture === 'function') {
          try { (/** @type {any} */ (canvasEl)).releasePointerCapture(activePointerId); } catch (_) { /* ignore */ }
        }
        activePointerId = null;
        syncDomFromState();
      };

      addListener(canvasEl, 'pointerdown', onPointerDown);
      addListener(canvasEl, 'pointermove', onPointerMove);
      addListener(canvasEl, 'pointerup', finishDrag);
      addListener(canvasEl, 'pointercancel', finishDrag);
    }

    boundCanvasEl = canvasEl || null;
    domGizmoCleanup = () => {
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
    const min = sectionBox.min[sectionAxis];
    const max = sectionBox.max[sectionAxis];
    const range = max - min;
    if (range <= 1e-6) return false;
    sectionRatio = Math.max(0, Math.min(1, (center[sectionAxis] + offsetMm - min) / range));
    if (isSectionActive) updateSectionPlane();
    return true;
  }

  function getState() {
    return {
      isSectionActive: Boolean(isSectionActive),
      active: Boolean(isDualSectionActive),
      dual: Boolean(isDualSectionActive),
      sectionAxis,
      primaryAxis: sectionAxis,
      sectionFlipped: Boolean(sectionFlipped),
      sectionRatio,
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
    store.on('explodeChanged', () => {
      if (isSectionActive) syncSectionStencilTransforms();
    })
  );
  unsubscribers.push(
    store.on('visibilityChanged', () => {
      if (isSectionActive) rebuildSectionStencilMeshes();
    })
  );
  unsubscribers.push(
    store.on('ghostChanged', () => {
      if (isSectionActive) rebuildSectionStencilMeshes();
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
    getActiveSectionPlanes,
    getState,
    setSectionBox,
    toggleSectionView,
    toggleDualSectionPlane,
    setSectionAxis,
    setPrimaryOffset,
    setSecondaryOffset,
    setSecondarySectionOffset: setSecondaryOffset,
    flipPrimaryPlane,
    flipSecondaryPlane,
    setSectionTilt,
    snapSectionTilt,
    getSectionTilt: () => sectionTiltDeg,
    setCapVisible,
    isCapVisible,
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
    getCapMeshes: () => ({ primaryCapMesh, secondaryCapMesh }),
    getHelperMeshes: () => ({ primaryHelperMesh, secondaryHelperMesh }),
    getPlanes: () => ({ primaryPlane, secondaryPlane }),
    setDragging: (val) => { isDraggingGizmo = Boolean(val); },
    isDragging: () => isDraggingGizmo,
    isHovered: () => isGizmoHovered,
    dispose,
    convertFromMm
  };
}
