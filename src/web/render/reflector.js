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
 * @property {typeof ReflectorShader} [shader]
 */

export const ReflectorShader = {
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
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
    varying vec4 vUv;
    varying vec3 vWorldPos;

    void main() {
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPos = worldPosition.xyz;
      vUv = textureMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform float uFadeStart;
    uniform float uFadeEnd;
    uniform float uReflectivity;
    uniform vec3 uFloorOrigin;
    uniform vec3 uFloorNormal;
    uniform vec3 uCameraPos;
    uniform float uVerticalFadeHeight;

    varying vec4 vUv;
    varying vec3 vWorldPos;

    void main() {
      float wSafe = max(abs(vUv.w), 1e-5);
      vec2 projUv = vUv.xy / wSafe;
      vec4 base = texture2D(tDiffuse, clamp(projUv, vec2(0.001), vec2(0.999)));

      // World-space radial distance from floor origin along the reflector plane
      vec3 floorN = normalize(uFloorNormal);
      vec3 relWorld = vWorldPos - uFloorOrigin;
      float worldHeightAboveFloor = dot(relWorld, floorN);
      vec3 planarOffset = relWorld - floorN * worldHeightAboveFloor;
      float radialDist = length(planarOffset);
      float radialFade = 1.0 - smoothstep(uFadeStart, max(uFadeEnd, uFadeStart + 0.001), radialDist);

      // World-space vertical/height fade relative to floor plane (screen-space independent)
      float camHeightAboveFloor = max(0.0, dot(uCameraPos - uFloorOrigin, floorN));
      float heightScale = max(uVerticalFadeHeight, 1.0);
      float heightRatio = clamp(camHeightAboveFloor / heightScale, 0.0, 1.0);
      float distFromOriginHeight = clamp(radialDist / heightScale, 0.0, 1.0);
      float verticalFalloff = mix(1.0, 0.28, smoothstep(0.0, 1.0, distFromOriginHeight))
                            * mix(0.65, 1.0, smoothstep(0.0, 0.35, heightRatio));

      float alpha = clamp(radialFade * radialFade * verticalFalloff * uReflectivity, 0.0, 0.92);
      vec3 tinted = mix(base.rgb, base.rgb * color, 0.28);

      gl_FragColor = vec4(tinted, alpha);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `
};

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
    const textureWidth = options.textureWidth || 512;
    const textureHeight = options.textureHeight || 512;
    const clipBias = options.clipBias || 0;
    const shader = options.shader || ReflectorShader;
    const fadeStart = options.fadeStart !== undefined ? options.fadeStart : 0.0;
    const fadeEnd = options.fadeEnd !== undefined ? options.fadeEnd : 500.0;
    const reflectivity = options.reflectivity !== undefined ? options.reflectivity : 0.42;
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
    const q = new THREE.Vector4();
    const textureMatrix = new THREE.Matrix4();
    const virtualPerspCamera = new THREE.PerspectiveCamera();
    const virtualOrthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);

    const renderTarget = new THREE.WebGLRenderTarget(textureWidth, textureHeight, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType
    });

    if (!THREE.MathUtils.isPowerOfTwo(textureWidth) || !THREE.MathUtils.isPowerOfTwo(textureHeight)) {
      renderTarget.texture.generateMipmaps = false;
    }

    const material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(shader.uniforms),
      fragmentShader: shader.fragmentShader,
      vertexShader: shader.vertexShader,
      transparent: true,
      depthWrite: false
    });

    material.uniforms.tDiffuse.value = renderTarget.texture;
    material.uniforms.color.value = color;
    material.uniforms.textureMatrix.value = textureMatrix;
    if (material.uniforms.uFadeStart) material.uniforms.uFadeStart.value = fadeStart;
    if (material.uniforms.uFadeEnd) material.uniforms.uFadeEnd.value = fadeEnd;
    if (material.uniforms.uReflectivity) material.uniforms.uReflectivity.value = reflectivity;
    if (material.uniforms.uVerticalFadeHeight) material.uniforms.uVerticalFadeHeight.value = verticalFadeHeight;

    this.material = material;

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
      if (!camera || !renderer || !scene) return;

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

      if (renderer.outputColorSpace) {
        renderTarget.texture.colorSpace = renderer.outputColorSpace;
      }
      scope.visible = false;

      const currentRenderTarget = renderer.getRenderTarget();
      const currentXrEnabled = renderer.xr ? renderer.xr.enabled : false;
      const currentShadowAutoUpdate = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;

      try {
        if (renderer.xr) renderer.xr.enabled = false;
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;

        renderer.setRenderTarget(renderTarget);
        if (renderer.state && renderer.state.buffers && renderer.state.buffers.depth) {
          renderer.state.buffers.depth.setMask(true);
        }

        if (renderer.autoClear === false) renderer.clear();
        renderer.render(scene, activeVirtualCamera);
      } finally {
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

    this.dispose = function () {
      if (renderTarget && typeof renderTarget.dispose === 'function') {
        renderTarget.dispose();
      }
      if (material && typeof material.dispose === 'function') {
        material.dispose();
      }
    };
  }
}

Reflector.ReflectorShader = ReflectorShader;
