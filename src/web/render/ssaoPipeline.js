/**
 * QuickLook CAD Studio v4 - WebGL2 MSAA + AgX + Normal-Aware SSAO Pipeline (Three.js 0.187.0)
 *
 * Architecture:
 * 1. Color pass: WebGL2 4x MSAA HalfFloatType RenderTarget (samples: Math.min(4, maxSamples),
 *    stencilBuffer: true, NO depthTexture on the MSAA FBO so ANGLE D3D11 never fails FBO completeness).
 * 2. Depth prepass: 1x non-MSAA RenderTarget with DepthTexture for SSAO depth sampling.
 * 3. SSAO pass: Reconstructs view-space normals via dFdx/dFdy (zero flat-face self-occlusion banding)
 *    with scale-relative sample radius.
 * 4. Bilateral blur + AgX composite pass: Edge-preserving depth-aware bilateral blur finished with
 *    #include <tonemapping_fragment> and #include <colorspace_fragment>.
 * 5. Automatically bypasses SSAO during wireframe / hlr display modes and exposes renderOffscreen()
 *    for Capture Studio to render with full SSAO + AgX.
 */

import * as THREE from 'three';
import { cadStore } from '../core/cadStore.js';

export const SSAO_AUTO_TRIANGLE_THRESHOLD = 150000;

