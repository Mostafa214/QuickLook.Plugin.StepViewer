/**
 * QuickLook CAD Studio v4.6.6 - Depth-Driven Dual-Kawase Fresnel Planar Reflector (Three.js 0.187.0)
 *
 * - Attaches a DepthTexture to the full-res reflection target to compute true optical travel
 *   distance above the floor plane (crisp base seam, progressive upward blur & exponential fade).
 * - Uses physical Schlick Fresnel (uFresnelF0) capped at 0.78 alpha so even glossy showroom
 *   presets stay unmistakably distinct from the real 3D geometry.
 * - 3-tier Dual-Kawase blur pyramid (full -> half -> quarter -> eighth + separable soften)
 *   for silky studio satin reflections without blocky texels.
 * - Zero per-frame mutation of renderer.clippingPlanes length for orthographic cameras.
 * - Hides edge overlays, viewport helpers, floor siblings, and baked contact AO during reflection.
 */

import * as THREE from 'three';

/**
 * @typedef {Object} ReflectorOptions
 * @property {THREE.ColorRepresentation} [color]
 * @property {number} [textureWidth]
 * @property {number} [textureHeight]
 * @property {number} [clipBias]
 * @property {number} [fadeStart]
 * @property {number} [fadeEnd]
 * @property {number} [reflectivity]
 * @property {number} [verticalFadeHeight]
 * @property {number} [blurStrength]
 * @property {number} [fresnelF0]
 * @property {number} [depthFalloff]
 * @property {number} [floorGrainStrength]
 * @property {typeof ReflectorShader} [shader]
 */

