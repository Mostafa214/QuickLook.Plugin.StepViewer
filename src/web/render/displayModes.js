/**
 * QuickLook CAD Studio v4 - Display Modes Engine (ES module, Three.js 0.187.0)
 *
 * Single authoritative setDisplayMode(mode) supporting:
 *   'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra'
 *
 * Fixes:
 * - Safely converts hex strings via new THREE.Color(hex) (zero black meshes on custom colors!).
 * - Syncs edge visibility, clipping planes, grid, contact shadow, and RealView state cleanly.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';

/** @typedef {'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra'} DisplayMode */

/** @type {readonly DisplayMode[]} */
export const VALID_DISPLAY_MODES = Object.freeze([
  'shaded_edges',
  'shaded',
  'wireframe',
  'hlr',
  'matcap',
  'zebra'
]);

/**
 * Safely convert any color representation (hex string '#ff6600', '0xff6600', number 0xff6600,
 * RGB array [r,g,b], or THREE.Color) into a valid THREE.Color without ever producing black on hex strings.
 *
 * @param {THREE.ColorRepresentation | number[] | null | undefined} input
 * @param {number} [fallbackHex=0xb8c0cc]
 * @returns {THREE.Color}
 */
export function resolveThreeColor(input, fallbackHex = 0xb8c0cc) {
  if (input instanceof THREE.Color) {
    return input.clone();
  }
  if (typeof input === 'number' && Number.isFinite(input)) {
    return new THREE.Color(input);
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.length > 0) {
      if (/^0x[0-9a-f]{6}$/i.test(trimmed)) {
        return new THREE.Color(parseInt(trimmed, 16));
      }
      // new THREE.Color('#ff6600') parses CSS hex strings natively and applies sRGB->linear when ColorManagement is enabled
      const c = new THREE.Color();
      try {
        c.set(trimmed);
        return c;
      } catch (_) {
        // fall through to fallback
      }
    }
  }
  if (Array.isArray(input) && input.length >= 3) {
    const r = Number(input[0]) > 1 ? Number(input[0]) / 255 : Number(input[0]);
    const g = Number(input[1]) > 1 ? Number(input[1]) / 255 : Number(input[1]);
    const b = Number(input[2]) > 1 ? Number(input[2]) / 255 : Number(input[2]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
    }
  }
  return new THREE.Color(fallbackHex);
}

/** @type {THREE.ShaderMaterial | null} */
let _matcapMaterial = null;
/** @type {THREE.ShaderMaterial | null} */
let _zebraMaterial = null;
/** @type {THREE.MeshBasicMaterial | null} */
let _hlrMaterial = null;