export const SSAO_FULLSCREEN_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const SSAO_OCCLUSION_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform float uIsOrtho;
  uniform float uAoIntensity;
  uniform float uAoRadiusPx;
  uniform float uModelRadius;
  uniform mat4 uInvProjection;

  varying vec2 vUv;

  float linearizeDepth(float d) {
    if (uIsOrtho > 0.5) {
      return mix(uCameraNear, uCameraFar, d);
    }
    float z = d * 2.0 - 1.0;
    return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-4);
  }

  vec3 reconstructViewPos(vec2 uv, float rawDepth) {
    vec4 ndc = vec4(uv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
    vec4 viewPos = uInvProjection * ndc;
    return viewPos.xyz / max(abs(viewPos.w), 1e-6) * sign(viewPos.w == 0.0 ? 1.0 : viewPos.w);
  }

  void main() {
    float centerRaw = texture2D(tDepth, vUv).r;
    if (centerRaw >= 0.99995) {
      gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
      return;
    }

    vec3 centerPos = reconstructViewPos(vUv, centerRaw);
    // Reconstruct geometric view-space normal via screen-space derivatives (zero flat-face self-occlusion)
    vec3 dpdx = dFdx(centerPos);
    vec3 dpdy = dFdy(centerPos);
    vec3 viewNormal = normalize(cross(dpdx, dpdy));

    float scaleRef = max(uModelRadius, 1.0);
    float worldRadius = clamp(scaleRef * 0.06, 0.15, scaleRef * 0.18);
    float bias = worldRadius * 0.035;

    vec2 texel = uAoRadiusPx / max(uResolution, vec2(1.0));
    float occ = 0.0;

    vec2 taps[12];
    taps[0]  = vec2( 1.000,  0.000);
    taps[1]  = vec2(-1.000,  0.000);
    taps[2]  = vec2( 0.000,  1.000);
    taps[3]  = vec2( 0.000, -1.000);
    taps[4]  = vec2( 0.707,  0.707);
    taps[5]  = vec2(-0.707,  0.707);
    taps[6]  = vec2( 0.707, -0.707);
    taps[7]  = vec2(-0.707, -0.707);
    taps[8]  = vec2( 0.450,  0.220);
    taps[9]  = vec2(-0.450,  0.220);
    taps[10] = vec2( 0.220, -0.450);
    taps[11] = vec2(-0.220, -0.450);

    for (int i = 0; i < 12; i++) {
      vec2 sampleUv = clamp(vUv + taps[i] * texel, vec2(0.001), vec2(0.999));
      float sRaw = texture2D(tDepth, sampleUv).r;
      if (sRaw >= 0.99995) continue;

      vec3 samplePos = reconstructViewPos(sampleUv, sRaw);
      vec3 diffVec = samplePos - centerPos;
      float dist = length(diffVec);
      if (dist <= 1e-5 || dist > worldRadius) continue;

      vec3 dir = diffVec / dist;
      float ndotl = max(0.0, dot(viewNormal, dir) - 0.08);
      float rangeFalloff = 1.0 - smoothstep(bias, worldRadius, dist);
      occ += ndotl * rangeFalloff;
    }

    float ao = 1.0 - clamp((occ / 12.0) * uAoIntensity * 2.2, 0.0, 0.62);
    gl_FragColor = vec4(ao, ao, ao, 1.0);
  }
`;

export const SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tAo;
  uniform sampler2D tDepth;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform float uIsOrtho;
  uniform float uModelRadius;

  varying vec2 vUv;

  float linearizeDepth(float d) {
    if (uIsOrtho > 0.5) {
      return mix(uCameraNear, uCameraFar, d);
    }
    float z = d * 2.0 - 1.0;
    return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-4);
  }

  void main() {
    vec4 baseCol = texture2D(tColor, vUv);
    float centerRaw = texture2D(tDepth, vUv).r;
    if (centerRaw >= 0.99995) {
      gl_FragColor = baseCol;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }

    float centerDepth = linearizeDepth(centerRaw);
    float depthSigma = max(uModelRadius * 0.025, 0.1);
    vec2 texel = 1.0 / max(uResolution, vec2(1.0));

    float aoSum = 0.0;
    float weightSum = 0.0;

    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        vec2 offset = vec2(float(x), float(y)) * texel * 1.25;
        vec2 sUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));
        float sRaw = texture2D(tDepth, sUv).r;
        float sDepth = linearizeDepth(sRaw);
        float spatialW = exp(-float(x * x + y * y) * 0.25);
        float depthDiff = abs(sDepth - centerDepth) / depthSigma;
        float depthW = exp(-depthDiff * depthDiff);
        float w = spatialW * depthW;
        aoSum += texture2D(tAo, sUv).r * w;
        weightSum += w;
      }
    }

    float blurredAo = aoSum / max(weightSum, 1e-4);
    gl_FragColor = vec4(baseCol.rgb * blurredAo, baseCol.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Determine if SSAO should be bypassed for the given display mode.
 * @param {string} displayMode
 */
export function shouldBypassSsaoForDisplayMode(displayMode) {
  const mode = String(displayMode || '').toLowerCase();
  return mode === 'wireframe' || mode === 'hlr';
}

/**
 * Create a self-contained WebGL2 MSAA + AgX + Normal-Aware SSAO pipeline.
 * @param {{ store?: typeof cadStore, requestRender?: (frames?: number) => void }} [deps]
 */
export function createSsaoPipeline(deps = {}) {
  const store = deps.store || cadStore;
  const requestRender = deps.requestRender || (() => {});

  /** @type {boolean | null} */
  let manualOverride = null;
  let enabled = false;
  let lastTriangleCount = 0;
  let modelRadius = 50.0;
  /** @type {boolean | null} */
  let hardwareSupported = null;

  /** @type {THREE.WebGLRenderTarget | null} */
  let msaaColorTarget = null;
  /** @type {THREE.WebGLRenderTarget | null} */
  let depthPrepassTarget = null;
  /** @type {THREE.WebGLRenderTarget | null} */
  let aoTarget = null;
  /** @type {THREE.ShaderMaterial | null} */
  let aoMaterial = null;
  /** @type {THREE.ShaderMaterial | null} */
  let compositeMaterial = null;
  /** @type {THREE.MeshDepthMaterial | null} */
  let depthOverrideMaterial = null;
  /** @type {THREE.PlaneGeometry | null} */
  let quadGeom = null;
  /** @type {THREE.Scene | null} */
  let aoScene = null;
  /** @type {THREE.Scene | null} */
  let compositeScene = null;
  /** @type {THREE.OrthographicCamera | null} */
  let quadCamera = null;

  const invProjMatrix = new THREE.Matrix4();

  function getState() {
    return {
      enabled: Boolean(enabled),
      manualOverride,
      mode: manualOverride === null ? 'auto' : 'manual',
      triangleCount: lastTriangleCount,
      autoThreshold: SSAO_AUTO_TRIANGLE_THRESHOLD,
      hardwareSupported: hardwareSupported !== false,
      modelRadius
    };
  }

  /**
   * @param {number} [triangleCount]
   * @param {boolean} [isRealViewActive]
   */
  function evaluateAutoSsao(triangleCount, isRealViewActive = false) {
    if (typeof triangleCount === 'number' && Number.isFinite(triangleCount) && triangleCount >= 0) {
      lastTriangleCount = triangleCount;
    }
    const prev = enabled;
    if (manualOverride !== null) {
      enabled = Boolean(manualOverride);
    } else {
      enabled = Boolean(
        isRealViewActive &&
        lastTriangleCount > 0 &&
        lastTriangleCount < SSAO_AUTO_TRIANGLE_THRESHOLD
      );
    }
    if (prev !== enabled) {
      store.set('ssaoEnabled', enabled, { silent: true });
      store.emit('ssaoChanged', getState());
      requestRender(3);
    }
    return enabled;
  }

  /**
   * @param {boolean | 'auto' | null | undefined} enable
   * @param {boolean} [isRealViewActive]
   */
  function setEnabled(enable, isRealViewActive = false) {
    if (enable === null || enable === 'auto' || enable === undefined) {
      manualOverride = null;
      return evaluateAutoSsao(undefined, isRealViewActive);
    }
    manualOverride = Boolean(enable);
    enabled = Boolean(enable);
    store.set('ssaoEnabled', enabled, { silent: true });
    store.emit('ssaoChanged', getState());
    requestRender(3);
    return enabled;
  }

  /** @param {number} radius */
  function setModelRadius(radius) {
    if (typeof radius === 'number' && Number.isFinite(radius) && radius > 0) {
      modelRadius = radius;
    }
  }

  /** @param {THREE.WebGLRenderer | null} renderer */
  function canUseWebGL2Ssao(renderer) {
    if (hardwareSupported === false) return false;
    if (!renderer || !renderer.capabilities) return false;
    const supported = Boolean(
      renderer.capabilities.isWebGL2 &&
      typeof THREE.DepthTexture === 'function' &&
      typeof THREE.WebGLRenderTarget === 'function' &&
      typeof THREE.ShaderMaterial === 'function'
    );
    hardwareSupported = supported;
    return supported;
  }

  /**
   * Ensure WebGL2 MSAA color FBO (no depthTexture!) + 1x non-MSAA depth prepass FBO + AO FBO exist.
   * @param {THREE.WebGLRenderer} renderer
   * @param {number} width
   * @param {number} height
   */
  function ensureResources(renderer, width, height) {
    if (!canUseWebGL2Ssao(renderer)) return false;

    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const maxSamples = (renderer.capabilities && typeof renderer.capabilities.maxSamples === 'number')
      ? renderer.capabilities.maxSamples
      : 4;
    const msaaSamples = Math.min(4, Math.max(0, maxSamples));

    if (!msaaColorTarget) {
      // WebGL2-safe 4x MSAA HalfFloatType color FBO: stencilBuffer: true, NO depthTexture!
      msaaColorTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        samples: msaaSamples,
        stencilBuffer: true,
        depthBuffer: true
      });
    } else if (msaaColorTarget.width !== w || msaaColorTarget.height !== h) {
      msaaColorTarget.setSize(w, h);
    }

    if (!depthPrepassTarget) {
      // Paired 1x non-MSAA depth prepass target with DepthTexture for SSAO sampling
      const depthTex = new THREE.DepthTexture(w, h, THREE.UnsignedInt248Type);
      depthTex.format = THREE.DepthStencilFormat;
      depthTex.minFilter = THREE.NearestFilter;
      depthTex.magFilter = THREE.NearestFilter;

      depthPrepassTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat,
        samples: 0,
        stencilBuffer: true,
        depthBuffer: true,
        depthTexture: depthTex
      });
    } else if (depthPrepassTarget.width !== w || depthPrepassTarget.height !== h) {
      depthPrepassTarget.setSize(w, h);
    }

    if (!aoTarget) {
      aoTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        samples: 0,
        depthBuffer: false,
        stencilBuffer: false
      });
    } else if (aoTarget.width !== w || aoTarget.height !== h) {
      aoTarget.setSize(w, h);
    }

    if (!depthOverrideMaterial) {
      depthOverrideMaterial = new THREE.MeshDepthMaterial({
        side: THREE.DoubleSide
      });
    }

    if (!aoMaterial || !compositeMaterial) {
      quadGeom = new THREE.PlaneGeometry(2, 2);
      quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      aoMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tDepth: { value: depthPrepassTarget.depthTexture },
          uResolution: { value: new THREE.Vector2(w, h) },
          uCameraNear: { value: 0.1 },
          uCameraFar: { value: 50000.0 },
          uIsOrtho: { value: 1.0 },
          uAoIntensity: { value: 0.38 },
          uAoRadiusPx: { value: 7.0 },
          uModelRadius: { value: modelRadius },
          uInvProjection: { value: new THREE.Matrix4() }
        },
        vertexShader: SSAO_FULLSCREEN_VERTEX_SHADER,
        fragmentShader: SSAO_OCCLUSION_FRAGMENT_SHADER,
        depthTest: false,
        depthWrite: false
      });

      aoScene = new THREE.Scene();
      aoScene.add(new THREE.Mesh(quadGeom, aoMaterial));

      compositeMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tColor: { value: msaaColorTarget.texture },
          tAo: { value: aoTarget.texture },
          tDepth: { value: depthPrepassTarget.depthTexture },
          uResolution: { value: new THREE.Vector2(w, h) },
          uCameraNear: { value: 0.1 },
          uCameraFar: { value: 50000.0 },
          uIsOrtho: { value: 1.0 },
          uModelRadius: { value: modelRadius }
        },
        vertexShader: SSAO_FULLSCREEN_VERTEX_SHADER,
        fragmentShader: SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER,
        depthTest: false,
        depthWrite: false,
        toneMapped: true
      });

      compositeScene = new THREE.Scene();
      compositeScene.add(new THREE.Mesh(quadGeom, compositeMaterial));
    }

    aoMaterial.uniforms.tDepth.value = depthPrepassTarget.depthTexture;
    aoMaterial.uniforms.uResolution.value.set(w, h);
    compositeMaterial.uniforms.tColor.value = msaaColorTarget.texture;
    compositeMaterial.uniforms.tAo.value = aoTarget.texture;
    compositeMaterial.uniforms.tDepth.value = depthPrepassTarget.depthTexture;
    compositeMaterial.uniforms.uResolution.value.set(w, h);

    return true;
  }

  /**
   * Render a frame through the SSAO + AgX pipeline (or bypass cleanly when appropriate).
   * Supports offscreen targets for Capture Studio via options.target / options.width / options.height.
   *
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   * @param {{ displayMode?: string, target?: THREE.WebGLRenderTarget | null, width?: number, height?: number, forceSsao?: boolean, bypass?: boolean, modelRadius?: number }} [options]
   */
  function renderFrame(renderer, scene, camera, options = {}) {
    if (!renderer || !scene || !camera) return false;

    const displayMode = options.displayMode || store.get('displayMode') || 'shaded_edges';
    const activeClips = Array.isArray(renderer.clippingPlanes) ? renderer.clippingPlanes : [];
    const hasSectionClips = activeClips.some((p) => p && Math.abs(p.constant) < 1e8);
    const shouldBypass = Boolean(
      options.bypass ||
      shouldBypassSsaoForDisplayMode(displayMode) ||
      hasSectionClips ||
      (!enabled && !options.forceSsao)
    );

    const outTarget = options.target !== undefined ? options.target : renderer.getRenderTarget();

    if (shouldBypass) {
      renderer.setRenderTarget(outTarget);
      renderer.render(scene, camera);
      return false;
    }

    const dpr = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
    const size = new THREE.Vector2();
    if (typeof renderer.getSize === 'function') {
      renderer.getSize(size);
    } else {
      size.set(1280, 800);
    }
    const w = options.width || Math.max(1, Math.round(size.x * dpr));
    const h = options.height || Math.max(1, Math.round(size.y * dpr));

    if (!ensureResources(renderer, w, h)) {
      renderer.setRenderTarget(outTarget);
      renderer.render(scene, camera);
      return false;
    }

    const activeRadius = (typeof options.modelRadius === 'number' && options.modelRadius > 0)
      ? options.modelRadius
      : modelRadius;
    const camAny = /** @type {any} */ (camera);
    const isOrtho = Boolean(camAny.isOrthographicCamera);

    invProjMatrix.copy(camera.projectionMatrix).invert();

    aoMaterial.uniforms.uCameraNear.value = camAny.near ?? 0.1;
    aoMaterial.uniforms.uCameraFar.value = camAny.far ?? 50000.0;
    aoMaterial.uniforms.uIsOrtho.value = isOrtho ? 1.0 : 0.0;
    aoMaterial.uniforms.uModelRadius.value = activeRadius;
    aoMaterial.uniforms.uInvProjection.value.copy(invProjMatrix);

    compositeMaterial.uniforms.uCameraNear.value = camAny.near ?? 0.1;
    compositeMaterial.uniforms.uCameraFar.value = camAny.far ?? 50000.0;
    compositeMaterial.uniforms.uIsOrtho.value = isOrtho ? 1.0 : 0.0;
    compositeMaterial.uniforms.uModelRadius.value = activeRadius;

    const prevOverride = scene.overrideMaterial;
    const prevBackground = scene.background;

    try {
      // 1. 4x MSAA HalfFloatType color pass (linear HDR, no tone mapping yet)
      renderer.setRenderTarget(msaaColorTarget);
      renderer.render(scene, camera);

      // 2. 1x non-MSAA depth prepass into DepthTexture
      scene.background = null;
      scene.overrideMaterial = depthOverrideMaterial;
      renderer.setRenderTarget(depthPrepassTarget);
      renderer.render(scene, camera);
      scene.overrideMaterial = prevOverride;
      scene.background = prevBackground;

      // 3. Normal-aware SSAO pass
      renderer.setRenderTarget(aoTarget);
      renderer.render(aoScene, quadCamera);

      // 4. Bilateral blur + AgX tone mapping + sRGB output color space composite
      renderer.setRenderTarget(outTarget);
      renderer.render(compositeScene, quadCamera);
      return true;
    } catch (err) {
      scene.overrideMaterial = prevOverride;
      scene.background = prevBackground;
      hardwareSupported = false;
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[SsaoPipeline] Falling back to direct render:', err && err.message ? err.message : err);
      }
      renderer.setRenderTarget(outTarget);
      renderer.render(scene, camera);
      return false;
    }
  }

  /**
   * Capture Studio offscreen render hook with full SSAO + AgX.
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   * @param {THREE.WebGLRenderTarget | null} target
   * @param {{ width?: number, height?: number, displayMode?: string, modelRadius?: number }} [options]
   */
  function renderOffscreen(renderer, scene, camera, target, options = {}) {
    return renderFrame(renderer, scene, camera, {
      ...options,
      target,
      forceSsao: Boolean(enabled)
    });
  }

  /**
   * @param {number} width
   * @param {number} height
   */
  function resize(width, height) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (msaaColorTarget) msaaColorTarget.setSize(w, h);
    if (depthPrepassTarget) depthPrepassTarget.setSize(w, h);
    if (aoTarget) aoTarget.setSize(w, h);
    if (aoMaterial && aoMaterial.uniforms.uResolution) {
      aoMaterial.uniforms.uResolution.value.set(w, h);
    }
    if (compositeMaterial && compositeMaterial.uniforms.uResolution) {
      compositeMaterial.uniforms.uResolution.value.set(w, h);
    }
  }

  function getTargets() {
    return {
      msaaColorTarget,
      depthPrepassTarget,
      aoTarget
    };
  }

  function dispose() {
    if (msaaColorTarget) {
      msaaColorTarget.dispose();
      msaaColorTarget = null;
    }
    if (depthPrepassTarget) {
      if (depthPrepassTarget.depthTexture) depthPrepassTarget.depthTexture.dispose();
      depthPrepassTarget.dispose();
      depthPrepassTarget = null;
    }
    if (aoTarget) {
      aoTarget.dispose();
      aoTarget = null;
    }
    if (aoMaterial) {
      aoMaterial.dispose();
      aoMaterial = null;
    }
    if (compositeMaterial) {
      compositeMaterial.dispose();
      compositeMaterial = null;
    }
    if (depthOverrideMaterial) {
      depthOverrideMaterial.dispose();
      depthOverrideMaterial = null;
    }
    if (quadGeom) {
      quadGeom.dispose();
      quadGeom = null;
    }
    aoScene = null;
    compositeScene = null;
    quadCamera = null;
  }

  return {
    getState,
    isEnabled: () => Boolean(enabled),
    setEnabled,
    evaluateAutoSsao,
    setModelRadius,
    canUseWebGL2Ssao,
    ensureResources,
    renderFrame,
    renderOffscreen,
    resize,
    getTargets,
    dispose
  };
}
