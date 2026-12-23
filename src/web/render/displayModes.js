/**
 * QuickLook CAD Studio v4.5 - Display Modes Engine (ES module, Three.js 0.187.0)
 *
 * Single authoritative setDisplayMode(mode) supporting:
 *   'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra' | 'xray_all'
 *
 * Enhancements:
 * - 4 calibrated procedural Matcap presets ('industrial_clay', 'red_wax', 'chrome_inspect', 'studio_ceramic').
 * - Configurable Zebra striping (frequency + horizontal/vertical orientation).
 * - Technical Fresnel edge-enhanced X-Ray All shader respecting section clippingPlanes.
 * - Safely converts hex strings via new THREE.Color(hex) (zero black meshes on custom colors!).
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';

/** @typedef {'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra' | 'xray_all'} DisplayMode */
/** @typedef {'industrial_clay' | 'red_wax' | 'chrome_inspect' | 'studio_ceramic'} MatcapPresetName */
/** @typedef {'horizontal' | 'vertical'} ZebraOrientation */

/** @type {readonly DisplayMode[]} */
export const VALID_DISPLAY_MODES = Object.freeze([
  'shaded_edges',
  'shaded',
  'wireframe',
  'hlr',
  'matcap',
  'zebra',
  'xray_all'
]);

/** @type {readonly MatcapPresetName[]} */
export const MATCAP_PRESETS = Object.freeze([
  'industrial_clay',
  'red_wax',
  'chrome_inspect',
  'studio_ceramic'
]);

const MATCAP_PRESET_CONFIG = Object.freeze({
  industrial_clay: {
    clayBase: 0x9a7b62,
    clayHighlight: 0xf5e6d8,
    clayShadow: 0x2d2420,
    rimColor: 0xe2c7b0,
    specPower: 28.0,
    specStrength: 0.38,
    fresnelStrength: 0.45,
    metalSheen: 0.0
  },
  red_wax: {
    clayBase: 0x9c2c24,
    clayHighlight: 0xffb3a1,
    clayShadow: 0x2a0808,
    rimColor: 0xff6b57,
    specPower: 42.0,
    specStrength: 0.55,
    fresnelStrength: 0.52,
    metalSheen: 0.05
  },
  chrome_inspect: {
    clayBase: 0x8ea0b5,
    clayHighlight: 0xffffff,
    clayShadow: 0x0d1420,
    rimColor: 0xdbeafe,
    specPower: 96.0,
    specStrength: 0.92,
    fresnelStrength: 0.65,
    metalSheen: 1.0
  },
  studio_ceramic: {
    clayBase: 0xd8dee6,
    clayHighlight: 0xffffff,
    clayShadow: 0x475569,
    rimColor: 0xf8fafc,
    specPower: 64.0,
    specStrength: 0.65,
    fresnelStrength: 0.38,
    metalSheen: 0.15
  }
});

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
/** @type {THREE.ShaderMaterial | null} */
let _xrayMaterial = null;

/**
 * Resolve and update the shared procedural Matcap ShaderMaterial for any of the 4 presets.
 * @param {string} [presetName='industrial_clay']
 */
