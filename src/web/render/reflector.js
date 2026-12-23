/**
 * QuickLook CAD Studio v4 - Planar Floor Reflector (ES module, Three.js 0.187.0)
 *
 * Improvements over legacy vendor Reflector:
 * - Zero per-frame mutation of renderer.clippingPlanes (0->1->0) for orthographic cameras:
 *   uses a persistent THREE.Plane + shader uniform updated in-place -> zero per-frame shader recompiles.
 * - Vertical fade computed from world-space height above floor plane (never screen-space projUv.y).
 * - Uses Three.js r187 outputColorSpace / colorSpace (no deprecated outputEncoding).
 * - Supports in-place transform & fade updates without reallocating geometry.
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
 * @property {typeof ReflectorShader} [shader]
 */

export const ReflectorShader = {
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    tBlurred: { value: null },
    textureMatrix: { value: null },
    uBlurStrength: { value: 0.35 },
    uFadeStart: { value: 0.0 },
    uFadeEnd: { value: 500.0 },
    uReflectivity: { value: 0.42 },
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
    uniform float uBlurStrength;
    uniform float uFadeStart;
    uniform float uFadeEnd;
    uniform float uReflectivity;
    uniform vec3 uFloorOrigin;
    uniform vec3 uFloorNormal;
    uniform vec3 uCameraPos;
    uniform float uVerticalFadeHeight;

    varying vec4 vUv;
    varying vec3 vWorldPos;
    varying float vHeightAboveFloor;

    void main() {
      float wSafe = max(abs(vUv.w), 1e-5);
      vec2 projUv = clamp(vUv.xy / wSafe, vec2(0.001), vec2(0.999));
      vec4 crisp = texture2D(tDiffuse, projUv);
      vec4 blurred = texture2D(tBlurred, projUv);

      // World-space radial distance from floor origin along the reflector plane
      vec3 floorN = normalize(uFloorNormal);
      vec3 relWorld = vWorldPos - uFloorOrigin;
      float worldHeightAboveFloor = dot(relWorld, floorN);
      vec3 planarOffset = relWorld - floorN * worldHeightAboveFloor;
      float radialDist = length(planarOffset);
      float radialFade = 1.0 - smoothstep(uFadeStart, max(uFadeEnd, uFadeStart + 0.001), radialDist);

      // Progressive satin floor blur driven by height above floor and radial distance
      float heightScale = max(uVerticalFadeHeight, 1.0);
      float distFromOriginHeight = clamp(radialDist / heightScale, 0.0, 1.0);
      float heightProgress = clamp(max(vHeightAboveFloor / heightScale, distFromOriginHeight), 0.0, 1.0);
      float blurBlend = clamp(uBlurStrength * mix(0.28, 1.0, smoothstep(0.0, 1.0, heightProgress)), 0.0, 1.0);
      vec4 base = mix(crisp, blurred, blurBlend);

      // Reflect ONLY actual model pixels (background was cleared to alpha=0 during reflector pass)
      float reflCoverage = clamp(base.a, 0.0, 1.0);
      if (reflCoverage <= 0.002) discard;
      vec3 unpremulRgb = base.rgb / max(reflCoverage, 0.002);

      // World-space vertical/height fade relative to floor plane (screen-space independent)
      float camHeightAboveFloor = max(0.0, dot(uCameraPos - uFloorOrigin, floorN));
      float heightRatio = clamp(camHeightAboveFloor / heightScale, 0.0, 1.0);
      float verticalFalloff = mix(1.0, 0.28, smoothstep(0.0, 1.0, distFromOriginHeight))
                            * mix(0.65, 1.0, smoothstep(0.0, 0.35, heightRatio));

      float alpha = clamp(reflCoverage * radialFade * radialFade * verticalFalloff * uReflectivity, 0.0, 0.92);
      vec3 tinted = mix(unpremulRgb, unpremulRgb * color, 0.22);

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

const REFLECTOR_BLUR_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tSource;
  uniform vec2 uTexelSize;
  uniform vec2 uDirection;
  uniform float uBlurStrength;
  varying vec2 vUv;

  void main() {
    float radius = 0.75 + clamp(uBlurStrength, 0.0, 1.0) * 3.75;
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
    /**
     * Mirror uniform for shaders that opt into uniform-based reflection clipping.
     */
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

    /**
     * @param {number} w
     * @param {number} h
     * @param {boolean} withDepth
     */
    const createReflectorTarget = (w, h, withDepth) => {
      const rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        depthBuffer: withDepth,
        stencilBuffer: false
      });
      if (!THREE.MathUtils.isPowerOfTwo(w) || !THREE.MathUtils.isPowerOfTwo(h)) {
        rt.texture.generateMipmaps = false;
      }
      return rt;
    };

    let renderTarget = createReflectorTarget(currentWidth, currentHeight, true);
    let blurTempTarget = createReflectorTarget(currentWidth, currentHeight, false);
    let blurRenderTarget = createReflectorTarget(currentWidth, currentHeight, false);

    const blurQuadGeom = new THREE.PlaneGeometry(2, 2);
    const blurCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: renderTarget.texture },
        uTexelSize: { value: new THREE.Vector2(1.0 / currentWidth, 1.0 / currentHeight) },
        uDirection: { value: new THREE.Vector2(1, 0) },
        uBlurStrength: { value: blurStrength }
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
    if (material.uniforms.uBlurStrength) material.uniforms.uBlurStrength.value = blurStrength;
    material.uniforms.color.value = color;
    material.uniforms.textureMatrix.value = textureMatrix;
    if (material.uniforms.uFadeStart) material.uniforms.uFadeStart.value = fadeStart;
    if (material.uniforms.uFadeEnd) material.uniforms.uFadeEnd.value = fadeEnd;
    if (material.uniforms.uReflectivity) material.uniforms.uReflectivity.value = reflectivity;
    if (material.uniforms.uVerticalFadeHeight) material.uniforms.uVerticalFadeHeight.value = verticalFadeHeight;

    this.material = material;

    /**
     * Set dual-pass floor roughness blur strength in [0.0 .. 1.0].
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
     * Resize internal reflection & blur targets cleanly (e.g. 2048x2048 for Capture Studio),
     * disposing old GPU targets before reallocating.
     * @param {number} width
     * @param {number} height
     */
    this.setResolution = function (width, height) {
      const nextW = Math.max(1, Math.round(Number(width) || 1024));
      const nextH = Math.max(1, Math.round(Number(height) || 1024));
      if (nextW === currentWidth && nextH === currentHeight) {
        return { width: currentWidth, height: currentHeight };
      }

      if (renderTarget && typeof renderTarget.dispose === 'function') renderTarget.dispose();
      if (blurTempTarget && typeof blurTempTarget.dispose === 'function') blurTempTarget.dispose();
      if (blurRenderTarget && typeof blurRenderTarget.dispose === 'function') blurRenderTarget.dispose();

      currentWidth = nextW;
      currentHeight = nextH;
      renderTarget = createReflectorTarget(currentWidth, currentHeight, true);
      blurTempTarget = createReflectorTarget(currentWidth, currentHeight, false);
      blurRenderTarget = createReflectorTarget(currentWidth, currentHeight, false);

      material.uniforms.tDiffuse.value = renderTarget.texture;
      if (material.uniforms.tBlurred) {
        material.uniforms.tBlurred.value = blurStrength > 0.001 ? blurRenderTarget.texture : renderTarget.texture;
      }
      blurMaterial.uniforms.tSource.value = renderTarget.texture;
      blurMaterial.uniforms.uTexelSize.value.set(1.0 / currentWidth, 1.0 / currentHeight);

      return { width: currentWidth, height: currentHeight };
    };

    this.getResolution = function () {
      return { width: currentWidth, height: currentHeight };
    };

    /**
     * Update fade, tint, reflectivity, and vertical fade height uniforms in-place.
     * @param {{ fadeStart?: number, fadeEnd?: number, reflectivity?: number, color?: THREE.ColorRepresentation, verticalFadeHeight?: number }} [opts]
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

      // Update world-space floor fade uniforms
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

      // Avoid rendering when reflector is facing away from camera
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

        // Update persistent clip plane & uniform IN-PLACE (never mutate renderer.clippingPlanes length!)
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

      // Keep HalfFloatType reflection & blur targets strictly in linear space (never SRGBColorSpace on HalfFloat)
      renderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurTempTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      blurRenderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;
      scope.visible = false;

      // Temporarily hide sibling floor overlays, viewport helpers, and section stencil caps
      // so they never occlude or appear as giant unmasked shapes in the reflection pass.
      /** @type {Array<{ obj: THREE.Object3D, visible: boolean }>} */
      const hiddenFloorSiblings = [];
      /** @param {THREE.Object3D} obj */
      const shouldHideInReflection = (obj) => {
        if (!obj || obj === scope || obj === scene || !obj.visible) return false;
        if (obj.userData && obj.userData.isViewportHelper === true) return true;
        const nm = obj.name;
        return (
          nm === 'realview_floor_disc' ||
          nm === 'realview_ground_shadow_plane' ||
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

        // Render reflection against transparent background so ONLY the 3D model reflects on the studio floor
        // (eliminating backdrop double-blend haze & dark halos around blurred reflections on light studios).
        scene.background = null;
        renderer.setRenderTarget(renderTarget);
        if (renderer.state && renderer.state.buffers && renderer.state.buffers.depth) {
          renderer.state.buffers.depth.setMask(true);
        }
        if (canManageClear) renderer.setClearColor(0x000000, 0);
        if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
        renderer.render(scene, activeVirtualCamera);

        if (blurStrength > 0.001) {
          blurMaterial.uniforms.tSource.value = renderTarget.texture;
          blurMaterial.uniforms.uDirection.value.set(1, 0);
          renderer.setRenderTarget(blurTempTarget);
          renderer.render(blurScene, blurCamera);

          blurMaterial.uniforms.tSource.value = blurTempTarget.texture;
          blurMaterial.uniforms.uDirection.value.set(0, 1);
          renderer.setRenderTarget(blurRenderTarget);
          renderer.render(blurScene, blurCamera);

          if (material.uniforms.tBlurred) {
            material.uniforms.tBlurred.value = blurRenderTarget.texture;
          }
        } else if (material.uniforms.tBlurred) {
          material.uniforms.tBlurred.value = renderTarget.texture;
        }
      } finally {
        scene.background = savedBackground;
        if (canManageClear && savedClearColor) renderer.setClearColor(savedClearColor, savedClearAlpha);
        for (let hi = 0; hi < hiddenFloorSiblings.length; hi++) {
          hiddenFloorSiblings[hi].obj.visible = hiddenFloorSiblings[hi].visible;
        }
        if (isOrtho) {
          // Disable persistent clip plane IN-PLACE without altering renderer.clippingPlanes length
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

    this.getBlurRenderTarget = function () {
      return blurRenderTarget;
    };

    this.getBlurMaterial = function () {
      return blurMaterial;
    };

    this.dispose = function () {
      if (renderTarget && typeof renderTarget.dispose === 'function') {
        renderTarget.dispose();
      }
      if (blurTempTarget && typeof blurTempTarget.dispose === 'function') {
        blurTempTarget.dispose();
      }
      if (blurRenderTarget && typeof blurRenderTarget.dispose === 'function') {
        blurRenderTarget.dispose();
      }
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