export const ReflectorShader = {
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    tBlurred: { value: null },
    tBlurWide: { value: null },
    tDepth: { value: null },
    uHasDepthTex: { value: 0.0 },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 1000.0 },
    uIsOrtho: { value: 1.0 },
    uVirtualCamPos: { value: new THREE.Vector3(0, -100, 100) },
    uVirtualViewMatrix: { value: new THREE.Matrix4() },
    uVirtualInvProj: { value: new THREE.Matrix4() },
    textureMatrix: { value: null },
    uBlurStrength: { value: 0.35 },
    uFadeStart: { value: 0.0 },
    uFadeEnd: { value: 500.0 },
    uReflectivity: { value: 0.42 },
    uFresnelF0: { value: 0.12 },
    uDepthFalloff: { value: 2.1 },
    uFloorGrainStrength: { value: 0.03 },
    uFloorOrigin: { value: new THREE.Vector3(0, 0, 0) },
    uFloorNormal: { value: new THREE.Vector3(0, 1, 0) },
    uCameraPos: { value: new THREE.Vector3(0, 100, 100) },
    uVerticalFadeHeight: { value: 250.0 }
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    uniform vec3 uFloorOrigin;
    uniform vec3 uFloorNormal;
    varying vec4 vUv;
    varying vec3 vWorldPos;
    varying float vHeightAboveFloor;

    void main() {
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPos = worldPosition.xyz;
      vec3 floorN = normalize(uFloorNormal);
      vHeightAboveFloor = max(0.0, dot(vWorldPos - uFloorOrigin, floorN));
      vUv = textureMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform sampler2D tBlurred;
    uniform sampler2D tBlurWide;
    uniform sampler2D tDepth;
    uniform float uHasDepthTex;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uIsOrtho;
    uniform vec3 uVirtualCamPos;
    uniform mat4 uVirtualViewMatrix;
    uniform mat4 uVirtualInvProj;
    uniform float uBlurStrength;
    uniform float uFadeStart;
    uniform float uFadeEnd;
    uniform float uReflectivity;
    uniform float uFresnelF0;
    uniform float uDepthFalloff;
    uniform float uFloorGrainStrength;
    uniform vec3 uFloorOrigin;
    uniform vec3 uFloorNormal;
    uniform vec3 uCameraPos;
    uniform float uVerticalFadeHeight;

    varying vec4 vUv;
    varying vec3 vWorldPos;
    varying float vHeightAboveFloor;

    float linearizeDepth(float d) {
      if (uIsOrtho > 0.5) {
        return mix(uCameraNear, uCameraFar, d);
      }
      float z = d * 2.0 - 1.0;
      return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-4);
    }

    void main() {
      float wSafe = max(abs(vUv.w), 1e-5);
      vec2 projUv = clamp(vUv.xy / wSafe, vec2(0.001), vec2(0.999));

      // World-space radial distance from floor origin along the reflector plane
      vec3 floorN = normalize(uFloorNormal);
      vec3 relWorld = vWorldPos - uFloorOrigin;
      float worldHeightAboveFloor = dot(relWorld, floorN);
      vec3 planarOffset = relWorld - floorN * worldHeightAboveFloor;
      float radialDist = length(planarOffset);
      float radialFade = 1.0 - smoothstep(uFadeStart, max(uFadeEnd, uFadeStart + 0.001), radialDist);

      // Subtle world-space micro-satin floor grain breaks synthetic flatness on satin floors
      float grain = fract(sin(dot(floor(vWorldPos.xz * 6.0 + vWorldPos.y * 2.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      float grainJitter = grain * uFloorGrainStrength * clamp(uBlurStrength, 0.0, 1.0);
      vec2 sampleUv = clamp(projUv + vec2(grainJitter * 0.004, grainJitter * 0.003), vec2(0.001), vec2(0.999));

      // True depth-based optical travel distance above the floor plane
      float opticalHeight = max(vHeightAboveFloor, radialDist * 0.45);
      if (uHasDepthTex > 0.5) {
        float reflRawDepth = texture2D(tDepth, projUv).r;
        if (reflRawDepth < 0.99995) {
          vec4 floorViewPos4 = uVirtualViewMatrix * vec4(vWorldPos, 1.0);
          float floorViewDist = uIsOrtho > 0.5
            ? max(0.0, -floorViewPos4.z)
            : length(vWorldPos - uVirtualCamPos);
          float reflViewDist = linearizeDepth(reflRawDepth);

          vec4 reflNdc = vec4(projUv * 2.0 - 1.0, reflRawDepth * 2.0 - 1.0, 1.0);
          vec4 reflViewPos4 = uVirtualInvProj * reflNdc;
          if (abs(reflViewPos4.w) > 1e-5) {
            vec3 reflViewPos = reflViewPos4.xyz / reflViewPos4.w;
            opticalHeight = max(0.0, length(reflViewPos - floorViewPos4.xyz));
          } else {
            opticalHeight = max(0.0, reflViewDist - floorViewDist);
          }
        }
      }

      float heightScale = max(uVerticalFadeHeight, 1.0);
      float heightProgress = clamp(opticalHeight / heightScale, 0.0, 1.0);
      float heightFade = exp(-heightProgress * uDepthFalloff);

      // 3-tier Dual-Kawase blend: razor-sharp base seam -> silky wide upward satin blur
      float blurT = clamp(uBlurStrength * mix(0.22, 1.0, smoothstep(0.0, 0.85, heightProgress)), 0.0, 1.0);
      vec4 crisp = texture2D(tDiffuse, sampleUv);
      vec4 midBlur = texture2D(tBlurred, sampleUv);
      vec4 wideBlur = texture2D(tBlurWide, sampleUv);
      vec4 base = blurT < 0.5
        ? mix(crisp, midBlur, blurT * 2.0)
        : mix(midBlur, wideBlur, (blurT - 0.5) * 2.0);

      // Reflect ONLY actual model pixels (background was cleared to alpha=0 during reflector pass)
      float reflCoverage = clamp(base.a, 0.0, 1.0);
      if (reflCoverage <= 0.002) discard;
      vec3 unpremulRgb = base.rgb / max(reflCoverage, 0.002);

      // Physical Schlick Fresnel (grazing angles reflect stronger, steep top-down weakens smoothly)
      vec3 viewToCam = normalize(uCameraPos - vWorldPos);
      float NoV = clamp(abs(dot(floorN, viewToCam)), 0.0, 1.0);
      float fresnel = clamp(uFresnelF0 + (1.0 - uFresnelF0) * pow(1.0 - NoV, 4.0), 0.0, 1.0);

      float alpha = clamp(
        reflCoverage * fresnel * heightFade * radialFade * radialFade * uReflectivity,
        0.0,
        0.78
      );
      vec3 grainTint = vec3(1.0 + grainJitter * 0.65);
      vec3 tinted = mix(unpremulRgb, unpremulRgb * color, 0.22) * grainTint;

      gl_FragColor = vec4(tinted, alpha);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `
};

const REFLECTOR_BLUR_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Mode 0: Dual-Kawase 4-tap half-pixel downsample
// Mode 1: Separable 5-tap Gaussian soften
const REFLECTOR_BLUR_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tSource;
  uniform vec2 uTexelSize;
  uniform vec2 uDirection;
  uniform float uBlurStrength;
  uniform float uMode;
  uniform float uSpread;
  varying vec2 vUv;

  void main() {
    if (uMode < 0.5) {
      vec2 halfPixel = uTexelSize * (0.5 + clamp(uSpread, 0.5, 2.5) * 0.5);
      vec4 sum = texture2D(tSource, clamp(vUv, vec2(0.001), vec2(0.999))) * 4.0;
      sum += texture2D(tSource, clamp(vUv - halfPixel, vec2(0.001), vec2(0.999)));
      sum += texture2D(tSource, clamp(vUv + halfPixel, vec2(0.001), vec2(0.999)));
      sum += texture2D(tSource, clamp(vUv + vec2(halfPixel.x, -halfPixel.y), vec2(0.001), vec2(0.999)));
      sum += texture2D(tSource, clamp(vUv + vec2(-halfPixel.x, halfPixel.y), vec2(0.001), vec2(0.999)));
      gl_FragColor = sum * 0.125;
      return;
    }

    float radius = (0.75 + clamp(uBlurStrength, 0.0, 1.0) * 2.75) * max(uSpread, 0.5);
    vec2 step1 = uDirection * uTexelSize * (1.3846153846 * radius);
    vec2 step2 = uDirection * uTexelSize * (3.2307692308 * radius);

    vec4 sum = texture2D(tSource, clamp(vUv, vec2(0.001), vec2(0.999))) * 0.2270270270;
    sum += texture2D(tSource, clamp(vUv + step1, vec2(0.001), vec2(0.999))) * 0.3162162162;
    sum += texture2D(tSource, clamp(vUv - step1, vec2(0.001), vec2(0.999))) * 0.3162162162;
    sum += texture2D(tSource, clamp(vUv + step2, vec2(0.001), vec2(0.999))) * 0.0702702703;
    sum += texture2D(tSource, clamp(vUv - step2, vec2(0.001), vec2(0.999))) * 0.0702702703;

    gl_FragColor = sum;
  }
`;

const NON_CLIPPING_CONSTANT = 1e9;

/**
 * Safely dispose a WebGLRenderTarget and any attached DepthTexture.
 * @param {THREE.WebGLRenderTarget | null} rt
 */
function disposeTargetWithDepth(rt) {
  if (!rt) return;
  if (rt.depthTexture && typeof rt.depthTexture.dispose === 'function') {
    rt.depthTexture.dispose();
    rt.depthTexture = null;
  }
  if (typeof rt.dispose === 'function') {
    rt.dispose();
  }
}

export class Reflector extends THREE.Mesh {
  /**
   * @param {THREE.BufferGeometry} geometry
   * @param {ReflectorOptions} [options]
   */
  constructor(geometry, options = {}) {
    super(geometry);

    /** @type {boolean} */
    this.isReflector = true;
    this.type = 'Reflector';

    /** @type {any} */
    const scope = this;
    const color = options.color !== undefined ? new THREE.Color(options.color) : new THREE.Color(0x7f7f7f);
    let currentWidth = Math.max(1, Math.round(options.textureWidth || 512));
    let currentHeight = Math.max(1, Math.round(options.textureHeight || 512));
    const clipBias = options.clipBias || 0;
    const shader = options.shader || ReflectorShader;
    const fadeStart = options.fadeStart !== undefined ? options.fadeStart : 0.0;
    const fadeEnd = options.fadeEnd !== undefined ? options.fadeEnd : 500.0;
    const reflectivity = options.reflectivity !== undefined ? options.reflectivity : 0.42;
    const fresnelF0 = options.fresnelF0 !== undefined ? options.fresnelF0 : 0.12;
    const depthFalloff = options.depthFalloff !== undefined ? options.depthFalloff : 2.1;
    const floorGrainStrength = options.floorGrainStrength !== undefined ? options.floorGrainStrength : 0.03;
    let blurStrength = options.blurStrength !== undefined
      ? Math.max(0.0, Math.min(1.0, Number(options.blurStrength)))
      : 0.35;
    if (!Number.isFinite(blurStrength)) blurStrength = 0.35;
    const verticalFadeHeight = options.verticalFadeHeight !== undefined
      ? options.verticalFadeHeight
      : Math.max(fadeEnd * 0.65, 50.0);

    const reflectorPlane = new THREE.Plane();
    /**
     * Persistent clip plane for Orthographic planar reflection.
     * Mutated in-place (normal/constant) without ever changing renderer.clippingPlanes.length,
     * eliminating per-frame shader recompilations.
     */
    const persistentOrthoClipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), NON_CLIPPING_CONSTANT);
    const clipPlaneUniform = { value: new THREE.Vector4(0, 1, 0, NON_CLIPPING_CONSTANT) };

    const normal = new THREE.Vector3();
    const reflectorWorldPosition = new THREE.Vector3();
    const cameraWorldPosition = new THREE.Vector3();
    const rotationMatrix = new THREE.Matrix4();
    const lookAtPosition = new THREE.Vector3(0, 0, -1);
    const clipPlane = new THREE.Vector4();
    const view = new THREE.Vector3();
    const target = new THREE.Vector3();
    const viewDir = new THREE.Vector3();
    const crossTmp = new THREE.Vector3();
    const fallbackCandidates = [
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(1, 0, 0)
    ];
    const q = new THREE.Vector4();
    const textureMatrix = new THREE.Matrix4();
    const virtualPerspCamera = new THREE.PerspectiveCamera();
    const virtualOrthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);
    const virtualInvProj = new THREE.Matrix4();

    /**
     * @param {number} w
     * @param {number} h
     * @param {boolean} withDepth
     */
    const createReflectorTarget = (w, h, withDepth) => {
      /** @type {THREE.DepthTexture | null} */
      let depthTexture = null;
      if (withDepth && typeof THREE.DepthTexture === 'function') {
        try {
          depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
          depthTexture.format = THREE.DepthFormat;
          depthTexture.minFilter = THREE.NearestFilter;
          depthTexture.magFilter = THREE.NearestFilter;
        } catch (_) {
          depthTexture = null;
        }
      }
      const rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        depthBuffer: withDepth,
        stencilBuffer: false,
        ...(depthTexture ? { depthTexture } : {})
      });
      if (!THREE.MathUtils.isPowerOfTwo(w) || !THREE.MathUtils.isPowerOfTwo(h)) {
        rt.texture.generateMipmaps = false;
      }
      return rt;
    };

    const mipSizes = (w, h) => ({
      w1: Math.max(1, w >> 1),
      h1: Math.max(1, h >> 1),
      w2: Math.max(1, w >> 2),
      h2: Math.max(1, h >> 2),
      w3: Math.max(1, w >> 3),
      h3: Math.max(1, h >> 3)
    });

    let sizes = mipSizes(currentWidth, currentHeight);
    let renderTarget = createReflectorTarget(currentWidth, currentHeight, true);
    let blurMip1 = createReflectorTarget(sizes.w1, sizes.h1, false);
    let blurMidTemp = createReflectorTarget(sizes.w2, sizes.h2, false);
    let blurRenderTarget = createReflectorTarget(sizes.w2, sizes.h2, false);
    let blurWideTemp = createReflectorTarget(sizes.w3, sizes.h3, false);
    let blurWideTarget = createReflectorTarget(sizes.w3, sizes.h3, false);

    const blurQuadGeom = new THREE.PlaneGeometry(2, 2);
    const blurCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: renderTarget.texture },
        uTexelSize: { value: new THREE.Vector2(1.0 / currentWidth, 1.0 / currentHeight) },
        uDirection: { value: new THREE.Vector2(1, 0) },
        uBlurStrength: { value: blurStrength },
        uMode: { value: 0.0 },
        uSpread: { value: 1.0 }
      },
      vertexShader: REFLECTOR_BLUR_VERTEX_SHADER,
      fragmentShader: REFLECTOR_BLUR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const blurScene = new THREE.Scene();
    blurScene.add(new THREE.Mesh(blurQuadGeom, blurMaterial));

    const material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(shader.uniforms),
      fragmentShader: shader.fragmentShader,
      vertexShader: shader.vertexShader,
      transparent: true,
      depthWrite: false
    });

    material.uniforms.tDiffuse.value = renderTarget.texture;
    if (material.uniforms.tBlurred) material.uniforms.tBlurred.value = blurRenderTarget.texture;
    if (material.uniforms.tBlurWide) material.uniforms.tBlurWide.value = blurWideTarget.texture;
    if (material.uniforms.tDepth) material.uniforms.tDepth.value = renderTarget.depthTexture || null;
    if (material.uniforms.uHasDepthTex) material.uniforms.uHasDepthTex.value = renderTarget.depthTexture ? 1.0 : 0.0;
    if (material.uniforms.uBlurStrength) material.uniforms.uBlurStrength.value = blurStrength;
    material.uniforms.color.value = color;
    material.uniforms.textureMatrix.value = textureMatrix;
    if (material.uniforms.uFadeStart) material.uniforms.uFadeStart.value = fadeStart;
    if (material.uniforms.uFadeEnd) material.uniforms.uFadeEnd.value = fadeEnd;
    if (material.uniforms.uReflectivity) material.uniforms.uReflectivity.value = reflectivity;
    if (material.uniforms.uFresnelF0) material.uniforms.uFresnelF0.value = fresnelF0;
    if (material.uniforms.uDepthFalloff) material.uniforms.uDepthFalloff.value = depthFalloff;
    if (material.uniforms.uFloorGrainStrength) material.uniforms.uFloorGrainStrength.value = floorGrainStrength;
    if (material.uniforms.uVerticalFadeHeight) material.uniforms.uVerticalFadeHeight.value = verticalFadeHeight;

    this.material = material;

    /**
     * Set Dual-Kawase floor roughness blur strength in [0.0 .. 1.0].
     * @param {number} strength
     */
    this.setBlurStrength = function (strength) {
      const num = Number(strength);
      blurStrength = Number.isFinite(num) ? Math.max(0.0, Math.min(1.0, num)) : 0.35;
      if (material.uniforms.uBlurStrength) material.uniforms.uBlurStrength.value = blurStrength;
      blurMaterial.uniforms.uBlurStrength.value = blurStrength;
      return blurStrength;
    };

    this.getBlurStrength = function () {
      return blurStrength;
    };

    /**
     * Resize internal reflection, depth, and 3-tier Dual-Kawase pyramid targets cleanly,
     * disposing every prior GPU target before reallocating.
     * @param {number} width
     * @param {number} height
     */
    this.setResolution = function (width, height) {
      const nextW = Math.max(1, Math.round(Number(width) || 1024));
      const nextH = Math.max(1, Math.round(Number(height) || 1024));
      if (nextW === currentWidth && nextH === currentHeight) {
        return { width: currentWidth, height: currentHeight };
      }

      disposeTargetWithDepth(renderTarget);
      disposeTargetWithDepth(blurMip1);
      disposeTargetWithDepth(blurMidTemp);
      disposeTargetWithDepth(blurRenderTarget);
      disposeTargetWithDepth(blurWideTemp);
      disposeTargetWithDepth(blurWideTarget);

      currentWidth = nextW;
      currentHeight = nextH;
      sizes = mipSizes(currentWidth, currentHeight);

      renderTarget = createReflectorTarget(currentWidth, currentHeight, true);
      blurMip1 = createReflectorTarget(sizes.w1, sizes.h1, false);
      blurMidTemp = createReflectorTarget(sizes.w2, sizes.h2, false);
      blurRenderTarget = createReflectorTarget(sizes.w2, sizes.h2, false);
      blurWideTemp = createReflectorTarget(sizes.w3, sizes.h3, false);
      blurWideTarget = createReflectorTarget(sizes.w3, sizes.h3, false);

      material.uniforms.tDiffuse.value = renderTarget.texture;
      if (material.uniforms.tDepth) material.uniforms.tDepth.value = renderTarget.depthTexture || null;
      if (material.uniforms.uHasDepthTex) material.uniforms.uHasDepthTex.value = renderTarget.depthTexture ? 1.0 : 0.0;
      if (material.uniforms.tBlurred) {
        material.uniforms.tBlurred.value = blurStrength > 0.001 ? blurRenderTarget.texture : renderTarget.texture;
      }
      if (material.uniforms.tBlurWide) {
        material.uniforms.tBlurWide.value = blurStrength > 0.001 ? blurWideTarget.texture : renderTarget.texture;
      }
      blurMaterial.uniforms.tSource.value = renderTarget.texture;
      blurMaterial.uniforms.uTexelSize.value.set(1.0 / currentWidth, 1.0 / currentHeight);

      return { width: currentWidth, height: currentHeight };
    };

    this.getResolution = function () {
      return { width: currentWidth, height: currentHeight };
    };

    /**
     * Update fade, tint, reflectivity, Fresnel, falloff, and grain uniforms in-place.
     * @param {{
     *   fadeStart?: number,
     *   fadeEnd?: number,
     *   reflectivity?: number,
     *   color?: THREE.ColorRepresentation,
     *   verticalFadeHeight?: number,
     *   fresnelF0?: number,
     *   depthFalloff?: number,
     *   floorGrainStrength?: number
     * }} [opts]
     */
    this.setFadeOptions = function (opts = {}) {
      if (opts.fadeStart !== undefined && material.uniforms.uFadeStart) {
        material.uniforms.uFadeStart.value = opts.fadeStart;
      }
      if (opts.fadeEnd !== undefined && material.uniforms.uFadeEnd) {
        material.uniforms.uFadeEnd.value = opts.fadeEnd;
      }
      if (opts.reflectivity !== undefined && material.uniforms.uReflectivity) {
        material.uniforms.uReflectivity.value = opts.reflectivity;
      }
      if (opts.verticalFadeHeight !== undefined && material.uniforms.uVerticalFadeHeight) {
        material.uniforms.uVerticalFadeHeight.value = Math.max(1.0, opts.verticalFadeHeight);
      }
      if (opts.fresnelF0 !== undefined && material.uniforms.uFresnelF0) {
        material.uniforms.uFresnelF0.value = Math.max(0.0, Math.min(1.0, opts.fresnelF0));
      }
      if (opts.depthFalloff !== undefined && material.uniforms.uDepthFalloff) {
        material.uniforms.uDepthFalloff.value = Math.max(0.1, opts.depthFalloff);
      }
      if (opts.floorGrainStrength !== undefined && material.uniforms.uFloorGrainStrength) {
        material.uniforms.uFloorGrainStrength.value = Math.max(0.0, Math.min(0.25, opts.floorGrainStrength));
      }
      if (opts.color !== undefined && material.uniforms.color) {
        material.uniforms.color.value.set(opts.color);
      }
    };

    this.getOrthoClipPlane = function () {
      return persistentOrthoClipPlane;
    };

    this.getClipPlaneUniform = function () {
      return clipPlaneUniform;
    };

    this.getVirtualCameras = function () {
      return {
        perspective: virtualPerspCamera,
        orthographic: virtualOrthoCamera
      };
    };

    /**
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.Scene} scene
     * @param {THREE.Camera} camera
     */
    this.onBeforeRender = function (renderer, scene, camera) {
      if (!camera || !renderer || !scene || scene.overrideMaterial) return;

      reflectorWorldPosition.setFromMatrixPosition(scope.matrixWorld);
      cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);
      rotationMatrix.extractRotation(scope.matrixWorld);
      normal.set(0, 0, 1);
      normal.applyMatrix4(rotationMatrix);
      normal.normalize();

      if (material.uniforms.uFloorOrigin) {
        material.uniforms.uFloorOrigin.value.copy(reflectorWorldPosition);
      }
      if (material.uniforms.uFloorNormal) {
        material.uniforms.uFloorNormal.value.copy(normal);
      }
      if (material.uniforms.uCameraPos) {
        material.uniforms.uCameraPos.value.copy(cameraWorldPosition);
      }

      view.subVectors(reflectorWorldPosition, cameraWorldPosition);
      if (view.dot(normal) > 0) return;

      view.reflect(normal).negate();
      view.add(reflectorWorldPosition);

      rotationMatrix.extractRotation(camera.matrixWorld);
      lookAtPosition.set(0, 0, -1);
      lookAtPosition.applyMatrix4(rotationMatrix);
      lookAtPosition.add(cameraWorldPosition);

      target.subVectors(reflectorWorldPosition, lookAtPosition);
      target.reflect(normal).negate();
      target.add(reflectorWorldPosition);

      const isOrtho = Boolean(/** @type {any} */ (camera).isOrthographicCamera);
      const activeVirtualCamera = isOrtho ? virtualOrthoCamera : virtualPerspCamera;

      activeVirtualCamera.position.copy(view);
      activeVirtualCamera.up.set(0, 1, 0);
      activeVirtualCamera.up.applyMatrix4(rotationMatrix);
      activeVirtualCamera.up.reflect(normal);

      // Guard virtual camera up vector against degeneracy/collinearity on Z-up, X-up, or top-down views
      viewDir.subVectors(target, view);
      if (viewDir.lengthSq() > 1e-10) {
        viewDir.normalize();
        const isTopDownAlongNormal = Math.abs(viewDir.dot(normal)) > 0.998;
        const collinearWithView = activeVirtualCamera.up.lengthSq() < 1e-8 ||
          crossTmp.crossVectors(activeVirtualCamera.up, viewDir).lengthSq() < 1e-6;
        const collinearWithNormal = isTopDownAlongNormal &&
          crossTmp.crossVectors(activeVirtualCamera.up, normal).lengthSq() < 1e-6;

        if (collinearWithView || collinearWithNormal) {
          let bestCandidate = fallbackCandidates[0];
          let minAbsDot = Infinity;
          for (let c = 0; c < fallbackCandidates.length; c++) {
            const cand = fallbackCandidates[c];
            const d = Math.max(Math.abs(cand.dot(viewDir)), isTopDownAlongNormal ? Math.abs(cand.dot(normal)) : 0);
            if (d < minAbsDot) {
              minAbsDot = d;
              bestCandidate = cand;
            }
          }
          activeVirtualCamera.up.copy(bestCandidate);
        }
      }
      activeVirtualCamera.up.normalize();

      activeVirtualCamera.lookAt(target);
      activeVirtualCamera.updateMatrixWorld(true);

      if (isOrtho) {
        const orthoCam = /** @type {THREE.OrthographicCamera} */ (camera);
        virtualOrthoCamera.left = orthoCam.left;
        virtualOrthoCamera.right = orthoCam.right;
        virtualOrthoCamera.top = orthoCam.top;
        virtualOrthoCamera.bottom = orthoCam.bottom;
        virtualOrthoCamera.zoom = orthoCam.zoom;
        virtualOrthoCamera.near = orthoCam.near;
        virtualOrthoCamera.far = orthoCam.far;

        if (orthoCam.view && orthoCam.view.enabled) {
          virtualOrthoCamera.setViewOffset(
            orthoCam.view.fullWidth,
            orthoCam.view.fullHeight,
            orthoCam.view.offsetX,
            orthoCam.view.offsetY,
            orthoCam.view.width,
            orthoCam.view.height
          );
        } else if (virtualOrthoCamera.view && virtualOrthoCamera.view.enabled) {
          virtualOrthoCamera.clearViewOffset();
        }

        virtualOrthoCamera.updateProjectionMatrix();

        const pm = virtualOrthoCamera.projectionMatrix;
        for (let i = 0; i < 16; i++) {
          if (!Number.isFinite(pm.elements[i])) return;
        }

        textureMatrix.set(
          0.5, 0.0, 0.0, 0.5,
          0.0, 0.5, 0.0, 0.5,
          0.0, 0.0, 0.5, 0.5,
          0.0, 0.0, 0.0, 1.0
        );
        textureMatrix.multiply(virtualOrthoCamera.projectionMatrix);
        textureMatrix.multiply(virtualOrthoCamera.matrixWorldInverse);
        textureMatrix.multiply(scope.matrixWorld);

        persistentOrthoClipPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
        persistentOrthoClipPlane.constant += clipBias;
        clipPlaneUniform.value.set(
          persistentOrthoClipPlane.normal.x,
          persistentOrthoClipPlane.normal.y,
          persistentOrthoClipPlane.normal.z,
          persistentOrthoClipPlane.constant
        );
      } else {
        const perspCam = /** @type {THREE.PerspectiveCamera} */ (camera);
        virtualPerspCamera.far = perspCam.far;
        virtualPerspCamera.near = perspCam.near;
        virtualPerspCamera.projectionMatrix.copy(perspCam.projectionMatrix);

        const projectionMatrix = virtualPerspCamera.projectionMatrix;
        if (
          Math.abs(projectionMatrix.elements[0]) < 1e-8 ||
          Math.abs(projectionMatrix.elements[5]) < 1e-8 ||
          Math.abs(projectionMatrix.elements[14]) < 1e-8
        ) {
          return;
        }

        textureMatrix.set(
          0.5, 0.0, 0.0, 0.5,
          0.0, 0.5, 0.0, 0.5,
          0.0, 0.0, 0.5, 0.5,
          0.0, 0.0, 0.0, 1.0
        );
        textureMatrix.multiply(virtualPerspCamera.projectionMatrix);
        textureMatrix.multiply(virtualPerspCamera.matrixWorldInverse);
        textureMatrix.multiply(scope.matrixWorld);

        // Oblique near-plane clipping (Lengyel) for PerspectiveCamera
        reflectorPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
        reflectorPlane.applyMatrix4(virtualPerspCamera.matrixWorldInverse);
        clipPlane.set(
          reflectorPlane.normal.x,
          reflectorPlane.normal.y,
          reflectorPlane.normal.z,
          reflectorPlane.constant
        );

        q.x = (Math.sign(clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
        q.y = (Math.sign(clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
        q.z = -1.0;
        q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];

        const dotQ = clipPlane.dot(q);
        if (!Number.isFinite(dotQ) || Math.abs(dotQ) < 1e-8) return;
        clipPlane.multiplyScalar(2.0 / dotQ);

        projectionMatrix.elements[2] = clipPlane.x;
        projectionMatrix.elements[6] = clipPlane.y;
        projectionMatrix.elements[10] = clipPlane.z + 1.0 - clipBias;
        projectionMatrix.elements[14] = clipPlane.w;
      }

      // Sync depth-reconstruction uniforms for exact optical height on both Ortho & oblique Perspective
      if (material.uniforms.uCameraNear) material.uniforms.uCameraNear.value = activeVirtualCamera.near;
      if (material.uniforms.uCameraFar) material.uniforms.uCameraFar.value = activeVirtualCamera.far;
      if (material.uniforms.uIsOrtho) material.uniforms.uIsOrtho.value = isOrtho ? 1.0 : 0.0;
      if (material.uniforms.uVirtualCamPos) material.uniforms.uVirtualCamPos.value.copy(view);
      if (material.uniforms.uVirtualViewMatrix) {
        material.uniforms.uVirtualViewMatrix.value.copy(activeVirtualCamera.matrixWorldInverse);
      }
      if (material.uniforms.uVirtualInvProj) {
        virtualInvProj.copy(activeVirtualCamera.projectionMatrix).invert();
        material.uniforms.uVirtualInvProj.value.copy(virtualInvProj);
      }
      if (material.uniforms.uHasDepthTex) {
        material.uniforms.uHasDepthTex.value = renderTarget.depthTexture ? 1.0 : 0.0;
      }

      // Keep HalfFloatType reflection & blur pyramid targets strictly in linear space
      renderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurMip1.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurMidTemp.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurRenderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurWideTemp.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurWideTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      scope.visible = false;

      /** @type {Array<{ obj: THREE.Object3D, visible: boolean }>} */
      const hiddenFloorSiblings = [];
      /** @param {THREE.Object3D} obj */
      const shouldHideInReflection = (obj) => {
        if (!obj || obj === scope || obj === scene || !obj.visible) return false;
        const anyObj = /** @type {any} */ (obj);
        if (anyObj.userData && (anyObj.userData.isViewportHelper === true || anyObj.userData.isEdgeOverlay === true)) {
          return true;
        }
        if (anyObj.isLineSegments || anyObj.isLine) return true;
        const nm = obj.name;
        return (
          nm === 'realview_floor_disc' ||
          nm === 'realview_ground_shadow_plane' ||
          nm === 'realview_baked_contact_ao' ||
          nm === 'ground_contact_shadow' ||
          nm === 'sectionStencilGroup'
        );
      };
      if (typeof scene.traverse === 'function') {
        scene.traverse((ch) => {
          if (shouldHideInReflection(ch)) {
            hiddenFloorSiblings.push({ obj: ch, visible: ch.visible });
            ch.visible = false;
          }
        });
      } else if (Array.isArray(scene.children)) {
        for (let ci = 0; ci < scene.children.length; ci++) {
          const ch = scene.children[ci];
          if (shouldHideInReflection(ch)) {
            hiddenFloorSiblings.push({ obj: ch, visible: ch.visible });
            ch.visible = false;
          }
        }
      }

      const currentRenderTarget = renderer.getRenderTarget();
      const currentXrEnabled = renderer.xr ? renderer.xr.enabled : false;
      const currentShadowAutoUpdate = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;
      const savedBackground = scene.background;
      const canManageClear = typeof renderer.getClearColor === 'function' &&
        typeof renderer.getClearAlpha === 'function' &&
        typeof renderer.setClearColor === 'function';
      const savedClearColor = canManageClear ? new THREE.Color() : null;
      const savedClearAlpha = canManageClear ? renderer.getClearAlpha() : 1;
      if (canManageClear && savedClearColor) renderer.getClearColor(savedClearColor);

      try {
        if (renderer.xr) renderer.xr.enabled = false;
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;

        scene.background = null;
        renderer.setRenderTarget(renderTarget);
        if (renderer.state && renderer.state.buffers && renderer.state.buffers.depth) {
          renderer.state.buffers.depth.setMask(true);
        }
        if (canManageClear) renderer.setClearColor(0x000000, 0);
        if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
        renderer.render(scene, activeVirtualCamera);

        if (blurStrength > 0.001) {
          // Tier 1: full -> half Dual-Kawase downsample
          blurMaterial.uniforms.uMode.value = 0.0;
          blurMaterial.uniforms.uSpread.value = 1.0;
          blurMaterial.uniforms.tSource.value = renderTarget.texture;
          blurMaterial.uniforms.uTexelSize.value.set(1.0 / currentWidth, 1.0 / currentHeight);
          renderer.setRenderTarget(blurMip1);
          renderer.render(blurScene, blurCamera);

          // Tier 2: half -> quarter Dual-Kawase downsample + separable soften -> tBlurred
          blurMaterial.uniforms.tSource.value = blurMip1.texture;
          blurMaterial.uniforms.uTexelSize.value.set(1.0 / sizes.w1, 1.0 / sizes.h1);
          renderer.setRenderTarget(blurRenderTarget);
          renderer.render(blurScene, blurCamera);

          blurMaterial.uniforms.uMode.value = 1.0;
          blurMaterial.uniforms.uSpread.value = 1.0;
          blurMaterial.uniforms.tSource.value = blurRenderTarget.texture;
          blurMaterial.uniforms.uTexelSize.value.set(1.0 / sizes.w2, 1.0 / sizes.h2);
          blurMaterial.uniforms.uDirection.value.set(1, 0);
          renderer.setRenderTarget(blurMidTemp);
          renderer.render(blurScene, blurCamera);

          blurMaterial.uniforms.tSource.value = blurMidTemp.texture;
          blurMaterial.uniforms.uDirection.value.set(0, 1);
          renderer.setRenderTarget(blurRenderTarget);
          renderer.render(blurScene, blurCamera);

          // Tier 3: quarter -> eighth wide Dual-Kawase downsample + wide separable soften -> tBlurWide
          blurMaterial.uniforms.uMode.value = 0.0;
          blurMaterial.uniforms.uSpread.value = 1.75;
          blurMaterial.uniforms.tSource.value = blurRenderTarget.texture;
          blurMaterial.uniforms.uTexelSize.value.set(1.0 / sizes.w2, 1.0 / sizes.h2);
          renderer.setRenderTarget(blurWideTarget);
          renderer.render(blurScene, blurCamera);

          blurMaterial.uniforms.uMode.value = 1.0;
          blurMaterial.uniforms.uSpread.value = 1.45;
          blurMaterial.uniforms.tSource.value = blurWideTarget.texture;
          blurMaterial.uniforms.uTexelSize.value.set(1.0 / sizes.w3, 1.0 / sizes.h3);
          blurMaterial.uniforms.uDirection.value.set(1, 0);
          renderer.setRenderTarget(blurWideTemp);
          renderer.render(blurScene, blurCamera);

          blurMaterial.uniforms.tSource.value = blurWideTemp.texture;
          blurMaterial.uniforms.uDirection.value.set(0, 1);
          renderer.setRenderTarget(blurWideTarget);
          renderer.render(blurScene, blurCamera);

          if (material.uniforms.tBlurred) material.uniforms.tBlurred.value = blurRenderTarget.texture;
          if (material.uniforms.tBlurWide) material.uniforms.tBlurWide.value = blurWideTarget.texture;
        } else {
          if (material.uniforms.tBlurred) material.uniforms.tBlurred.value = renderTarget.texture;
          if (material.uniforms.tBlurWide) material.uniforms.tBlurWide.value = renderTarget.texture;
        }
      } finally {
        scene.background = savedBackground;
        if (canManageClear && savedClearColor) renderer.setClearColor(savedClearColor, savedClearAlpha);
        for (let hi = 0; hi < hiddenFloorSiblings.length; hi++) {
          hiddenFloorSiblings[hi].obj.visible = hiddenFloorSiblings[hi].visible;
        }
        if (isOrtho) {
          persistentOrthoClipPlane.set(normal, NON_CLIPPING_CONSTANT);
          clipPlaneUniform.value.set(normal.x, normal.y, normal.z, NON_CLIPPING_CONSTANT);
        }
        if (renderer.xr) renderer.xr.enabled = currentXrEnabled;
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;
        renderer.setRenderTarget(currentRenderTarget);

        const viewport = /** @type {any} */ (camera).viewport;
        if (viewport !== undefined && renderer.state && typeof renderer.state.viewport === 'function') {
          renderer.state.viewport(viewport);
        }

        scope.visible = true;
      }
    };

    this.getRenderTarget = function () {
      return renderTarget;
    };

    this.getBlurMip1Target = function () {
      return blurMip1;
    };

    this.getBlurRenderTarget = function () {
      return blurRenderTarget;
    };

    this.getWideBlurRenderTarget = function () {
      return blurWideTarget;
    };

    this.getBlurMaterial = function () {
      return blurMaterial;
    };

    this.dispose = function () {
      disposeTargetWithDepth(renderTarget);
      disposeTargetWithDepth(blurMip1);
      disposeTargetWithDepth(blurMidTemp);
      disposeTargetWithDepth(blurRenderTarget);
      disposeTargetWithDepth(blurWideTemp);
      disposeTargetWithDepth(blurWideTarget);
      if (blurMaterial && typeof blurMaterial.dispose === 'function') {
        blurMaterial.dispose();
      }
      if (blurQuadGeom && typeof blurQuadGeom.dispose === 'function') {
        blurQuadGeom.dispose();
      }
      if (material && typeof material.dispose === 'function') {
        material.dispose();
      }
    };
  }
}

Reflector.ReflectorShader = ReflectorShader;