export function getMatcapDisplayMaterial(presetName = 'industrial_clay') {
  const key = MATCAP_PRESETS.includes(/** @type {MatcapPresetName} */ (presetName))
    ? /** @type {MatcapPresetName} */ (presetName)
    : 'industrial_clay';
  const cfg = MATCAP_PRESET_CONFIG[key];

  if (!_matcapMaterial) {
    _matcapMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uClayBase: { value: new THREE.Color(cfg.clayBase) },
        uClayHighlight: { value: new THREE.Color(cfg.clayHighlight) },
        uClayShadow: { value: new THREE.Color(cfg.clayShadow) },
        uRimColor: { value: new THREE.Color(cfg.rimColor) },
        uSpecPower: { value: cfg.specPower },
        uSpecStrength: { value: cfg.specStrength },
        uFresnelStrength: { value: cfg.fresnelStrength },
        uMetalSheen: { value: cfg.metalSheen }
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
        uniform float uSpecPower;
        uniform float uSpecStrength;
        uniform float uFresnelStrength;
        uniform float uMetalSheen;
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
          float spec = pow(max(dot(n, halfVec), 0.0), uSpecPower) * uSpecStrength;
          float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.0) * uFresnelStrength;
          float hemi = n.y * 0.5 + 0.5;
          vec3 col = mix(uClayShadow, uClayBase, smoothstep(0.0, 0.85, keyDiff + fillDiff + hemi * 0.25));
          if (uMetalSheen > 0.01) {
            vec3 refl = reflect(-v, n);
            float horizonBand = smoothstep(-0.16, 0.22, refl.y);
            float studioStrip = pow(max(0.0, 1.0 - abs(refl.y - 0.55) * 3.5), 2.0);
            vec3 chromeCol = mix(uClayShadow, uClayHighlight, horizonBand * 0.68 + studioStrip * 0.45);
            col = mix(col, chromeCol, clamp(uMetalSheen, 0.0, 1.0));
          }
          col = mix(col, uClayHighlight, clamp(spec + keyDiff * 0.24, 0.0, 1.0));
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
  } else {
    _matcapMaterial.uniforms.uClayBase.value.setHex(cfg.clayBase);
    _matcapMaterial.uniforms.uClayHighlight.value.setHex(cfg.clayHighlight);
    _matcapMaterial.uniforms.uClayShadow.value.setHex(cfg.clayShadow);
    _matcapMaterial.uniforms.uRimColor.value.setHex(cfg.rimColor);
    _matcapMaterial.uniforms.uSpecPower.value = cfg.specPower;
    _matcapMaterial.uniforms.uSpecStrength.value = cfg.specStrength;
    _matcapMaterial.uniforms.uFresnelStrength.value = cfg.fresnelStrength;
    _matcapMaterial.uniforms.uMetalSheen.value = cfg.metalSheen;
  }

  _matcapMaterial.userData.matcapPreset = key;
  return _matcapMaterial;
}

/**
 * @param {{ frequency?: number, orientation?: ZebraOrientation }} [options]
 */
export function getZebraDisplayMaterial(options) {
  if (!_zebraMaterial) {
    _zebraMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uStripeFreq: { value: 22.0 },
        uOrientation: { value: 0.0 },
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
        uniform float uOrientation;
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
          float axisCoord = uOrientation > 0.5 ? (r.x + r.y * 0.25) : (r.y + r.x * 0.35);
          float wave = sin(axisCoord * uStripeFreq);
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
  }

  if (options && typeof options === 'object') {
    if (typeof options.frequency === 'number' && Number.isFinite(options.frequency)) {
      _zebraMaterial.uniforms.uStripeFreq.value = Math.max(4.0, Math.min(80.0, options.frequency));
    }
    if (options.orientation === 'horizontal' || options.orientation === 'vertical') {
      _zebraMaterial.uniforms.uOrientation.value = options.orientation === 'vertical' ? 1.0 : 0.0;
    }
  }
  return _zebraMaterial;
}

/**
 * Fresnel edge-enhanced translucent technical X-Ray shader respecting section clippingPlanes.
 * @param {boolean} [isLight=false]
 */
export function getXrayDisplayMaterial(isLight = false) {
  const coreHex = isLight ? 0x2563eb : 0x38bdf8;
  const rimHex = isLight ? 0x1e3a8a : 0xbae6fd;

  if (!_xrayMaterial) {
    _xrayMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uCoreColor: { value: new THREE.Color(coreHex) },
        uRimColor: { value: new THREE.Color(rimHex) },
        uCoreOpacity: { value: isLight ? 0.10 : 0.08 },
        uRimOpacity: { value: isLight ? 0.82 : 0.78 }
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
        uniform vec3 uCoreColor;
        uniform vec3 uRimColor;
        uniform float uCoreOpacity;
        uniform float uRimOpacity;
        varying vec3 vViewNormal;
        varying vec3 vViewPosition;
        void main() {
          #include <clipping_planes_fragment>
          vec3 n = normalize(vViewNormal);
          vec3 v = normalize(vViewPosition);
          float ndv = clamp(abs(dot(n, v)), 0.0, 1.0);
          float fresnel = pow(1.0 - ndv, 2.2);
          vec3 col = mix(uCoreColor, uRimColor, fresnel);
          float alpha = clamp(mix(uCoreOpacity, uRimOpacity, fresnel), 0.04, 0.92);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      clipping: true
    });
    _xrayMaterial.userData.isXrayDisplayShader = true;
  } else {
    _xrayMaterial.uniforms.uCoreColor.value.setHex(coreHex);
    _xrayMaterial.uniforms.uRimColor.value.setHex(rimHex);
    _xrayMaterial.uniforms.uCoreOpacity.value = isLight ? 0.10 : 0.08;
    _xrayMaterial.uniforms.uRimOpacity.value = isLight ? 0.82 : 0.78;
  }
  return _xrayMaterial;
}

