/**
 * QuickLook CAD Studio v4.5 - WebGL2 MSAA + AgX + Normal-Buffer Horizon-Aware GTAO Pipeline (Three.js 0.187.0)
 *
 * Architecture:
 * 1. Color pass: WebGL2 4x MSAA HalfFloatType RenderTarget (samples: Math.min(4, maxSamples),
 *    stencilBuffer: true, NO depthTexture on the MSAA FBO so ANGLE D3D11 never fails FBO completeness).
 * 2. Depth prepass: 1x non-MSAA RenderTarget with DepthTexture for GTAO depth sampling.
 * 3. View-Space Normal prepass: 1x non-MSAA HalfFloat RenderTarget using MeshNormalMaterial override
 *    (side: THREE.DoubleSide, clippingPlanes-aware) eliminating dFdx/dFdy crease artifacts on fillets.
 * 4. Multi-Radius Horizon-Aware GTAO pass: 16 golden-angle rotated taps across 2 radii (tight crevice +
 *    medium contact AO) using true view-space normals (with dFdx/dFdy fallback when normal map absent).
 * 5. Bilateral depth+normal-aware blur + AgX composite pass finished with
 *    #include <tonemapping_fragment> and #include <colorspace_fragment>.
 * 6. Bypasses cleanly during wireframe / hlr and restores viewport targets after high-res renderOffscreen().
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
  uniform sampler2D tNormal;
  uniform float uHasNormalTex;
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
    // Compute screen-space derivatives in uniform control flow BEFORE early background return
    // (eliminates HLSL/ANGLE warning X3595 on WebGL2/D3D11)
    vec3 centerPos = reconstructViewPos(vUv, centerRaw);
    vec3 rawCross = cross(dFdx(centerPos), dFdy(centerPos));
    float crossLen = length(rawCross);
    vec3 derivNormal = crossLen > 1e-6 ? (rawCross / crossLen) : vec3(0.0, 0.0, 1.0);
    if (centerRaw >= 0.99995) {
      gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
      return;
    }

    vec3 viewNormal = derivNormal;

    if (uHasNormalTex > 0.5) {
      vec4 encNorm = texture2D(tNormal, vUv);
      if (encNorm.a > 0.1) {
        vec3 decoded = encNorm.xyz * 2.0 - 1.0;
        float nLen = length(decoded);
        if (nLen > 0.05) {
          viewNormal = decoded / nLen;
        }
      }
    }

    float scaleRef = max(uModelRadius, 1.0);
    float worldRadiusTight = clamp(scaleRef * 0.024, 0.06, scaleRef * 0.08);
    float worldRadiusMed = clamp(scaleRef * 0.075, 0.20, scaleRef * 0.22);

    float radiusTightPx = max(uAoRadiusPx * 0.45, 2.5);
    float radiusMedPx = max(uAoRadiusPx * 1.35, 6.0);
    vec2 invRes = 1.0 / max(uResolution, vec2(1.0));

    // Per-pixel interleaved gradient noise rotation to eliminate tap banding
    float noiseAngle = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    float ca = cos(noiseAngle);
    float sa = sin(noiseAngle);
    mat2 rotMat = mat2(ca, -sa, sa, ca);

    float occ = 0.0;

    // 16 golden-angle rotated GTAO taps split across 2 radii: 8 tight crevice + 8 medium contact
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float isOuter = step(7.5, fi);
      float localIdx = fi - isOuter * 8.0;
      float theta = fi * 2.39996323;
      float rFrac = sqrt((localIdx + 0.5) / 8.0);

      vec2 dir2d = rotMat * (vec2(cos(theta), sin(theta)) * rFrac);
      float pxRadius = mix(radiusTightPx, radiusMedPx, isOuter);
      float worldRadius = mix(worldRadiusTight, worldRadiusMed, isOuter);
      float bias = worldRadius * 0.03;

      vec2 sampleUv = clamp(vUv + dir2d * pxRadius * invRes, vec2(0.001), vec2(0.999));
      float sRaw = texture2D(tDepth, sampleUv).r;
      if (sRaw >= 0.99995) continue;

      vec3 samplePos = reconstructViewPos(sampleUv, sRaw);
      vec3 diffVec = samplePos - centerPos;
      float dist = length(diffVec);
      if (dist <= 1e-5 || dist > worldRadius) continue;

      vec3 dir = diffVec / dist;
      float cosHorizon = clamp(dot(viewNormal, dir) - 0.06, 0.0, 1.0);
      float normDist = dist / worldRadius;
      float distAtten = (1.0 - normDist * normDist) * smoothstep(bias * 0.4, bias * 1.8, dist);
      float radiusWeight = mix(1.15, 0.85, isOuter);
      occ += cosHorizon * distAtten * radiusWeight;
    }

    float ao = 1.0 - clamp((occ / 16.0) * uAoIntensity * 2.6, 0.0, 0.72);
    gl_FragColor = vec4(ao, ao, ao, 1.0);
  }
`;

export const SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tAo;
  uniform sampler2D tDepth;
  uniform sampler2D tNormal;
  uniform float uHasNormalTex;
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

    vec4 centerNormEnc = texture2D(tNormal, vUv);
    bool hasCenterNorm = (uHasNormalTex > 0.5 && centerNormEnc.a > 0.1);
    vec3 centerNorm = hasCenterNorm ? normalize(centerNormEnc.xyz * 2.0 - 1.0) : vec3(0.0, 0.0, 1.0);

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

        float normalW = 1.0;
        if (hasCenterNorm) {
          vec4 sNormEnc = texture2D(tNormal, sUv);
          if (sNormEnc.a > 0.1) {
            vec3 sNorm = normalize(sNormEnc.xyz * 2.0 - 1.0);
            normalW = pow(max(0.0, dot(centerNorm, sNorm)), 8.0);
          } else {
            normalW = 0.05;
          }
        }

        float w = spatialW * depthW * normalW;
        aoSum += texture2D(tAo, sUv).r * w;
        weightSum += w;
      }
    }

    float blurredAo = aoSum / max(weightSum, 1e-4);
    float lum = dot(baseCol.rgb, vec3(0.2126, 0.7152, 0.0722));
    float highlightProtect = smoothstep(0.65, 2.2, lum) * 0.65;
    float effectiveAo = mix(blurredAo, 1.0, highlightProtect);
    vec3 aoTint = vec3(0.05, 0.065, 0.09);
    vec3 shadedRgb = baseCol.rgb * mix(aoTint, vec3(1.0), effectiveAo);
    gl_FragColor = vec4(shadedRgb, baseCol.a);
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
  return mode === 'wireframe' || mode === 'hlr' || mode === 'xray_all' || mode === 'zebra' || mode === 'matcap';
}

/**
 * Create a self-contained WebGL2 MSAA + AgX + Normal-Aware SSAO pipeline.
 * @param {{ store?: typeof cadStore, getActiveSectionPlanes?: () => THREE.Plane[], requestRender?: (frames?: number) => void }} [deps]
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
  let normalPrepassTarget = null;
  /** @type {THREE.WebGLRenderTarget | null} */
  let aoTarget = null;
  /** @type {THREE.ShaderMaterial | null} */
  let aoMaterial = null;
  /** @type {THREE.ShaderMaterial | null} */
  let compositeMaterial = null;
  /** @type {THREE.MeshDepthMaterial | null} */
  let depthOverrideMaterial = null;
  /** @type {THREE.MeshNormalMaterial | null} */
  let normalOverrideMaterial = null;
  /** @type {THREE.PlaneGeometry | null} */
  let quadGeom = null;
  /** @type {THREE.Scene | null} */
  let aoScene = null;
  /** @type {THREE.Scene | null} */
  let compositeScene = null;
  /** @type {THREE.OrthographicCamera | null} */
  let quadCamera = null;

  const invProjMatrix = new THREE.Matrix4();
  const savedClearColor = new THREE.Color();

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
      // Paired 1x non-MSAA depth prepass target with DepthTexture for GTAO sampling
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

    if (!normalPrepassTarget) {
      // 1x non-MSAA True View-Space Normal RenderTarget (MeshNormalMaterial override)
      normalPrepassTarget = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        samples: 0,
        stencilBuffer: false,
        depthBuffer: true
      });
    } else if (normalPrepassTarget.width !== w || normalPrepassTarget.height !== h) {
      normalPrepassTarget.setSize(w, h);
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

    if (!normalOverrideMaterial) {
      normalOverrideMaterial = new THREE.MeshNormalMaterial({
        side: THREE.DoubleSide
      });
    }

    if (!aoMaterial || !compositeMaterial) {
      quadGeom = new THREE.PlaneGeometry(2, 2);
      quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      aoMaterial = new THREE.ShaderMaterial({
        uniforms: {
          tDepth: { value: depthPrepassTarget.depthTexture },
          tNormal: { value: normalPrepassTarget.texture },
          uHasNormalTex: { value: 1.0 },
          uResolution: { value: new THREE.Vector2(w, h) },
          uCameraNear: { value: 0.1 },
          uCameraFar: { value: 50000.0 },
          uIsOrtho: { value: 1.0 },
          uAoIntensity: { value: 0.46 },
          uAoRadiusPx: { value: 9.0 },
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
          tNormal: { value: normalPrepassTarget.texture },
          uHasNormalTex: { value: 1.0 },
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
    aoMaterial.uniforms.tNormal.value = normalPrepassTarget.texture;
    aoMaterial.uniforms.uHasNormalTex.value = 1.0;
    aoMaterial.uniforms.uResolution.value.set(w, h);
    compositeMaterial.uniforms.tColor.value = msaaColorTarget.texture;
    compositeMaterial.uniforms.tAo.value = aoTarget.texture;
    compositeMaterial.uniforms.tDepth.value = depthPrepassTarget.depthTexture;
    compositeMaterial.uniforms.tNormal.value = normalPrepassTarget.texture;
    compositeMaterial.uniforms.uHasNormalTex.value = 1.0;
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
    const customClipInput = /** @type {any} */ (options).clippingPlanes;
    const rendererClips = Array.isArray(renderer.clippingPlanes) ? renderer.clippingPlanes : [];
    const activeClips = Array.isArray(customClipInput)
      ? customClipInput
      : (typeof deps.getActiveSectionPlanes === 'function' ? (deps.getActiveSectionPlanes() || []) : rendererClips);
    const hasSectionClips = activeClips.some((p) => p && Math.abs(p.constant) < 1e8);
    const shouldBypass = Boolean(
      options.bypass ||
      shouldBypassSsaoForDisplayMode(displayMode) ||
      (!enabled && !options.forceSsao) ||
      (hasSectionClips && !Array.isArray(customClipInput) && typeof deps.getActiveSectionPlanes !== 'function')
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
    const customClips = Array.isArray(customClipInput)
      ? customClipInput
      : (activeClips.length > 0 ? activeClips : null);
    if (depthOverrideMaterial) depthOverrideMaterial.clippingPlanes = customClips;
    if (normalOverrideMaterial) normalOverrideMaterial.clippingPlanes = customClips;

    const canManageClear = typeof renderer.getClearColor === 'function' &&
      typeof renderer.getClearAlpha === 'function' &&
      typeof renderer.setClearColor === 'function';
    const prevClearAlpha = canManageClear ? renderer.getClearAlpha() : 1;
    if (canManageClear) renderer.getClearColor(savedClearColor);

    /** @type {Array<{ obj: THREE.Object3D, visible: boolean }>} */
    const hiddenPrepassObjs = [];
    const hidePrepassHelpers = () => {
      if (typeof scene.traverse !== 'function') return;
      scene.traverse((obj) => {
        if (!obj || obj === scene || !obj.visible) return;
        const anyObj = /** @type {any} */ (obj);
        const nm = typeof obj.name === 'string' ? obj.name : '';
        const isTransparentMesh = Boolean(anyObj.isMesh && anyObj.material) && (() => {
          const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
          if (mats.length === 0) return false;
          return mats.every((m) => m && m.transparent === true && typeof m.opacity === 'number' && m.opacity < 0.95);
        })();
        const isHelperOrFloor =
          Boolean(anyObj.userData && anyObj.userData.isViewportHelper === true) ||
          Boolean(anyObj.isReflector) ||
          Boolean(anyObj.isGridHelper) ||
          Boolean(anyObj.isLine) ||
          Boolean(anyObj.isLineSegments) ||
          isTransparentMesh ||
          nm.startsWith('realview_') ||
          nm === 'realview_baked_contact_ao' ||
          nm === 'ground_contact_shadow' ||
          nm === 'world_origin_axes' ||
          nm === 'sectionStencilGroup';
        if (isHelperOrFloor) {
          hiddenPrepassObjs.push({ obj, visible: obj.visible });
          obj.visible = false;
        }
      });
    };
    const restorePrepassHelpers = () => {
      while (hiddenPrepassObjs.length > 0) {
        const rec = hiddenPrepassObjs.pop();
        if (rec) rec.obj.visible = rec.visible;
      }
    };

    try {
      // 1. 4x MSAA HalfFloatType color pass (linear HDR, no tone mapping yet)
      renderer.setRenderTarget(msaaColorTarget);
      renderer.render(scene, camera);

      // Hide floor discs, reflector, contact shadow & wireframe/edge lines during depth/normal prepasses
      // so stacked transparent studio floor meshes never z-fight or cast dark GTAO smears over the floor!
      hidePrepassHelpers();

      // 2. 1x non-MSAA depth prepass into DepthTexture
      scene.background = null;
      scene.overrideMaterial = depthOverrideMaterial;
      renderer.setRenderTarget(depthPrepassTarget);
      renderer.render(scene, camera);

      // 3. 1x non-MSAA True View-Space Normal prepass (alpha=0 on background)
      if (canManageClear) renderer.setClearColor(0x000000, 0);
      scene.overrideMaterial = normalOverrideMaterial;
      renderer.setRenderTarget(normalPrepassTarget);
      if (typeof renderer.clear === 'function') renderer.clear();
      renderer.render(scene, camera);
      if (canManageClear) renderer.setClearColor(savedClearColor, prevClearAlpha);

      restorePrepassHelpers();
      scene.overrideMaterial = prevOverride;
      scene.background = prevBackground;

      // 4. Multi-Radius Horizon-Aware GTAO pass
      renderer.setRenderTarget(aoTarget);
      renderer.render(aoScene, quadCamera);

      // 5. Bilateral depth+normal-aware blur + AgX tone mapping + sRGB output color space composite
      renderer.setRenderTarget(outTarget);
      renderer.render(compositeScene, quadCamera);
      return true;
    } catch (err) {
      restorePrepassHelpers();
      if (canManageClear) renderer.setClearColor(savedClearColor, prevClearAlpha);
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
   * Capture Studio offscreen render hook with full GTAO + AgX.
   * Cleanly resizes temporary render targets to (options.width, options.height) when needed
   * and restores the live viewport resolution on exit without leaking GPU render targets.
   *
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   * @param {THREE.WebGLRenderTarget | null} target
   * @param {{ width?: number, height?: number, displayMode?: string, modelRadius?: number, forceSsao?: boolean }} [options]
   */
  function renderOffscreen(renderer, scene, camera, target, options = {}) {
    const dpr = renderer && typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
    const size = new THREE.Vector2(1280, 800);
    if (renderer && typeof renderer.getSize === 'function') {
      renderer.getSize(size);
    }
    const restoreW = msaaColorTarget ? msaaColorTarget.width : Math.max(1, Math.round(size.x * dpr));
    const restoreH = msaaColorTarget ? msaaColorTarget.height : Math.max(1, Math.round(size.y * dpr));

    try {
      return renderFrame(renderer, scene, camera, {
        ...options,
        target,
        forceSsao: options.forceSsao !== undefined ? Boolean(options.forceSsao) : Boolean(enabled)
      });
    } finally {
      if (msaaColorTarget && (msaaColorTarget.width !== restoreW || msaaColorTarget.height !== restoreH)) {
        resize(restoreW, restoreH);
      }
    }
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
    if (normalPrepassTarget) normalPrepassTarget.setSize(w, h);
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
      normalPrepassTarget,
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
    if (normalPrepassTarget) {
      normalPrepassTarget.dispose();
      normalPrepassTarget = null;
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
    if (normalOverrideMaterial) {
      normalOverrideMaterial.dispose();
      normalOverrideMaterial = null;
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