export function getMatcapDisplayMaterial() {
  if (_matcapMaterial) return _matcapMaterial;
  _matcapMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uClayBase: { value: new THREE.Color(0x9a7b62) },
      uClayHighlight: { value: new THREE.Color(0xf5e6d8) },
      uClayShadow: { value: new THREE.Color(0x2d2420) },
      uRimColor: { value: new THREE.Color(0xe2c7b0) }
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <clipping_planes_pars_vertex>
      varying vec3 vViewNormal;
      varying vec3 vViewPosition;
      void main() {
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        vViewNormal = normalize(transformedNormal);
        #include <begin_vertex>
        #include <project_vertex>
        vViewPosition = -mvPosition.xyz;
        #include <clipping_planes_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <clipping_planes_pars_fragment>
      uniform vec3 uClayBase;
      uniform vec3 uClayHighlight;
      uniform vec3 uClayShadow;
      uniform vec3 uRimColor;
      varying vec3 vViewNormal;
      varying vec3 vViewPosition;
      void main() {
        #include <clipping_planes_fragment>
        vec3 n = normalize(vViewNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 v = normalize(vViewPosition);
        vec3 keyDir = normalize(vec3(0.45, 0.72, 0.52));
        vec3 fillDir = normalize(vec3(-0.6, -0.35, 0.72));
        float keyDiff = max(dot(n, keyDir), 0.0);
        float fillDiff = max(dot(n, fillDir), 0.0) * 0.35;
        vec3 halfVec = normalize(keyDir + v);
        float spec = pow(max(dot(n, halfVec), 0.0), 28.0) * 0.38;
        float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.45;
        float hemi = n.y * 0.5 + 0.5;
        vec3 col = mix(uClayShadow, uClayBase, smoothstep(0.0, 0.85, keyDiff + fillDiff + hemi * 0.25));
        col = mix(col, uClayHighlight, clamp(spec + keyDiff * 0.28, 0.0, 1.0));
        col += uRimColor * fresnel;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
    clipping: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  });
  _matcapMaterial.userData.isMatcapDisplayShader = true;
  return _matcapMaterial;
}

export function getZebraDisplayMaterial() {
  if (_zebraMaterial) return _zebraMaterial;
  _zebraMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uStripeFreq: { value: 22.0 },
      uLightColor: { value: new THREE.Color(0xf8fafc) },
      uDarkColor: { value: new THREE.Color(0x0f172a) },
      uAccentColor: { value: new THREE.Color(0xf97316) }
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <clipping_planes_pars_vertex>
      varying vec3 vViewNormal;
      varying vec3 vViewPosition;
      void main() {
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        vViewNormal = normalize(transformedNormal);
        #include <begin_vertex>
        #include <project_vertex>
        vViewPosition = -mvPosition.xyz;
        #include <clipping_planes_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <clipping_planes_pars_fragment>
      uniform float uStripeFreq;
      uniform vec3 uLightColor;
      uniform vec3 uDarkColor;
      uniform vec3 uAccentColor;
      varying vec3 vViewNormal;
      varying vec3 vViewPosition;
      void main() {
        #include <clipping_planes_fragment>
        vec3 n = normalize(vViewNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 v = normalize(vViewPosition);
        vec3 r = reflect(-v, n);
        float wave = sin((r.y + r.x * 0.35) * uStripeFreq);
        float stripe = smoothstep(-0.15, 0.15, wave);
        float fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.5);
        vec3 col = mix(uDarkColor, uLightColor, stripe);
        col = mix(col, uAccentColor, fresnel * 0.28);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
    clipping: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  });
  _zebraMaterial.userData.isZebraDisplayShader = true;
  return _zebraMaterial;
}

/** @param {boolean} isLight */
export function getHlrDisplayMaterial(isLight) {
  const bgHex = isLight ? 0xf8fafc : 0x191c22;
  if (!_hlrMaterial) {
    _hlrMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(bgHex),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });
    _hlrMaterial.userData.isHlrDisplayMaterial = true;
  } else {
    _hlrMaterial.color.setHex(bgHex);
  }
  return _hlrMaterial;
}

export function disposeDisplayModeMaterials() {
  if (_matcapMaterial) {
    _matcapMaterial.dispose();
    _matcapMaterial = null;
  }
  if (_zebraMaterial) {
    _zebraMaterial.dispose();
    _zebraMaterial = null;
  }
  if (_hlrMaterial) {
    _hlrMaterial.dispose();
    _hlrMaterial = null;
  }
}

/**
 * Safely apply a custom hex/RGB color to a body's base material (zero black meshes on hex strings!).
 * @param {any} body
 * @param {THREE.ColorRepresentation | number[]} colorInput
 */
export function applyBodyColor(body, colorInput) {
  if (!body || !body.mesh) return null;
  const resolved = resolveThreeColor(colorInput);
  const mat = body.material || body.mesh.material;
  const mats = Array.isArray(mat) ? mat : (mat ? [mat] : []);
  for (const m of mats) {
    if (!m || !m.color) continue;
    m.vertexColors = false;
    m.color.copy(resolved);
    m.needsUpdate = true;
  }
  body.customColor = typeof colorInput === 'string' ? colorInput : ('#' + resolved.getHexString());
  if (body.mesh.userData) {
    body.mesh.userData.hasCustomMaterial = true;
  }
  return resolved;
}

/**
 * Create a DisplayModes controller bound to the render context.
 * @param {{
 *   store?: typeof cadStore,
 *   getModelBodies?: () => any[],
 *   getActiveSectionPlanes?: () => THREE.Plane[],
 *   getGridHelper?: () => (THREE.Object3D | null),
 *   getContactShadowMesh?: () => (THREE.Object3D | null),
 *   getRenderer?: () => (THREE.WebGLRenderer | null),
 *   isRealViewActive?: () => boolean,
 *   onRealViewDisplayModeSync?: (mode: DisplayMode) => void,
 *   requestRender?: (frames?: number) => void
 * }} [deps]
 */