/** @param {boolean} isLight */
export function getHlrDisplayMaterial(isLight) {
  const bgHex = isLight ? 0xf8fafc : 0x111317;
  if (!_hlrMaterial) {
    _hlrMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(bgHex),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });
    _hlrMaterial.userData.isHlrDisplayMaterial = true;
    _hlrMaterial.userData.isDisplayModeOverride = true;
  } else {
    _hlrMaterial.color.setHex(bgHex);
    _hlrMaterial.userData.isDisplayModeOverride = true;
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
  if (_xrayMaterial) {
    _xrayMaterial.dispose();
    _xrayMaterial = null;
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
 *   getMaterialPipeline?: () => (any | null),
 *   isRealViewActive?: () => boolean,
 *   onRealViewDisplayModeSync?: (mode: DisplayMode) => void,
 *   requestRender?: (frames?: number) => void
 * }} [deps]
 */
export function createDisplayModes(deps = {}) {
  const store = deps.store || cadStore;
  const requestRender = deps.requestRender || (() => {});
  const getMaterialPipeline = () => (typeof deps.getMaterialPipeline === 'function' ? deps.getMaterialPipeline() : null);

  /** @type {DisplayMode} */
  let currentMode = /** @type {DisplayMode} */ (store.get('displayMode') || 'shaded_edges');
  let isWireframeActive = currentMode === 'wireframe';
  let isEdgesActive = currentMode === 'shaded_edges' || currentMode === 'hlr';
  /** @type {MatcapPresetName} */
  let activeMatcapPreset = MATCAP_PRESETS.includes(store.get('matcapPreset'))
    ? store.get('matcapPreset')
    : 'industrial_clay';
  let zebraFrequency = 22.0;
  /** @type {ZebraOrientation} */
  let zebraOrientation = 'horizontal';

  /**
   * Select one of the 4 procedural Matcap presets ('industrial_clay' | 'red_wax' | 'chrome_inspect' | 'studio_ceramic').
   * @param {string} name
   * @param {{ activate?: boolean }} [opts]
   * @returns {MatcapPresetName | null}
   */
  function setMatcapPreset(name, opts = {}) {
    const normalized = String(name || '').trim().toLowerCase();
    if (!MATCAP_PRESETS.includes(/** @type {MatcapPresetName} */ (normalized))) {
      return null;
    }
    activeMatcapPreset = /** @type {MatcapPresetName} */ (normalized);
    getMatcapDisplayMaterial(activeMatcapPreset);
    store.set('matcapPreset', activeMatcapPreset, { silent: true });
    if (opts && opts.activate && currentMode !== 'matcap') {
      setDisplayMode('matcap');
    } else {
      requestRender(3);
    }
    return activeMatcapPreset;
  }

  /** @returns {MatcapPresetName} */
  function getMatcapPreset() {
    return activeMatcapPreset;
  }

  /**
   * Configure Zebra curvature stripe frequency & reflection orientation.
   * Accepts both `orientation` and `direction` aliases.
   * @param {{ frequency?: number, orientation?: ZebraOrientation, direction?: ZebraOrientation }} [opts]
   * @returns {{ frequency: number, orientation: ZebraOrientation }}
   */
  function setZebraOptions(opts = {}) {
    if (opts && typeof opts === 'object') {
      if (typeof opts.frequency === 'number' && Number.isFinite(opts.frequency)) {
        zebraFrequency = Math.max(4.0, Math.min(80.0, opts.frequency));
      }
      const nextOrient = opts.orientation || opts.direction;
      if (nextOrient === 'horizontal' || nextOrient === 'vertical') {
        zebraOrientation = nextOrient;
      }
    }
    getZebraDisplayMaterial({ frequency: zebraFrequency, orientation: zebraOrientation });
    store.set('zebraOptions', { frequency: zebraFrequency, orientation: zebraOrientation }, { silent: true });
    requestRender(3);
    return { frequency: zebraFrequency, orientation: zebraOrientation };
  }

  /** @returns {{ frequency: number, orientation: ZebraOrientation }} */
  function getZebraOptions() {
    return { frequency: zebraFrequency, orientation: zebraOrientation };
  }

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

    const pipeline = getMaterialPipeline();
    if (pipeline && typeof pipeline.setDisplayModeProvider === 'function' && !Array.isArray(override.bodies)) {
      if (targetMode === 'xray_all') {
        pipeline.setDisplayModeProvider('xray_all', () => getXrayDisplayMaterial(isLight));
      } else if (targetMode === 'matcap') {
        pipeline.setDisplayModeProvider('matcap', () => getMatcapDisplayMaterial(activeMatcapPreset));
      } else if (targetMode === 'zebra') {
        pipeline.setDisplayModeProvider('zebra', () => getZebraDisplayMaterial({ frequency: zebraFrequency, orientation: zebraOrientation }));
      } else if (targetMode === 'hlr') {
        pipeline.setDisplayModeProvider('hlr', () => getHlrDisplayMaterial(isLight));
      } else if (targetMode === 'wireframe') {
        pipeline.setDisplayModeProvider('wireframe', null);
      } else {
        pipeline.setDisplayModeProvider(targetMode, null);
      }
    }

    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const baseMat = b.material || b.mesh.material;
      const edgeLines = b.edgeMesh || b.edgeLines || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
      const edgesMat = b.edgesMat || (edgeLines && edgeLines.material) || null;

      if (!pipeline || Array.isArray(override.bodies)) {
        // Fallback path when running standalone without MaterialPipeline
        if (baseMat && b.customColor && baseMat.color) {
          const resolved = resolveThreeColor(b.customColor);
          baseMat.color.copy(resolved);
        }

        if (targetMode === 'xray_all') {
          const xrayMat = getXrayDisplayMaterial(isLight);
          xrayMat.clippingPlanes = activeClips;
          b.mesh.material = xrayMat;
        } else if (targetMode === 'matcap' && !b.isGhosted) {
          const matcapMat = getMatcapDisplayMaterial(activeMatcapPreset);
          matcapMat.clippingPlanes = activeClips;
          b.mesh.material = matcapMat;
        } else if (targetMode === 'zebra' && !b.isGhosted) {
          const zebraMat = getZebraDisplayMaterial({ frequency: zebraFrequency, orientation: zebraOrientation });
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
      const userGridVis = store.get('gridVisible') !== undefined ? Boolean(store.get('gridVisible')) : true;
      gridHelper.visible = !rvActive && userGridVis && targetMode !== 'hlr';
    }
    const contactShadow = deps.getContactShadowMesh ? deps.getContactShadowMesh() : null;
    if (contactShadow && !rvActive) {
      const userShadowVis = store.get('contactShadowVisible') !== undefined ? Boolean(store.get('contactShadowVisible')) : true;
      contactShadow.visible = userShadowVis && targetMode !== 'hlr';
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

  /** @param {boolean} isLight */
  function refreshForTheme(isLight) {
    if (currentMode === 'hlr') {
      getHlrDisplayMaterial(isLight);
    } else if (currentMode === 'xray_all') {
      getXrayDisplayMaterial(isLight);
    }
    const bodies = deps.getModelBodies ? deps.getModelBodies() : (store.get('modelBodies') || []);
    for (const b of bodies) {
      if (!b || !b.mesh) continue;
      const edgeLines = b.edgeMesh || b.edgeLines || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
      const edgesMat = b.edgesMat || (edgeLines && edgeLines.material) || null;
      if (currentMode === 'hlr' && edgesMat && edgesMat.color) {
        edgesMat.color.setHex(isLight ? 0x0f172a : 0xe2e8f0);
        edgesMat.needsUpdate = true;
      }
    }
    if (currentMode === 'hlr' || currentMode === 'xray_all') {
      const pipeline = getMaterialPipeline();
      if (pipeline && typeof pipeline.setDisplayModeProvider === 'function') {
        if (currentMode === 'hlr') pipeline.setDisplayModeProvider('hlr', () => getHlrDisplayMaterial(isLight));
        else pipeline.setDisplayModeProvider('xray_all', () => getXrayDisplayMaterial(isLight));
      }
      requestRender(2);
    }
  }

  const unsubTheme = store.on('themeChanged', (payload) => {
    const t = payload && (payload.value || payload.theme);
    refreshForTheme(t === 'light');
  });

  function dispose() {
    if (typeof unsubTheme === 'function') unsubTheme();
    disposeDisplayModeMaterials();
  }

  return {
    MATCAP_PRESETS,
    setDisplayMode,
    refreshForTheme,
    getDisplayMode: () => currentMode,
    isWireframeActive: () => isWireframeActive,
    isEdgesActive: () => isEdgesActive,
    setMatcapPreset,
    getMatcapPreset,
    setZebraOptions,
    getZebraOptions,
    getXrayDisplayMaterial,
    applyBodyColor,
    dispose
  };
}