export function createDisplayModes(deps = {}) {
  const store = deps.store || cadStore;
  const requestRender = deps.requestRender || (() => {});

  /** @type {DisplayMode} */
  let currentMode = /** @type {DisplayMode} */ (store.get('displayMode') || 'shaded_edges');
  let isWireframeActive = currentMode === 'wireframe';
  let isEdgesActive = currentMode === 'shaded_edges' || currentMode === 'hlr';

  /**
   * Authoritative display mode switcher.
   * @param {string} mode
   * @param {{ bodies?: any[], isLight?: boolean, activeClips?: THREE.Plane[] }} [override]
   * @returns {DisplayMode}
   */
  function setDisplayMode(mode, override = {}) {
    const normalized = String(mode || '').trim().toLowerCase();
    /** @type {DisplayMode} */
    const targetMode = VALID_DISPLAY_MODES.includes(/** @type {DisplayMode} */ (normalized))
      ? /** @type {DisplayMode} */ (normalized)
      : 'shaded_edges';

    currentMode = targetMode;
    isWireframeActive = targetMode === 'wireframe';
    isEdgesActive = targetMode === 'shaded_edges' || targetMode === 'hlr';

    const isLight = typeof override.isLight === 'boolean'
      ? override.isLight
      : store.get('theme') === 'light';

    const activeClips = Array.isArray(override.activeClips)
      ? override.activeClips
      : (deps.getActiveSectionPlanes ? deps.getActiveSectionPlanes() : []);

    const bodies = Array.isArray(override.bodies)
      ? override.bodies
      : (deps.getModelBodies ? deps.getModelBodies() : (store.get('modelBodies') || []));

    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const baseMat = b.material || b.mesh.material;
      const edgeLines = b.edgeMesh || b.edgeLines || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
      const edgesMat = b.edgesMat || (edgeLines && edgeLines.material) || null;

      // Ensure custom hex colors on baseMat are always valid THREE.Color instances (never black)
      if (baseMat && b.customColor && baseMat.color) {
        const resolved = resolveThreeColor(b.customColor);
        baseMat.color.copy(resolved);
      }

      if (targetMode === 'matcap' && !b.isGhosted) {
        const matcapMat = getMatcapDisplayMaterial();
        matcapMat.clippingPlanes = activeClips;
        b.mesh.material = matcapMat;
      } else if (targetMode === 'zebra' && !b.isGhosted) {
        const zebraMat = getZebraDisplayMaterial();
        zebraMat.clippingPlanes = activeClips;
        b.mesh.material = zebraMat;
      } else if (targetMode === 'hlr' && !b.isGhosted) {
        const hlrMat = getHlrDisplayMaterial(isLight);
        hlrMat.clippingPlanes = activeClips;
        b.mesh.material = hlrMat;
      } else if (baseMat) {
        baseMat.wireframe = isWireframeActive;
        baseMat.clippingPlanes = activeClips;
        baseMat.needsUpdate = true;
        b.mesh.material = baseMat;
      }

      if (edgeLines) {
        edgeLines.visible = isEdgesActive && !isWireframeActive;
      }
      if (edgesMat) {
        if (targetMode === 'hlr') {
          if (edgesMat.color) edgesMat.color.setHex(isLight ? 0x0f172a : 0xe2e8f0);
          edgesMat.opacity = b.isGhosted ? 0.45 : 1.0;
        } else {
          if (edgesMat.color) edgesMat.color.setHex(0x0f172a);
          edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
        }
        edgesMat.clippingPlanes = activeClips;
        edgesMat.needsUpdate = true;
      }
    }

    const rvActive = deps.isRealViewActive ? Boolean(deps.isRealViewActive()) : false;
    const gridHelper = deps.getGridHelper ? deps.getGridHelper() : null;
    if (gridHelper) {
      gridHelper.visible = !rvActive && targetMode !== 'hlr';
    }
    const contactShadow = deps.getContactShadowMesh ? deps.getContactShadowMesh() : null;
    if (contactShadow && !rvActive) {
      contactShadow.visible = targetMode !== 'hlr';
    }

    if (deps.onRealViewDisplayModeSync) {
      deps.onRealViewDisplayModeSync(targetMode);
    }

    store.set('displayMode', targetMode);

    const renderer = deps.getRenderer ? deps.getRenderer() : null;
    if (renderer && renderer.shadowMap) {
      renderer.shadowMap.needsUpdate = true;
    }
    requestRender(3);
    return currentMode;
  }

  return {
    setDisplayMode,
    getDisplayMode: () => currentMode,
    isWireframeActive: () => isWireframeActive,
    isEdgesActive: () => isEdgesActive,
    applyBodyColor,
    dispose: disposeDisplayModeMaterials
  };
}
