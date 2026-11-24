/**
 * CAD Viewport Host Controller, Studio Camera Engine & Web Worker Bridge (v2.0.0 - Full Restored)
 * Three.js WebGL rendering, 4-point studio lights, PMREM environment, ground contact shadows,
 * interaction raycasting (3D section gizmo dragging, measurement snapping), camera tweening, hotkeys & Host IPC.
 */

// 1. Viewport Initialization, Studio Lighting, PMREM & Worker Bridge
    // 1. Initialize Three.js Viewport
    let currentWorker = null;
    let stlWorker = null;
    let solidworksWorker = null;
    let meshWorker = null;
    let workerReady = false;
    let stepWorkerBusy = false;
    let stlWorkerBusy = false;
    let solidworksWorkerBusy = false;
    let meshWorkerBusy = false;
    let workerIdleTimer = null;
    const STEP_WORKER_IDLE_TIMEOUT_MS = 45000;
    let pendingFileBuffer = null;
    let pendingFileName = '';
    let activeCadFormat = 'STEP';
    let activeLoadId = 0;
    let workerDispatchedLoadId = 0;
    let animFrameId = null;

    // On-Demand Rendering Dirty Flag State
    let renderDirtyFrames = 4;
    const _lastCameraPos = typeof THREE !== 'undefined' ? new THREE.Vector3(Infinity, Infinity, Infinity) : null;
    const _lastCameraQuat = typeof THREE !== 'undefined' ? new THREE.Quaternion() : null;
    let _lastCameraZoom = -1;

    function requestRender(frames = 2) {
      const count = (typeof frames === 'number' && frames > 0) ? Math.ceil(frames) : 2;
      if (count > renderDirtyFrames) {
        renderDirtyFrames = count;
      }
    }
    if (typeof window !== 'undefined') {
      window.requestRender = requestRender;
    }

    function patchMeshBvhRaycast() {
      if (typeof THREE === 'undefined' || !THREE.Mesh || !THREE.Mesh.prototype) return false;
      const bvhLib = (typeof window !== 'undefined' && window.MeshBVHLib)
        ? window.MeshBVHLib
        : (typeof MeshBVHLib !== 'undefined' ? MeshBVHLib : null);
      if (bvhLib && typeof bvhLib.acceleratedRaycast === 'function') {
        THREE.Mesh.prototype.raycast = bvhLib.acceleratedRaycast;
        if (THREE.BufferGeometry && THREE.BufferGeometry.prototype) {
          if (typeof bvhLib.computeBoundsTree === 'function') {
            THREE.BufferGeometry.prototype.computeBoundsTree = bvhLib.computeBoundsTree;
          }
          if (typeof bvhLib.disposeBoundsTree === 'function') {
            THREE.BufferGeometry.prototype.disposeBoundsTree = bvhLib.disposeBoundsTree;
          }
        }
        return true;
      }
      return false;
    }
    patchMeshBvhRaycast();

    function applyAgXToneMappingShader() {
      if (typeof THREE === 'undefined' || !THREE.ShaderChunk || THREE._agxPatched) return;
      if (typeof THREE.ShaderChunk.tonemapping_pars_fragment === 'string') {
        // Refine ACESFilmicToneMapping with AgX-inspired chroma-preserving highlight rolloff
        // so saturated safety oranges (#ea580c / #f97316) and specular metals retain hue fidelity
        THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
          'return saturate( ( color * ( 2.51 * color + 0.03 ) ) / ( color * ( 2.43 * color + 0.59 ) + 0.14 ) );',
          'vec3 agxIn = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104) * max(color, vec3(0.0)); vec3 mapped = saturate((agxIn * (2.51 * agxIn + 0.03)) / (agxIn * (2.43 * agxIn + 0.59) + 0.14)); return saturate(mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116) * mapped);'
        );
        THREE._agxPatched = true;
      }
    }
    applyAgXToneMappingShader();

    function detectCadFormat(name) {
      if (!name) return 'STEP';
      const ext = name.toLowerCase().split('.').pop();
      if (ext === 'stl') return 'STL';
      if (ext === '3mf') return '3MF';
      if (ext === 'obj') return 'OBJ';
      if (ext === 'ply') return 'PLY';
      if (ext === 'glb') return 'GLB';
      if (ext === 'gltf') return 'GLTF';
      if (ext === 'iges' || ext === 'igs') return 'IGES';
      if (ext === 'brep') return 'BREP';
      if (ext === 'sldprt') return 'SLDPRT';
      if (ext === 'sldasm') return 'SLDASM';
      return 'STEP';
    }

    function isSolidWorksFormat(fmt) {
      return fmt === 'SLDPRT' || fmt === 'SLDASM';
    }

    function isDirectMeshFormat(fmt) {
      return fmt === '3MF' || fmt === 'OBJ' || fmt === 'PLY' || fmt === 'GLB' || fmt === 'GLTF';
    }

    // Active Viewport Framing (Right Inspector Drawer Offset via Camera setViewOffset)
    const VIEWPORT_INSET_DURATION_MS = 200;
    let _currentViewportInsetPx = 0;
    let _targetViewportInsetPx = 0;
    let _viewportInsetAnimStartPx = 0;
    let _viewportInsetAnimStartTime = 0;
    let _viewportInsetAnimActive = false;
    let _drawerMutationObserver = null;

    function detectActiveDrawerInsetPx() {
      if (typeof document === 'undefined') return 0;
      const bodyOpen = Boolean(document.body && document.body.classList && document.body.classList.contains('drawer-open'));
      const drawerEl = (typeof document.getElementById === 'function') ? document.getElementById('inspector-drawer') : null;
      const drawerOpen = Boolean(drawerEl && drawerEl.classList && drawerEl.classList.contains('open'));
      if (!bodyOpen && !drawerOpen) return 0;

      let width = 360;
      if (drawerEl) {
        const rectW = (typeof drawerEl.getBoundingClientRect === 'function') ? drawerEl.getBoundingClientRect().width : 0;
        const offsetW = typeof drawerEl.offsetWidth === 'number' ? drawerEl.offsetWidth : 0;
        if (rectW > 40) width = Math.round(rectW);
        else if (offsetW > 40) width = Math.round(offsetW);
      }
      const fullW = (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280;
      return Math.max(0, Math.min(width, Math.max(0, fullW - 240)));
    }

    function applyViewportInsetToCamera(cam, insetPx) {
      if (!cam) return;
      const w = Math.max(1, (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280);
      const h = Math.max(1, (typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800);
      const clamped = Math.max(0, Math.min(Number(insetPx) || 0, Math.max(0, w - 240)));
      if (clamped > 0.5) {
        if (typeof cam.setViewOffset === 'function') {
          cam.setViewOffset(w, h, Math.round(clamped / 2), 0, w, h);
        }
      } else if (typeof cam.clearViewOffset === 'function') {
        cam.clearViewOffset();
      }
      if (typeof cam.updateProjectionMatrix === 'function') {
        cam.updateProjectionMatrix();
      }
    }

    function applyViewportInsetToCameras(insetPx) {
      if (orthoCamera) applyViewportInsetToCamera(orthoCamera, insetPx);
      if (perspCamera) applyViewportInsetToCamera(perspCamera, insetPx);
      if (camera && camera !== orthoCamera && camera !== perspCamera) {
        applyViewportInsetToCamera(camera, insetPx);
      }
    }

    function setActiveViewportInset(drawerPx, immediate = false) {
      const fullW = Math.max(1, (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280);
      const clamped = Math.max(0, Math.min(Number(drawerPx) || 0, Math.max(0, fullW - 240)));

      if (immediate === true || animFrameId === null) {
        _targetViewportInsetPx = clamped;
        _currentViewportInsetPx = clamped;
        _viewportInsetAnimActive = false;
        applyViewportInsetToCameras(_currentViewportInsetPx);
        requestRender(3);
        return _currentViewportInsetPx;
      }

      if (Math.abs(clamped - _targetViewportInsetPx) < 0.5 && (_viewportInsetAnimActive || Math.abs(clamped - _currentViewportInsetPx) < 0.5)) {
        applyViewportInsetToCameras(_currentViewportInsetPx);
        return _targetViewportInsetPx;
      }

      _viewportInsetAnimStartPx = _currentViewportInsetPx;
      _targetViewportInsetPx = clamped;
      _viewportInsetAnimStartTime = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
      _viewportInsetAnimActive = true;
      requestRender(16);
      return _targetViewportInsetPx;
    }

    function getViewportMouseNDC(clientX, clientY, targetVec) {
      const domEl = (typeof renderer !== 'undefined' && renderer && renderer.domElement)
        ? renderer.domElement
        : ((typeof document !== 'undefined' && typeof document.getElementById === 'function') ? document.getElementById('canvas-container') : null);
      const rect = (domEl && typeof domEl.getBoundingClientRect === 'function')
        ? domEl.getBoundingClientRect()
        : {
            left: 0,
            top: 0,
            width: (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1,
            height: (typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 1
          };
      const rectW = (rect && rect.width > 0) ? rect.width : ((typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1);
      const rectH = (rect && rect.height > 0) ? rect.height : ((typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 1);
      const rectLeft = (rect && typeof rect.left === 'number') ? rect.left : 0;
      const rectTop = (rect && typeof rect.top === 'number') ? rect.top : 0;

      // Three.js raycaster.setFromCamera(ndc, camera) automatically applies camera.projectionMatrixInverse
      // which already incorporates camera.setViewOffset(...), so NDC stays strictly relative to container rect.
      const ndcX = ((clientX - rectLeft) / rectW) * 2 - 1;
      const ndcY = -((clientY - rectTop) / rectH) * 2 + 1;
      if (targetVec && typeof targetVec.set === 'function') {
        targetVec.set(ndcX, ndcY);
        return targetVec;
      }
      return (typeof THREE !== 'undefined' && typeof THREE.Vector2 === 'function')
        ? new THREE.Vector2(ndcX, ndcY)
        : { x: ndcX, y: ndcY };
    }

    if (typeof window !== 'undefined') {
      window.setActiveViewportInset = setActiveViewportInset;
      window.getActiveViewportInset = () => _currentViewportInsetPx;
      window.getViewportMouseNDC = getViewportMouseNDC;
    }

    function computeSafeCameraDistance(targetBox, padding = 1.25) {
      if (!targetBox || targetBox.isEmpty()) return 100;
      const sphere = new THREE.Sphere();
      targetBox.getBoundingSphere(sphere);
      const radius = Math.max(sphere.radius, 1.0);

      const fov = (camera && camera.isPerspectiveCamera && camera.fov) ? camera.fov : 45;
      const fullW = (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280;
      const fullH = (typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800;
      const activeDrawerPx = _targetViewportInsetPx > 0 ? _targetViewportInsetPx : detectActiveDrawerInsetPx();
      const visibleWidth = Math.max(240, fullW - activeDrawerPx);
      const visibleAspect = Math.max(visibleWidth / fullH, 0.1);
      const vFovRad = fov * (Math.PI / 180);
      const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * visibleAspect);

      // Exact distance required so bounding sphere fits completely inside BOTH vertical & unobstructed horizontal frustum planes:
      const distV = radius / Math.sin(vFovRad / 2);
      const distH = radius / Math.sin(hFovRad / 2);
      return Math.max(distV, distH, 10) * padding;
    }

    // =============================================================
    // RealView v2 Studio Pipeline: 3 Float16 HDRI Scene Presets + Auto-Threshold SSAO
    // =============================================================
    const REALVIEW_SCENE_PRESETS = Object.freeze({
      sw_studio_light: {
        id: 'sw_studio_light',
        label: 'SolidWorks Studio Light',
        isLight: true,
        backdropStops: ['#c8d6e8', '#e6edf5', '#f8fafc', '#f8fafc'],
        floorFadeRgb: '248, 250, 252',
        reflectorColor: 0xf4f7fb,
        reflectivity: 0.42,
        shadowOpacity: 0.26,
        exposure: 1.22,
        keyMult: 1.42,
        rimMult: 2.0,
        ambientMult: 1.30,
        horizonTint: { cool: [0.68, 0.76, 0.86], warm: [0.88, 0.85, 0.80] },
        floorTint: [0.22, 0.24, 0.28],
        domeTint: [0.30, 0.34, 0.40],
        softboxes: [
          { u0: 0.22, v0: 0.84, su: 0.16, sv: 0.11, r: 3.8, g: 3.75, b: 3.65 },
          { u0: 0.70, v0: 0.83, su: 0.15, sv: 0.11, r: 3.5, g: 3.6, b: 3.75 },
          { u0: 0.14, v0: 0.66, su: 0.06, sv: 0.15, r: 2.9, g: 2.8, b: 2.65 },
          { u0: 0.64, v0: 0.68, su: 0.06, sv: 0.15, r: 2.7, g: 2.9, b: 3.25 },
          { u0: 0.88, v0: 0.72, su: 0.05, sv: 0.12, r: 2.4, g: 2.5, b: 2.7 }
        ]
      },
      industrial_dark: {
        id: 'industrial_dark',
        label: 'Industrial Graphite Dark',
        isLight: false,
        backdropStops: ['#0a0d14', '#141a26', '#181f2c', '#181f2c'],
        floorFadeRgb: '24, 31, 44',
        reflectorColor: 0x64748b,
        reflectivity: 0.36,
        shadowOpacity: 0.42,
        exposure: 1.24,
        keyMult: 1.48,
        rimMult: 2.25,
        ambientMult: 1.18,
        horizonTint: { cool: [0.32, 0.48, 0.65], warm: [0.58, 0.46, 0.36] },
        floorTint: [0.04, 0.05, 0.07],
        domeTint: [0.09, 0.105, 0.14],
        softboxes: [
          { u0: 0.21, v0: 0.82, su: 0.14, sv: 0.10, r: 3.4, g: 3.3, b: 3.15 },
          { u0: 0.69, v0: 0.82, su: 0.14, sv: 0.10, r: 3.2, g: 3.3, b: 3.45 },
          { u0: 0.16, v0: 0.66, su: 0.05, sv: 0.14, r: 2.8, g: 2.6, b: 2.35 },
          { u0: 0.63, v0: 0.68, su: 0.05, sv: 0.15, r: 2.3, g: 2.75, b: 3.25 },
          { u0: 0.87, v0: 0.65, su: 0.04, sv: 0.10, r: 2.1, g: 2.3, b: 2.6 }
        ]
      },
      showroom: {
        id: 'showroom',
        label: 'Showroom Dual-Strip',
        isLight: false,
        backdropStops: ['#0e1118', '#1b202b', '#242a36', '#1f2531'],
        floorFadeRgb: '31, 37, 49',
        reflectorColor: 0xdbe4f0,
        reflectivity: 0.48,
        shadowOpacity: 0.36,
        exposure: 1.28,
        keyMult: 1.55,
        rimMult: 2.45,
        ambientMult: 1.22,
        horizonTint: { cool: [0.38, 0.56, 0.78], warm: [0.76, 0.56, 0.38] },
        floorTint: [0.05, 0.06, 0.08],
        domeTint: [0.07, 0.08, 0.11],
        softboxes: [
          // Dual long warm + cool overhead light strips for automotive / anodized highlights
          { u0: 0.26, v0: 0.86, su: 0.22, sv: 0.055, r: 4.1, g: 3.45, b: 2.65 },
          { u0: 0.74, v0: 0.86, su: 0.22, sv: 0.055, r: 2.55, g: 3.35, b: 4.25 },
          { u0: 0.12, v0: 0.62, su: 0.04, sv: 0.18, r: 3.6, g: 2.85, b: 2.0 },
          { u0: 0.62, v0: 0.62, su: 0.04, sv: 0.18, r: 2.1, g: 3.05, b: 4.0 },
          { u0: 0.90, v0: 0.72, su: 0.05, sv: 0.14, r: 2.8, g: 2.9, b: 3.2 }
        ]
      }
    });

    const SSAO_AUTO_TRIANGLE_THRESHOLD = 150000;
    let isWireframeActive = false;
    let isRealViewActive = false;
    let activeRealViewScene = 'industrial_dark';
    let _userSelectedRealViewScene = false;
    let groundShadowPlane = null;
    let realViewFloorDisc = null;
    let realViewReflector = null;
    let realViewBackdropTex = null;
    let realViewSavedBackground = null;
    let realViewEnvTexture = null;
    const realViewEnvCache = Object.create(null);
    let realViewSavedLights = null;

    // Auto-Threshold WebGL2 Screen-Space Ambient Occlusion (SSAO) State
    let _ssaoManualOverride = null; // null = auto (<150k tris in RealView), true/false = manual override
    let _ssaoEnabled = false;
    let _lastModelTriangleCount = 0;
    let _ssaoHardwareSupported = null;
    let _ssaoRenderTarget = null;
    let _ssaoScene = null;
    let _ssaoCamera = null;
    let _ssaoMaterial = null;
    let _ssaoQuadGeom = null;

    function resolveRealViewPreset(presetId) {
      if (typeof presetId === 'string' && REALVIEW_SCENE_PRESETS[presetId]) {
        return REALVIEW_SCENE_PRESETS[presetId];
      }
      const isLight = typeof document !== 'undefined' &&
        ((document.documentElement && typeof document.documentElement.getAttribute === 'function' && document.documentElement.getAttribute('data-theme') === 'light') ||
         (document.body && document.body.classList && document.body.classList.contains('theme-light')));
      return isLight ? REALVIEW_SCENE_PRESETS.sw_studio_light : REALVIEW_SCENE_PRESETS.industrial_dark;
    }

    function createRealViewBackdropTexture(presetOrIsLight) {
      if (typeof document === 'undefined') return null;
      const preset = (typeof presetOrIsLight === 'string' && REALVIEW_SCENE_PRESETS[presetOrIsLight])
        ? REALVIEW_SCENE_PRESETS[presetOrIsLight]
        : (typeof presetOrIsLight === 'boolean'
            ? (presetOrIsLight ? REALVIEW_SCENE_PRESETS.sw_studio_light : REALVIEW_SCENE_PRESETS.industrial_dark)
            : resolveRealViewPreset(activeRealViewScene));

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
      tex.encoding = THREE.sRGBEncoding;
      return tex;
    }

    function createFloorFadeTexture(presetOrIsLight) {
      if (typeof document === 'undefined') return null;
      const preset = (typeof presetOrIsLight === 'string' && REALVIEW_SCENE_PRESETS[presetOrIsLight])
        ? REALVIEW_SCENE_PRESETS[presetOrIsLight]
        : (typeof presetOrIsLight === 'boolean'
            ? (presetOrIsLight ? REALVIEW_SCENE_PRESETS.sw_studio_light : REALVIEW_SCENE_PRESETS.industrial_dark)
            : resolveRealViewPreset(activeRealViewScene));

      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const grad = ctx.createRadialGradient(256, 256, 10, 256, 256, 256);
      const rgb = preset.floorFadeRgb;
      grad.addColorStop(0.0, `rgba(${rgb}, 0.0)`);
      grad.addColorStop(0.28, `rgba(${rgb}, 0.0)`);
      grad.addColorStop(0.50, `rgba(${rgb}, 0.12)`);
      grad.addColorStop(0.70, `rgba(${rgb}, 0.45)`);
      grad.addColorStop(0.88, `rgba(${rgb}, 0.85)`);
      grad.addColorStop(1.0, `rgba(${rgb}, 1.0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 512, 512);
      const tex = new THREE.CanvasTexture(canvas);
      tex.encoding = THREE.sRGBEncoding;
      return tex;
    }

    function getSsaoState() {
      return {
        enabled: Boolean(_ssaoEnabled),
        manualOverride: _ssaoManualOverride,
        mode: _ssaoManualOverride === null ? 'auto' : 'manual',
        triangleCount: _lastModelTriangleCount,
        autoThreshold: SSAO_AUTO_TRIANGLE_THRESHOLD,
        hardwareSupported: _ssaoHardwareSupported !== false
      };
    }

    function evaluateAutoSsao(triangleCount) {
      if (typeof triangleCount === 'number' && isFinite(triangleCount) && triangleCount >= 0) {
        _lastModelTriangleCount = triangleCount;
      }
      const prev = _ssaoEnabled;
      if (_ssaoManualOverride !== null) {
        _ssaoEnabled = Boolean(_ssaoManualOverride);
      } else {
        _ssaoEnabled = Boolean(
          isRealViewActive &&
          _lastModelTriangleCount > 0 &&
          _lastModelTriangleCount < SSAO_AUTO_TRIANGLE_THRESHOLD
        );
      }
      if (prev !== _ssaoEnabled) {
        if (typeof window !== 'undefined' && window.CadStore) {
          if (typeof window.CadStore.set === 'function') window.CadStore.set('ssaoEnabled', _ssaoEnabled, { silent: true });
          if (typeof window.CadStore.emit === 'function') window.CadStore.emit('ssaoChanged', getSsaoState());
        }
        requestRender(3);
      }
      return _ssaoEnabled;
    }

    function setSsaoEnabled(enable) {
      if (enable === null || enable === 'auto' || enable === undefined) {
        _ssaoManualOverride = null;
        return evaluateAutoSsao();
      }
      _ssaoManualOverride = Boolean(enable);
      _ssaoEnabled = Boolean(enable);
      if (typeof window !== 'undefined' && window.CadStore) {
        if (typeof window.CadStore.set === 'function') window.CadStore.set('ssaoEnabled', _ssaoEnabled, { silent: true });
        if (typeof window.CadStore.emit === 'function') window.CadStore.emit('ssaoChanged', getSsaoState());
      }
      requestRender(3);
      return _ssaoEnabled;
    }

    function canUseWebGL2Ssao() {
      if (_ssaoHardwareSupported === false) return false;
      if (typeof THREE === 'undefined' || !renderer || !renderer.capabilities) return false;
      const supported = Boolean(
        renderer.capabilities.isWebGL2 &&
        typeof THREE.DepthTexture === 'function' &&
        typeof THREE.WebGLRenderTarget === 'function' &&
        typeof THREE.ShaderMaterial === 'function' &&
        typeof THREE.DepthStencilFormat !== 'undefined' &&
        typeof THREE.UnsignedInt248Type !== 'undefined'
      );
      _ssaoHardwareSupported = supported;
      return supported;
    }

    function ensureSsaoResources() {
      if (!canUseWebGL2Ssao()) return false;
      const dpr = (typeof renderer.getPixelRatio === 'function') ? renderer.getPixelRatio() : 1;
      const w = Math.max(1, Math.round(((typeof window !== 'undefined' && window.innerWidth) || 1280) * dpr));
      const h = Math.max(1, Math.round(((typeof window !== 'undefined' && window.innerHeight) || 800) * dpr));

      if (!_ssaoRenderTarget) {
        const depthTex = new THREE.DepthTexture(w, h, THREE.UnsignedInt248Type);
        depthTex.format = THREE.DepthStencilFormat;
        depthTex.minFilter = THREE.NearestFilter;
        depthTex.magFilter = THREE.NearestFilter;

        _ssaoRenderTarget = new THREE.WebGLRenderTarget(w, h, {
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          format: THREE.RGBAFormat,
          stencilBuffer: true,
          depthBuffer: true,
          depthTexture: depthTex
        });
      } else if (_ssaoRenderTarget.width !== w || _ssaoRenderTarget.height !== h) {
        _ssaoRenderTarget.setSize(w, h);
      }

      if (!_ssaoMaterial) {
        _ssaoMaterial = new THREE.ShaderMaterial({
          uniforms: {
            tColor: { value: _ssaoRenderTarget.texture },
            tDepth: { value: _ssaoRenderTarget.depthTexture },
            uResolution: { value: new THREE.Vector2(w, h) },
            uCameraNear: { value: 0.1 },
            uCameraFar: { value: 50000.0 },
            uIsOrtho: { value: 1.0 },
            uAoIntensity: { value: 0.36 },
            uAoRadiusPx: { value: 6.5 }
          },
          vertexShader: [
            'varying vec2 vUv;',
            'void main() {',
            '  vUv = uv;',
            '  gl_Position = vec4(position.xy, 0.0, 1.0);',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform sampler2D tColor;',
            'uniform sampler2D tDepth;',
            'uniform vec2 uResolution;',
            'uniform float uCameraNear;',
            'uniform float uCameraFar;',
            'uniform float uIsOrtho;',
            'uniform float uAoIntensity;',
            'uniform float uAoRadiusPx;',
            'varying vec2 vUv;',
            'float linearizeDepth(float d) {',
            '  if (uIsOrtho > 0.5) {',
            '    return mix(uCameraNear, uCameraFar, d);',
            '  }',
            '  float z = d * 2.0 - 1.0;',
            '  return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-4);',
            '}',
            'void main() {',
            '  vec4 baseCol = texture2D(tColor, vUv);',
            '  float centerRaw = texture2D(tDepth, vUv).r;',
            '  if (centerRaw >= 0.99995) {',
            '    gl_FragColor = baseCol;',
            '    return;',
            '  }',
            '  float centerDepth = linearizeDepth(centerRaw);',
            '  vec2 texel = uAoRadiusPx / max(uResolution, vec2(1.0));',
            '  float span = max(abs(uCameraFar - uCameraNear), 1.0);',
            '  float rangeThresh = (uIsOrtho > 0.5) ? (span * 0.00045) : max(centerDepth * 0.045, 0.15);',
            '  float bias = rangeThresh * 0.04;',
            '  float occ = 0.0;',
            '  vec2 taps[8];',
            '  taps[0] = vec2( 1.0,  0.0);',
            '  taps[1] = vec2(-1.0,  0.0);',
            '  taps[2] = vec2( 0.0,  1.0);',
            '  taps[3] = vec2( 0.0, -1.0);',
            '  taps[4] = vec2( 0.707,  0.707);',
            '  taps[5] = vec2(-0.707,  0.707);',
            '  taps[6] = vec2( 0.707, -0.707);',
            '  taps[7] = vec2(-0.707, -0.707);',
            '  for (int i = 0; i < 8; i++) {',
            '    vec2 sampleUv = clamp(vUv + taps[i] * texel, vec2(0.001), vec2(0.999));',
            '    float sRaw = texture2D(tDepth, sampleUv).r;',
            '    if (sRaw >= 0.99995) continue;',
            '    float sDepth = linearizeDepth(sRaw);',
            '    float diff = centerDepth - sDepth;',
            '    if (diff > bias && diff < rangeThresh) {',
            '      float falloff = 1.0 - (diff / rangeThresh);',
            '      occ += falloff;',
            '    }',
            '  }',
            '  float ao = 1.0 - clamp((occ / 8.0) * uAoIntensity * 1.65, 0.0, 0.55);',
            '  gl_FragColor = vec4(baseCol.rgb * ao, baseCol.a);',
            '}'
          ].join('\n'),
          depthTest: false,
          depthWrite: false
        });
        _ssaoQuadGeom = new THREE.PlaneGeometry(2, 2);
        const quad = new THREE.Mesh(_ssaoQuadGeom, _ssaoMaterial);
        _ssaoScene = new THREE.Scene();
        _ssaoScene.add(quad);
        _ssaoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      }

      _ssaoMaterial.uniforms.tColor.value = _ssaoRenderTarget.texture;
      _ssaoMaterial.uniforms.tDepth.value = _ssaoRenderTarget.depthTexture;
      _ssaoMaterial.uniforms.uResolution.value.set(w, h);
      return true;
    }

    function disposeSsaoResources() {
      if (_ssaoRenderTarget) {
        if (_ssaoRenderTarget.depthTexture && typeof _ssaoRenderTarget.depthTexture.dispose === 'function') {
          _ssaoRenderTarget.depthTexture.dispose();
        }
        if (typeof _ssaoRenderTarget.dispose === 'function') {
          _ssaoRenderTarget.dispose();
        }
        _ssaoRenderTarget = null;
      }
      if (_ssaoMaterial && typeof _ssaoMaterial.dispose === 'function') {
        _ssaoMaterial.dispose();
        _ssaoMaterial = null;
      }
      if (_ssaoQuadGeom && typeof _ssaoQuadGeom.dispose === 'function') {
        _ssaoQuadGeom.dispose();
        _ssaoQuadGeom = null;
      }
      _ssaoScene = null;
      _ssaoCamera = null;
    }

    function renderViewportFrame() {
      if (!renderer || !scene || !camera) return;
      const hasActiveSectionClip = Boolean(renderer.clippingPlanes && renderer.clippingPlanes.length > 0);
      if (_ssaoEnabled && !hasActiveSectionClip && ensureSsaoResources()) {
        try {
          _ssaoMaterial.uniforms.uCameraNear.value = camera.near;
          _ssaoMaterial.uniforms.uCameraFar.value = camera.far;
          _ssaoMaterial.uniforms.uIsOrtho.value = camera.isOrthographicCamera ? 1.0 : 0.0;
          const prevTarget = renderer.getRenderTarget();
          renderer.setRenderTarget(_ssaoRenderTarget);
          renderer.render(scene, camera);
          renderer.setRenderTarget(prevTarget);
          renderer.render(_ssaoScene, _ssaoCamera);
          return;
        } catch (err) {
          _ssaoHardwareSupported = false;
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[RealView SSAO] Falling back to direct render:', err && err.message ? err.message : err);
          }
          renderer.setRenderTarget(null);
        }
      }
      renderer.render(scene, camera);
    }

    if (typeof window !== 'undefined') {
      window.setSsaoEnabled = setSsaoEnabled;
      window.isSsaoEnabled = () => Boolean(_ssaoEnabled);
      window.getSsaoState = getSsaoState;
      window.SSAO_AUTO_TRIANGLE_THRESHOLD = SSAO_AUTO_TRIANGLE_THRESHOLD;
      window.REALVIEW_SCENE_PRESETS = REALVIEW_SCENE_PRESETS;
    }

    function disposeRealViewFloor() {
      if (groundShadowPlane) {
        if (scene) scene.remove(groundShadowPlane);
        if (groundShadowPlane.geometry) groundShadowPlane.geometry.dispose();
        if (groundShadowPlane.material) {
          if (Array.isArray(groundShadowPlane.material)) {
            groundShadowPlane.material.forEach(m => { if (m && typeof m.dispose === 'function') m.dispose(); });
          } else if (typeof groundShadowPlane.material.dispose === 'function') {
            groundShadowPlane.material.dispose();
          }
        }
        groundShadowPlane = null;
      }
      if (realViewFloorDisc) {
        if (scene) scene.remove(realViewFloorDisc);
        if (realViewFloorDisc.geometry) realViewFloorDisc.geometry.dispose();
        if (realViewFloorDisc.material) {
          if (Array.isArray(realViewFloorDisc.material)) {
            realViewFloorDisc.material.forEach(m => {
              if (m && m.map && typeof m.map.dispose === 'function') m.map.dispose();
              if (m && typeof m.dispose === 'function') m.dispose();
            });
          } else {
            if (realViewFloorDisc.material.map && typeof realViewFloorDisc.material.map.dispose === 'function') {
              realViewFloorDisc.material.map.dispose();
            }
            if (typeof realViewFloorDisc.material.dispose === 'function') {
              realViewFloorDisc.material.dispose();
            }
          }
        }
        realViewFloorDisc = null;
      }
      if (realViewReflector) {
        if (scene) scene.remove(realViewReflector);
        if (realViewReflector.geometry) realViewReflector.geometry.dispose();
        if (typeof realViewReflector.dispose === 'function') {
          realViewReflector.dispose();
        } else if (realViewReflector.material && typeof realViewReflector.material.dispose === 'function') {
          realViewReflector.material.dispose();
        }
        realViewReflector = null;
      }
    }
    if (typeof window !== 'undefined') {
      window.disposeRealViewFloor = disposeRealViewFloor;
    }

    function updateRealViewFloor(active) {
      if (!scene || typeof THREE === 'undefined') return;
      if (!active) {
        disposeRealViewFloor();
        if (typeof contactShadowMesh !== 'undefined' && contactShadowMesh) {
          contactShadowMesh.visible = (typeof snapExportIncludeShadow !== 'undefined') ? Boolean(snapExportIncludeShadow) : true;
        }
        requestRender();
        return;
      }
      if (!modelGroup || modelGroup.children.length === 0) return;

      const box = new THREE.Box3().setFromObject(modelGroup);
      if (box.isEmpty()) return;

      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 10);
      const preset = resolveRealViewPreset(activeRealViewScene);

      disposeRealViewFloor();

      // Prevent duplicate stacked shadow planes / Z-fighting when RealView is active
      if (typeof contactShadowMesh !== 'undefined' && contactShadowMesh) {
        contactShadowMesh.visible = false;
      }

      const floorRadius = Math.max(maxDim * 5.5, 60);

      // 1. Real-Time Planar Floor Reflection (SolidWorks RealView v2 mirror floor, Orthographic + Perspective)
      if (typeof THREE.Reflector === 'function') {
        try {
          const refGeom = new THREE.CircleGeometry(floorRadius, 64);
          realViewReflector = new THREE.Reflector(refGeom, {
            clipBias: 0.002,
            textureWidth: 1024,
            textureHeight: 1024,
            color: preset.reflectorColor,
            fadeStart: maxDim * 0.25,
            fadeEnd: floorRadius * 0.82,
            reflectivity: preset.reflectivity
          });
          realViewReflector.rotation.x = -Math.PI / 2;
          realViewReflector.position.set(center.x, box.min.y - 0.015, center.z);
          realViewReflector.name = 'realview_floor_reflector';
          scene.add(realViewReflector);
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('Reflector creation skipped:', err && err.message ? err.message : err);
          }
          realViewReflector = null;
        }
      }

      // 2. Soft Radial Studio Fade Overlay above Reflector (seamlessly dissolves reflection into studio floor)
      const discGeom = new THREE.CircleGeometry(floorRadius, 64);
      discGeom.rotateX(-Math.PI / 2);
      const fadeTex = createFloorFadeTexture(preset.id);
      const discMat = new THREE.MeshBasicMaterial({
        map: fadeTex,
        transparent: true,
        depthWrite: false
      });
      realViewFloorDisc = new THREE.Mesh(discGeom, discMat);
      realViewFloorDisc.position.set(center.x, box.min.y - 0.010, center.z);
      realViewFloorDisc.name = 'realview_floor_disc';
      scene.add(realViewFloorDisc);

      // 3. Unified Ground Contact Shadow receiving directional keyLight
      const planeGeom = new THREE.PlaneGeometry(floorRadius * 1.8, floorRadius * 1.8);
      planeGeom.rotateX(-Math.PI / 2);
      const planeMat = new THREE.ShadowMaterial({
        opacity: preset.shadowOpacity,
        transparent: true,
        depthWrite: false
      });
      groundShadowPlane = new THREE.Mesh(planeGeom, planeMat);
      groundShadowPlane.position.set(center.x, box.min.y - 0.005, center.z);
      groundShadowPlane.receiveShadow = true;
      groundShadowPlane.name = 'realview_ground_shadow_plane';
      scene.add(groundShadowPlane);
      if (renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      requestRender();
    }

    function applyRealViewPresetVisuals(presetId) {
      const preset = resolveRealViewPreset(presetId);
      activeRealViewScene = preset.id;

      if (renderer) {
        const envTex = getRealViewPresetEnvTexture(renderer, preset.id);
        if (envTex) {
          realViewEnvTexture = envTex;
        }
      }

      if (scene && isRealViewActive) {
        scene.environment = realViewEnvTexture || studioEnvTexture || null;
        if (!realViewSavedBackground) realViewSavedBackground = scene.background;
        if (realViewBackdropTex && typeof realViewBackdropTex.dispose === 'function') {
          realViewBackdropTex.dispose();
        }
        realViewBackdropTex = createRealViewBackdropTexture(preset.id);
        if (realViewBackdropTex && currentDisplayMode !== 'hlr') {
          scene.background = realViewBackdropTex;
        }
      }

      if (renderer && isRealViewActive) {
        renderer.toneMappingExposure = preset.exposure;
      }

      if (isRealViewActive && realViewSavedLights) {
        if (ambientLight && typeof realViewSavedLights.ambient === 'number') {
          ambientLight.intensity = realViewSavedLights.ambient * preset.ambientMult;
        }
        if (keyLight) keyLight.intensity = realViewSavedLights.key * preset.keyMult;
        if (rimLight) rimLight.intensity = realViewSavedLights.rim * preset.rimMult;
      }

      if (isRealViewActive) {
        updateRealViewFloor(true);
      }

      if (typeof window !== 'undefined') {
        window.activeRealViewScene = activeRealViewScene;
        if (window.CadStore) {
          if (typeof window.CadStore.set === 'function') window.CadStore.set('realViewScene', activeRealViewScene, { silent: true });
          if (typeof window.CadStore.emit === 'function') window.CadStore.emit('realViewSceneChanged', { presetId: activeRealViewScene, preset });
        }
      }
      requestRender(3);
      return preset;
    }

    function setRealViewScene(presetId, options = {}) {
      const normalized = String(presetId || '').trim().toLowerCase();
      if (!REALVIEW_SCENE_PRESETS[normalized]) {
        return null;
      }
      activeRealViewScene = normalized;
      _userSelectedRealViewScene = true;

      if (options && options.enableRealView && !isRealViewActive) {
        toggleRealViewMode(true);
      } else {
        applyRealViewPresetVisuals(activeRealViewScene);
      }

      return {
        presetId: activeRealViewScene,
        preset: REALVIEW_SCENE_PRESETS[activeRealViewScene],
        active: Boolean(isRealViewActive)
      };
    }

    if (typeof window !== 'undefined') {
      window.setRealViewScene = setRealViewScene;
      window.getRealViewScene = () => activeRealViewScene;
    }

    function toggleRealViewMode(forceState) {
      try {
        isRealViewActive = (typeof forceState === 'boolean') ? forceState : !isRealViewActive;

        const isLight = typeof document !== 'undefined' &&
          ((document.documentElement && typeof document.documentElement.getAttribute === 'function' && document.documentElement.getAttribute('data-theme') === 'light') ||
           (document.body && document.body.classList && document.body.classList.contains('theme-light')));

        if (isRealViewActive && !_userSelectedRealViewScene) {
          activeRealViewScene = isLight ? 'sw_studio_light' : 'industrial_dark';
        }

        const preset = resolveRealViewPreset(activeRealViewScene);

        if (isRealViewActive && renderer) {
          const envTex = getRealViewPresetEnvTexture(renderer, preset.id);
          if (envTex) realViewEnvTexture = envTex;
        }

        if (scene) {
          scene.environment = isRealViewActive
            ? (realViewEnvTexture || studioEnvTexture || null)
            : (studioEnvTexture || null);

          if (isRealViewActive) {
            if (!realViewSavedBackground) realViewSavedBackground = scene.background;
            if (realViewBackdropTex) realViewBackdropTex.dispose();
            realViewBackdropTex = createRealViewBackdropTexture(preset.id);
            if (realViewBackdropTex && currentDisplayMode !== 'hlr') scene.background = realViewBackdropTex;
          } else {
            if (realViewSavedBackground) {
              scene.background = realViewSavedBackground;
              realViewSavedBackground = null;
            }
            if (realViewBackdropTex) {
              realViewBackdropTex.dispose();
              realViewBackdropTex = null;
            }
          }
        }

        if (typeof gridHelper !== 'undefined' && gridHelper) {
          gridHelper.visible = !isRealViewActive && currentDisplayMode !== 'hlr';
        }

        if (renderer) {
          renderer.toneMappingExposure = isRealViewActive ? preset.exposure : (isLight ? 0.98 : 1.08);
        }

        if (isRealViewActive) {
          if (!realViewSavedLights) {
            realViewSavedLights = {
              ambient: ambientLight ? ambientLight.intensity : (isLight ? 0.38 : 0.35),
              key: keyLight ? keyLight.intensity : (isLight ? 0.92 : 1.05),
              rim: rimLight ? rimLight.intensity : (isLight ? 0.32 : 0.38)
            };
          }
          if (ambientLight) ambientLight.intensity = realViewSavedLights.ambient * preset.ambientMult;
          if (keyLight) keyLight.intensity = realViewSavedLights.key * preset.keyMult;
          if (rimLight) rimLight.intensity = realViewSavedLights.rim * preset.rimMult;
        } else if (realViewSavedLights) {
          if (ambientLight && typeof realViewSavedLights.ambient === 'number') ambientLight.intensity = realViewSavedLights.ambient;
          if (keyLight) keyLight.intensity = realViewSavedLights.key;
          if (rimLight) rimLight.intensity = realViewSavedLights.rim;
          realViewSavedLights = null;
        }

        updateRealViewFloor(isRealViewActive);

        if (modelGroup) {
          modelGroup.traverse((child) => {
            if (!child.isMesh || !child.material || child.userData?.isGhosted) return;
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            const isCustom = !!child.userData?.hasCustomMaterial;
            mats.forEach((mat) => {
              if (!mat || mat.isShaderMaterial) return;
              if (isRealViewActive) {
                mat.envMapIntensity = isCustom ? 2.2 : 2.5;
                if (!isCustom) {
                  mat.metalness = 0.65;
                  mat.roughness = 0.18;
                }
              } else {
                mat.envMapIntensity = 1.0;
                if (!isCustom) {
                  mat.metalness = 0.35;
                  mat.roughness = 0.34;
                }
              }
              mat.needsUpdate = true;
            });
          });
        }

        evaluateAutoSsao();
      } catch (e) {
        console.warn('toggleRealViewMode error:', e);
      }

      if (typeof window !== 'undefined') {
        window.isRealViewActive = isRealViewActive;
        window.activeRealViewScene = activeRealViewScene;
      }
      const rvBtn = document.getElementById('btn-realview');
      if (rvBtn) {
        rvBtn.classList.toggle('active', Boolean(isRealViewActive));
        rvBtn.setAttribute('aria-pressed', isRealViewActive ? 'true' : 'false');
      }
      requestRender(3);
      return Boolean(isRealViewActive);
    }
    if (typeof window !== 'undefined') {
      window.toggleRealViewMode = toggleRealViewMode;
    }

    let isAutoRotateActive = false;
    let isEdgesActive = true; // SolidWorks Shaded with Edges (Default ON)
    let currentDisplayMode = 'shaded_edges'; // 'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra'
    let currentModelCenter = new THREE.Vector3();
    let currentModelDistance = 100;
    let initialCameraState = { position: new THREE.Vector3(), target: new THREE.Vector3() };
    let loadTimer = null;
    let perspCamera = null;
    let orthoCamera = null;
    let ambientLight = null;
    let keyLight = null;
    let fillLight = null;
    let rimLight = null;

    // Shared procedural shaders for Matcap / Clay and Zebra Continuity Display Modes
    let _matcapDisplayMaterial = null;
    let _zebraDisplayMaterial = null;
    let _hlrDisplayMaterial = null;

    function getMatcapDisplayMaterial() {
      if (_matcapDisplayMaterial) return _matcapDisplayMaterial;
      if (typeof THREE.ShaderMaterial !== 'function') {
        _matcapDisplayMaterial = new THREE.MeshStandardMaterial({ color: 0xc29b7a, roughness: 0.45, metalness: 0.05 });
        return _matcapDisplayMaterial;
      }
      _matcapDisplayMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uClayBase: { value: new THREE.Color(0x9a7b62) },
          uClayHighlight: { value: new THREE.Color(0xf5e6d8) },
          uClayShadow: { value: new THREE.Color(0x2d2420) },
          uRimColor: { value: new THREE.Color(0xe2c7b0) }
        },
        vertexShader: [
          '#include <common>',
          '#include <clipping_planes_pars_vertex>',
          'varying vec3 vViewNormal;',
          'varying vec3 vViewPosition;',
          'void main() {',
          '  #include <beginnormal_vertex>',
          '  #include <defaultnormal_vertex>',
          '  vViewNormal = normalize(transformedNormal);',
          '  #include <begin_vertex>',
          '  #include <project_vertex>',
          '  vViewPosition = -mvPosition.xyz;',
          '  #include <clipping_planes_vertex>',
          '}'
        ].join('\n'),
        fragmentShader: [
          '#include <common>',
          '#include <clipping_planes_pars_fragment>',
          'uniform vec3 uClayBase;',
          'uniform vec3 uClayHighlight;',
          'uniform vec3 uClayShadow;',
          'uniform vec3 uRimColor;',
          'varying vec3 vViewNormal;',
          'varying vec3 vViewPosition;',
          'void main() {',
          '  #include <clipping_planes_fragment>',
          '  vec3 n = normalize(vViewNormal);',
          '  if (!gl_FrontFacing) n = -n;',
          '  vec3 v = normalize(vViewPosition);',
          '  vec3 keyDir = normalize(vec3(0.45, 0.72, 0.52));',
          '  vec3 fillDir = normalize(vec3(-0.6, -0.35, 0.72));',
          '  float keyDiff = max(dot(n, keyDir), 0.0);',
          '  float fillDiff = max(dot(n, fillDir), 0.0) * 0.35;',
          '  vec3 halfVec = normalize(keyDir + v);',
          '  float spec = pow(max(dot(n, halfVec), 0.0), 28.0) * 0.38;',
          '  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.45;',
          '  float hemi = n.y * 0.5 + 0.5;',
          '  vec3 col = mix(uClayShadow, uClayBase, smoothstep(0.0, 0.85, keyDiff + fillDiff + hemi * 0.25));',
          '  col = mix(col, uClayHighlight, clamp(spec + keyDiff * 0.28, 0.0, 1.0));',
          '  col += uRimColor * fresnel;',
          '  gl_FragColor = vec4(col, 1.0);',
          '}'
        ].join('\n'),
        side: THREE.DoubleSide,
        clipping: true,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1
      });
      _matcapDisplayMaterial.isMatcapDisplayShader = true;
      return _matcapDisplayMaterial;
    }

    function getZebraDisplayMaterial() {
      if (_zebraDisplayMaterial) return _zebraDisplayMaterial;
      if (typeof THREE.ShaderMaterial !== 'function') {
        _zebraDisplayMaterial = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.1, metalness: 0.9 });
        return _zebraDisplayMaterial;
      }
      _zebraDisplayMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uStripeFreq: { value: 22.0 },
          uLightColor: { value: new THREE.Color(0xf8fafc) },
          uDarkColor: { value: new THREE.Color(0x0f172a) },
          uAccentColor: { value: new THREE.Color(0x38bdf8) }
        },
        vertexShader: [
          '#include <common>',
          '#include <clipping_planes_pars_vertex>',
          'varying vec3 vViewNormal;',
          'varying vec3 vViewPosition;',
          'void main() {',
          '  #include <beginnormal_vertex>',
          '  #include <defaultnormal_vertex>',
          '  vViewNormal = normalize(transformedNormal);',
          '  #include <begin_vertex>',
          '  #include <project_vertex>',
          '  vViewPosition = -mvPosition.xyz;',
          '  #include <clipping_planes_vertex>',
          '}'
        ].join('\n'),
        fragmentShader: [
          '#include <common>',
          '#include <clipping_planes_pars_fragment>',
          'uniform float uStripeFreq;',
          'uniform vec3 uLightColor;',
          'uniform vec3 uDarkColor;',
          'uniform vec3 uAccentColor;',
          'varying vec3 vViewNormal;',
          'varying vec3 vViewPosition;',
          'void main() {',
          '  #include <clipping_planes_fragment>',
          '  vec3 n = normalize(vViewNormal);',
          '  if (!gl_FrontFacing) n = -n;',
          '  vec3 v = normalize(vViewPosition);',
          '  vec3 r = reflect(-v, n);',
          '  float wave = sin((r.y + r.x * 0.35) * uStripeFreq);',
          '  float stripe = smoothstep(-0.15, 0.15, wave);',
          '  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 2.5);',
          '  vec3 col = mix(uDarkColor, uLightColor, stripe);',
          '  col = mix(col, uAccentColor, fresnel * 0.28);',
          '  gl_FragColor = vec4(col, 1.0);',
          '}'
        ].join('\n'),
        side: THREE.DoubleSide,
        clipping: true,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1
      });
      _zebraDisplayMaterial.isZebraDisplayShader = true;
      return _zebraDisplayMaterial;
    }

    function getHlrDisplayMaterial(isLight) {
      const bgHex = isLight ? 0xf8fafc : 0x191c22;
      if (!_hlrDisplayMaterial) {
        _hlrDisplayMaterial = new THREE.MeshBasicMaterial({
          color: bgHex,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1
        });
        _hlrDisplayMaterial.isHlrDisplayMaterial = true;
      } else if (_hlrDisplayMaterial.color && typeof _hlrDisplayMaterial.color.setHex === 'function') {
        _hlrDisplayMaterial.color.setHex(bgHex);
      }
      return _hlrDisplayMaterial;
    }

    function setDisplayMode(mode) {
      const validModes = ['shaded_edges', 'shaded', 'wireframe', 'hlr', 'matcap', 'zebra'];
      const targetMode = validModes.includes(String(mode || '').toLowerCase())
        ? String(mode).toLowerCase()
        : 'shaded_edges';

      currentDisplayMode = targetMode;
      isWireframeActive = (targetMode === 'wireframe');
      isEdgesActive = (targetMode === 'shaded_edges' || targetMode === 'hlr');

      const isLight = typeof document !== 'undefined' &&
        (document.documentElement.getAttribute('data-theme') === 'light' ||
         (document.body && document.body.classList && document.body.classList.contains('theme-light')));

      const activeClips = (typeof getActiveSectionPlanes === 'function')
        ? getActiveSectionPlanes()
        : ((typeof isSectionActive !== 'undefined' && isSectionActive && typeof sectionPlane !== 'undefined' && sectionPlane)
            ? [sectionPlane]
            : []);

      if (Array.isArray(modelBodies)) {
        modelBodies.forEach((b) => {
          if (!b || !b.mesh) return;
          const baseMat = b.material;
          const edgeLines = b.edgeMesh || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
          const edgesMat = b.edgesMat || (edgeLines && edgeLines.material) || null;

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
              if (edgesMat.color && typeof edgesMat.color.setHex === 'function') {
                edgesMat.color.setHex(isLight ? 0x0f172a : 0xe2e8f0);
              }
              edgesMat.opacity = b.isGhosted ? 0.45 : 1.0;
            } else {
              if (edgesMat.color && typeof edgesMat.color.setHex === 'function') {
                edgesMat.color.setHex(0x0f172a);
              }
              edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
            }
            edgesMat.clippingPlanes = activeClips;
            edgesMat.needsUpdate = true;
          }
        });
      }

      if (typeof gridHelper !== 'undefined' && gridHelper) {
        gridHelper.visible = !isRealViewActive && targetMode !== 'hlr';
      }
      if (typeof contactShadowMesh !== 'undefined' && contactShadowMesh && !isRealViewActive) {
        contactShadowMesh.visible = targetMode !== 'hlr' && ((typeof snapExportIncludeShadow !== 'undefined') ? Boolean(snapExportIncludeShadow) : true);
      }

      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const btnEdges = document.getElementById('btn-edges');
        if (btnEdges) btnEdges.classList.toggle('active', isEdgesActive);
        const btnWire = document.getElementById('btn-wireframe');
        if (btnWire) btnWire.classList.toggle('active', isWireframeActive);
      }

      if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.set === 'function') {
        window.CadStore.set('displayMode', targetMode);
      }
      if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      requestRender(3);
      return currentDisplayMode;
    }

    function getDisplayMode() {
      return currentDisplayMode;
    }

    if (typeof window !== 'undefined') {
      window.setDisplayMode = setDisplayMode;
      window.getDisplayMode = getDisplayMode;
    }

    function buildProceduralHdrEquirectData(width, height, isRealViewOrPreset) {
      const floatData = new Float32Array(width * height * 4);
      const byteData = new Uint8Array(width * height * 4);

      const preset = (typeof isRealViewOrPreset === 'string' && REALVIEW_SCENE_PRESETS[isRealViewOrPreset])
        ? REALVIEW_SCENE_PRESETS[isRealViewOrPreset]
        : (isRealViewOrPreset === true ? REALVIEW_SCENE_PRESETS.industrial_dark : null);

      const softboxes = preset
        ? preset.softboxes
        : [
            { u0: 0.25, v0: 0.80, su: 0.18, sv: 0.13, r: 2.2, g: 2.18, b: 2.12 },
            { u0: 0.72, v0: 0.76, su: 0.16, sv: 0.12, r: 1.75, g: 1.85, b: 2.05 },
            { u0: 0.12, v0: 0.58, su: 0.08, sv: 0.14, r: 1.45, g: 1.40, b: 1.32 }
          ];

      const floorTint = preset ? preset.floorTint : [0.04, 0.05, 0.07];
      const domeTint = preset ? preset.domeTint : [0.09, 0.105, 0.14];
      const horizonCool = preset ? preset.horizonTint.cool : [0.32, 0.48, 0.65];
      const horizonWarm = preset ? preset.horizonTint.warm : [0.58, 0.46, 0.36];

      for (let y = 0; y < height; y++) {
        const v = y / (height - 1); // 0 = nadir (floor), 1 = zenith (ceiling)
        for (let x = 0; x < width; x++) {
          const u = x / (width - 1);
          const phi = u * Math.PI * 2;

          let r = domeTint[0];
          let g = domeTint[1];
          let b = domeTint[2];

          if (v < 0.44) {
            const t = Math.pow(v / 0.44, 2.0);
            r = floorTint[0] + t * domeTint[0];
            g = floorTint[1] + t * domeTint[1];
            b = floorTint[2] + t * domeTint[2];
          } else if (v <= 0.58) {
            const band = Math.max(0, 1.0 - Math.abs((v - 0.50) / 0.08));
            const smoothBand = 0.5 - 0.5 * Math.cos(band * Math.PI);
            const warmFactor = 0.5 + 0.5 * Math.cos(phi - 0.6);
            const hr = horizonCool[0] + (horizonWarm[0] - horizonCool[0]) * warmFactor;
            const hg = horizonCool[1] + (horizonWarm[1] - horizonCool[1]) * warmFactor;
            const hb = horizonCool[2] + (horizonWarm[2] - horizonCool[2]) * warmFactor;
            r = domeTint[0] + hr * smoothBand * 0.75;
            g = domeTint[1] + hg * smoothBand * 0.75;
            b = domeTint[2] + hb * smoothBand * 0.75;
          } else {
            const domeT = (v - 0.58) / 0.42;
            r = domeTint[0] + domeT * 0.08;
            g = domeTint[1] + domeT * 0.09;
            b = domeTint[2] + domeT * 0.12;
          }

          // Smooth cosine falloff HDR studio softboxes
          for (let s = 0; s < softboxes.length; s++) {
            const sb = softboxes[s];
            let du = Math.abs(u - sb.u0);
            if (du > 0.5) du = 1.0 - du;
            const dv = Math.abs(v - sb.v0);
            const normDist = Math.hypot(du / sb.su, dv / sb.sv);
            if (normDist < 1.0) {
              const falloff = 0.5 + 0.5 * Math.cos(normDist * Math.PI);
              const w = falloff * falloff;
              r += sb.r * w;
              g += sb.g * w;
              b += sb.b * w;
            }
          }

          const idx = (y * width + x) * 4;
          floatData[idx] = r;
          floatData[idx + 1] = g;
          floatData[idx + 2] = b;
          floatData[idx + 3] = 1.0;

          // Reinhard-mapped LDR fallback bytes for contexts without float linear filtering
          const mapByte = (c) => Math.max(0, Math.min(255, Math.round(Math.pow(c / (1.0 + c * 0.35), 1.0 / 2.2) * 255)));
          byteData[idx] = mapByte(r);
          byteData[idx + 1] = mapByte(g);
          byteData[idx + 2] = mapByte(b);
          byteData[idx + 3] = 255;
        }
      }

      return { floatData, byteData };
    }

    function generatePmremFromProceduralDome(renderer, isRealViewOrPreset) {
      if (!renderer || typeof renderer.compile !== 'function' || typeof THREE.PMREMGenerator !== 'function') return null;
      const width = 256;
      const height = 128;
      const { floatData, byteData } = buildProceduralHdrEquirectData(width, height, isRealViewOrPreset);

      const pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();

      // 1. Try FloatType HDR DataTexture first for true >1.0 dynamic range specular reflections
      const canUseFloat = Boolean(
        THREE.FloatType &&
        renderer.capabilities &&
        (renderer.capabilities.isWebGL2 || (renderer.extensions && renderer.extensions.get && renderer.extensions.get('OES_texture_float')))
      );

      if (canUseFloat) {
        try {
          const hdrTex = new THREE.DataTexture(floatData, width, height, THREE.RGBAFormat, THREE.FloatType);
          hdrTex.mapping = THREE.EquirectangularReflectionMapping;
          hdrTex.magFilter = THREE.LinearFilter;
          hdrTex.minFilter = THREE.LinearFilter;
          hdrTex.encoding = THREE.LinearEncoding;
          hdrTex.needsUpdate = true;
          const target = pmrem.fromEquirectangular(hdrTex);
          hdrTex.dispose();
          pmrem.dispose();
          if (target && target.texture) {
            target.texture.userData = { isHdrFloatDome: true, presetId: typeof isRealViewOrPreset === 'string' ? isRealViewOrPreset : (isRealViewOrPreset ? 'industrial_dark' : 'studio') };
            return target.texture;
          }
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('HDR FloatType PMREM fallback to UnsignedByteType:', err && err.message ? err.message : err);
          }
        }
      }

      // 2. Fallback to high-contrast smooth cosine-falloff UnsignedByteType DataTexture
      const ldrTex = new THREE.DataTexture(byteData, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
      ldrTex.mapping = THREE.EquirectangularReflectionMapping;
      ldrTex.magFilter = THREE.LinearFilter;
      ldrTex.minFilter = THREE.LinearFilter;
      ldrTex.encoding = THREE.sRGBEncoding;
      ldrTex.needsUpdate = true;
      const target = pmrem.fromEquirectangular(ldrTex);
      ldrTex.dispose();
      pmrem.dispose();
      return target ? target.texture : null;
    }

    function getRealViewPresetEnvTexture(renderer, presetId) {
      const id = (typeof presetId === 'string' && REALVIEW_SCENE_PRESETS[presetId]) ? presetId : 'industrial_dark';
      if (realViewEnvCache[id]) return realViewEnvCache[id];
      const tex = generatePmremFromProceduralDome(renderer, id);
      if (tex) {
        realViewEnvCache[id] = tex;
      }
      return tex;
    }

    function initStudioEnvironment(renderer) {
      try {
        if (typeof THREE.PMREMGenerator !== 'function') return;
        const tex = generatePmremFromProceduralDome(renderer, false);
        if (tex) {
          if (studioEnvTexture && typeof studioEnvTexture.dispose === 'function') {
            studioEnvTexture.dispose();
          }
          studioEnvTexture = tex;
          if (scene) scene.environment = studioEnvTexture;
        }
      } catch (e) {
        console.warn('Studio PMREM environment fallback:', e);
      }
    }

    function initRealViewEnvironment(renderer, presetId) {
      try {
        if (!renderer || typeof THREE.PMREMGenerator !== 'function') return;
        const id = (typeof presetId === 'string' && REALVIEW_SCENE_PRESETS[presetId]) ? presetId : activeRealViewScene;
        const tex = getRealViewPresetEnvTexture(renderer, id);
        if (tex) {
          realViewEnvTexture = tex;
        }
      } catch (e) {
        console.warn('RealView PMREM environment fallback:', e);
      }
    }

function initViewport() {
      patchMeshBvhRaycast();
      applyAgXToneMappingShader();

      const container = document.getElementById('canvas-container');
      scene = new THREE.Scene();
      scene.background = new THREE.Color(0x191c22); // Deep Matte Slate CAD Background
      scene.add(modelGroup);
      scene.add(measureGroup);
      scene.add(explodeTrailsGroup);
      scene.add(sectionStencilGroup);
      window.modelGroup = modelGroup;
      window.scene = scene;
      window.startTessellation = startTessellation;

      camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 50000);
      camera.position.set(100, 100, 100);
      perspCamera = camera;

      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.localClippingEnabled = true; // Enable Hardware GPU Cross-Section Cutting
      if (!renderer.shadowMap) renderer.shadowMap = {};
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      container.appendChild(renderer.domElement);
      initStudioEnvironment(renderer);
      initRealViewEnvironment(renderer);

      // Snap Indicator for Smart Measurement
      const snapGeom = new THREE.SphereGeometry(1, 16, 16);
      const snapMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.85, depthTest: false });
      snapIndicator = new THREE.Mesh(snapGeom, snapMat);
      snapIndicator.visible = false;
      snapIndicator.renderOrder = 999;
      measureGroup.add(snapIndicator);

      // Hover Edge Highlight Object
      const hoverGeom = new THREE.BufferGeometry();
      const hoverMat = new THREE.LineBasicMaterial({
        color: 0xf59e0b,
        depthTest: false,
        transparent: true,
        opacity: 0.95
      });
      hoverEdgeMesh = new THREE.Line(hoverGeom, hoverMat);
      hoverEdgeMesh.visible = false;
      hoverEdgeMesh.renderOrder = 999;
      measureGroup.add(hoverEdgeMesh);

      controls = new THREE.OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.screenSpacePanning = true;
      if (typeof controls.addEventListener === 'function') {
        controls.addEventListener('change', () => requestRender(3));
      }

      // Assign global graphics handles to window
      window.camera = camera;
      window.controls = controls;
      window.renderer = renderer;
      window.scene = scene;

      // CAD Industry-Standard Navigation Controls
      controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.PAN
      };

      // Prevent browser context menu on right-click pan
      window.addEventListener('contextmenu', (e) => e.preventDefault());

      // Balanced Studio Lighting Rig: HemisphereLight (0.35) + Calibrated Key, Fill, and Rim Directional Lights
      ambientLight = (typeof THREE.HemisphereLight === 'function')
        ? new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.35)
        : new THREE.AmbientLight(0xffffff, 0.35);
      scene.add(ambientLight);

      keyLight = new THREE.DirectionalLight(0xfffbeb, 1.05);
      keyLight.position.set(1.2, 2.0, 1.5).normalize();
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.width = 2048;
      keyLight.shadow.mapSize.height = 2048;
      keyLight.shadow.bias = -0.00015;
      keyLight.shadow.normalBias = 0.02;
      scene.add(keyLight);
      scene.add(keyLight.target);

      fillLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
      fillLight.position.set(-1.5, -0.6, -1.2).normalize();
      scene.add(fillLight);

      rimLight = new THREE.DirectionalLight(0xe2e8f0, 0.38);
      rimLight.position.set(-1.0, 1.5, -2.0).normalize();
      scene.add(rimLight);

      // Global export for lighting inspection & subsystems
      window.ambientLight = ambientLight;
      window.hemiLight = ambientLight;
      window.keyLight = keyLight;
      window.fillLight = fillLight;
      window.rimLight = rimLight;

      window.addEventListener('resize', onResize);
      // Precision Trackpad Gestures (Pinch-to-zoom & Smooth Pan) — scoped strictly to 3D canvas so UI drawers scroll freely
      const handlePrecisionWheel = (e) => {
        if (e.ctrlKey && controls) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          const zoomFactor = Math.exp(-e.deltaY * 0.002);
          if (camera && camera.isOrthographicCamera) {
            camera.zoom = Math.max(0.01, Math.min(100.0, camera.zoom * zoomFactor));
            camera.updateProjectionMatrix();
          } else if (camera) {
            const dir = camera.position.clone().sub(controls.target);
            const currentDist = dir.length();
            if (currentDist > 1e-4) {
              const minD = (controls.minDistance > 0) ? controls.minDistance : 0.1;
              const maxD = (controls.maxDistance < Infinity) ? controls.maxDistance : 100000;
              const newDist = Math.max(minD, Math.min(maxD, currentDist / zoomFactor));
              camera.position.copy(controls.target).add(dir.normalize().multiplyScalar(newDist));
            }
          }
          controls.update();
          requestRender(3);
        }
      };

      if (renderer && renderer.domElement) {
        renderer.domElement.addEventListener('wheel', handlePrecisionWheel, { capture: true, passive: false });
      }

      if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.on === 'function') {
        ['change', 'renderRequested', 'modelLoaded', 'selectionChanged', 'unitChanged', 'themeChanged', 'displayModeChanged', 'analysisModeChanged', 'realViewSceneChanged', 'ssaoChanged'].forEach(evt => {
          window.CadStore.on(evt, () => requestRender(3));
        });
        ['visibilityChanged', 'ghostChanged', 'explodeChanged', 'sectionChanged'].forEach(evt => {
          window.CadStore.on(evt, () => {
            if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
            requestRender(3);
          });
        });
      }

      // Automatically sync Active Viewport Framing when Right Inspector Drawer opens/closes
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
        if (_drawerMutationObserver) {
          _drawerMutationObserver.disconnect();
        }
        _drawerMutationObserver = new MutationObserver(() => {
          setActiveViewportInset(detectActiveDrawerInsetPx());
        });
        _drawerMutationObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }

      if (typeof setupToolbar === 'function') setupToolbar();
      // Lazy worker initialization: OpenCASCADE WASM worker is NOT started eagerly.
      // It is initialized on-demand only if a STEP, IGES, or BREP file is loaded.
      const initialStatusEl = document.getElementById('status-text');
      if (initialStatusEl) initialStatusEl.innerText = 'Ready for CAD files';
      const initialSpinnerEl = document.getElementById('spinner');
      if (initialSpinnerEl) initialSpinnerEl.style.display = 'none';
      animate();
      if (typeof window.initViewCube === "function") window.initViewCube();
      if (typeof window.initWorkbenchUI === "function") window.initWorkbenchUI();

      // Wire listener setup functions
      if (typeof window.setupSectionListeners === 'function') window.setupSectionListeners();
      if (typeof window.setupSnapshotListeners === 'function') window.setupSnapshotListeners();
      if (typeof window.setupAppearanceListeners === 'function') window.setupAppearanceListeners();
      if (typeof window.setupExplodedViewListeners === 'function') window.setupExplodedViewListeners();
      if (typeof window.setupMaterialsListeners === 'function') window.setupMaterialsListeners();
      if (window.ModelCache && typeof window.ModelCache.setupCachePurgeButton === 'function') {
        window.ModelCache.setupCachePurgeButton();
      } else if (typeof window.setupCachePurgeButton === 'function') {
        window.setupCachePurgeButton();
      }

      if (typeof notifyHost === 'function') notifyHost({ type: 'VIEWPORT_READY' });

      // Silent non-blocking update check (rate-limited to 12h)
      setTimeout(() => {
        if (window.AutoUpdater) window.AutoUpdater.checkForUpdates(false);
      }, 2000);
    }

    let activeCameraTween = null;

    // Smooth CAD View Interpolation (Spherical Geodesic Quaternion Slerp - Constant Orbit Radius, Zero OrbitControls Roll)
    function tweenCamera(targetPos, targetLookAt, targetUp = new THREE.Vector3(0, 1, 0), duration = 350, targetZoom = null) {
      if (!camera || !controls) return;

      if (activeCameraTween) {
        cancelAnimationFrame(activeCameraTween.reqId);
        if (controls) controls.enableDamping = activeCameraTween.prevDamping;
        activeCameraTween = null;
      }

      // Decouple residual damping momentum during trajectory animation
      const prevDamping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();

      const startTarget = controls.target.clone();
      const startPos = camera.position.clone();
      const startDist = Math.max(startPos.distanceTo(startTarget), 0.001);
      const hasTargetZoom = !!(camera.isOrthographicCamera && typeof targetZoom === 'number' && isFinite(targetZoom) && targetZoom > 0);
      const startZoom = hasTargetZoom ? (camera.zoom || 1) : 1;

      const endTarget = (targetLookAt ? targetLookAt.clone() : startTarget.clone());
      const adjustedTargetPos = targetPos.clone();
      const endDist = Math.max(adjustedTargetPos.distanceTo(endTarget), 0.001);

      // Prevent OrbitControls polar singularity & roll on TOP / BOTTOM views by using a micro Z-offset with world Y-up (0, 1, 0)
      const horizDist = Math.hypot(adjustedTargetPos.x - endTarget.x, adjustedTargetPos.z - endTarget.z);
      const worldUp = new THREE.Vector3(0, 1, 0);
      if (horizDist < Math.max(endDist * 1e-4, 1e-5)) {
        const signY = (adjustedTargetPos.y >= endTarget.y) ? 1 : -1;
        adjustedTargetPos.z = endTarget.z + signY * Math.max(endDist * 1e-4, 1e-4);
      }

      const m = new THREE.Matrix4().lookAt(adjustedTargetPos, endTarget, worldUp);
      const targetQuat = new THREE.Quaternion().setFromRotationMatrix(m);

      let startQuat = camera.quaternion.clone();
      if (isNaN(startQuat.x) || startQuat.lengthSq() < 1e-4) {
        const mStart = new THREE.Matrix4().lookAt(startPos, startTarget, worldUp);
        startQuat.setFromRotationMatrix(mStart);
      }

      const destQuat = targetQuat.clone();
      if (startQuat.dot(destQuat) < 0) {
        destQuat.set(-destQuat.x, -destQuat.y, -destQuat.z, -destQuat.w);
      }

      const startTime = performance.now();

      function step(now) {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / duration, 1.0);
        // Smooth cubic ease out
        const ease = 1 - Math.pow(1 - progress, 3);

        const curQuat = startQuat.clone().slerp(destQuat, ease);
        const curDist = THREE.MathUtils.lerp(startDist, endDist, ease);
        const curTarget = startTarget.clone().lerp(endTarget, ease);

        // Spherical geodesic camera position: P(t) = C(t) + q(t) * (0, 0, R(t))
        const camDir = new THREE.Vector3(0, 0, 1).applyQuaternion(curQuat);
        const newPos = curTarget.clone().addScaledVector(camDir, curDist);

        // Always maintain world Y-up (0, 1, 0) so OrbitControls spherical frame never rolls on the next drag
        camera.up.set(0, 1, 0);
        camera.position.copy(newPos);
        camera.quaternion.copy(curQuat);
        controls.target.copy(curTarget);
        controls.update();
        camera.quaternion.copy(curQuat);
        camera.position.copy(newPos);
        if (hasTargetZoom) {
          camera.zoom = THREE.MathUtils.lerp(startZoom, targetZoom, ease);
          camera.updateProjectionMatrix();
        }

        requestRender(2);
        if (typeof window.updateViewCube === 'function') {
          window.updateViewCube();
        }

        if (progress < 1.0) {
          activeCameraTween = { reqId: requestAnimationFrame(step), prevDamping };
        } else {
          camera.up.set(0, 1, 0);
          controls.enableDamping = prevDamping;
          controls.update();
          activeCameraTween = null;
          requestRender(2);
        }
      }

      activeCameraTween = { reqId: requestAnimationFrame(step), prevDamping };
    }

    function switchCamera(targetType, silent = false) {
      if (!camera || !controls) return;
      const isCurrentlyPersp = !!camera.isPerspectiveCamera;
      let shouldBeOrtho = false;
      if (targetType) {
        const t = String(targetType).toLowerCase();
        shouldBeOrtho = (t === 'ortho' || t === 'orthographic');
      } else {
        shouldBeOrtho = isCurrentlyPersp;
      }

      const aspect = (window.innerWidth && window.innerHeight) ? (window.innerWidth / window.innerHeight) : 1.0;

      if (shouldBeOrtho && isCurrentlyPersp) {
        // Perspective -> Orthographic
        let d = (controls.target) ? camera.position.distanceTo(controls.target) : 100;
        if (d <= 0.001) {
          if (modelGroup && modelGroup.children.length > 0) {
            const box = new THREE.Box3().setFromObject(modelGroup);
            if (!box.isEmpty()) {
              const sphere = new THREE.Sphere();
              box.getBoundingSphere(sphere);
              d = Math.max(sphere.radius, 1.0);
            } else {
              d = Math.max(currentModelDistance, 100);
            }
          } else {
            d = Math.max(currentModelDistance, 100);
          }
        }

        const fov = (camera.fov) ? camera.fov : 45;
        const H_world = 2 * d * Math.tan((fov * Math.PI / 180) / 2);
        const halfH = H_world / 2;
        const halfW = halfH * aspect;
        const clipDist = Math.max(d * 10, 50000);

        if (!orthoCamera) {
          orthoCamera = new THREE.OrthographicCamera(
            -halfW, halfW,
            halfH, -halfH,
            -clipDist, clipDist
          );
        } else {
          orthoCamera.left = -halfW;
          orthoCamera.right = halfW;
          orthoCamera.top = halfH;
          orthoCamera.bottom = -halfH;
          orthoCamera.near = -clipDist;
          orthoCamera.far = clipDist;
        }

        orthoCamera.position.copy(camera.position);
        orthoCamera.rotation.copy(camera.rotation);
        orthoCamera.quaternion.copy(camera.quaternion);
        orthoCamera.up.copy(camera.up);
        orthoCamera.zoom = 1.0;
        orthoCamera.fov = 45; // Polyfill for legacy callers (measureEngine, assemblyTree, explodedView)
        orthoCamera.aspect = aspect;
        orthoCamera.userData = { baseHalfH: halfH, baseDistance: d };
        orthoCamera.updateProjectionMatrix();

        camera = orthoCamera;
        window.camera = orthoCamera;
        controls.object = orthoCamera;
        controls.update();

        const btn = document.getElementById('vc-btn-persp');
        if (btn) {
          btn.innerText = 'Ortho';
          btn.classList.add('active');
          btn.title = 'Switch to Perspective Camera [O]';
        }
        if (!silent && typeof window.showToast === 'function') {
          window.showToast('Switched to Orthographic Camera');
        }
      } else if (!shouldBeOrtho && !isCurrentlyPersp) {
        // Orthographic -> Perspective
        if (!perspCamera) {
          perspCamera = new THREE.PerspectiveCamera(45, aspect, 0.1, 50000);
        }

        const fov = (perspCamera.fov) ? perspCamera.fov : 45;
        const fovRad = fov * Math.PI / 180;
        const d = (orthoCamera && orthoCamera.userData && orthoCamera.userData.baseDistance)
          ? orthoCamera.userData.baseDistance
          : (((orthoCamera ? (orthoCamera.top - orthoCamera.bottom) : 100) / 2) / Math.tan(fovRad / 2));
        const zoom = (camera.zoom && camera.zoom > 0) ? camera.zoom : 1.0;
        const dPrime = d / zoom;

        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        if (dir.lengthSq() < 1e-4) {
          dir.set(0, 0, -1);
        }
        dir.normalize();

        if (controls && controls.target) {
          perspCamera.position.copy(controls.target).addScaledVector(dir.clone().negate(), dPrime);
        } else {
          perspCamera.position.copy(camera.position);
        }
        perspCamera.rotation.copy(camera.rotation);
        perspCamera.quaternion.copy(camera.quaternion);
        perspCamera.up.copy(camera.up);
        perspCamera.aspect = aspect;
        perspCamera.updateProjectionMatrix();

        camera = perspCamera;
        window.camera = perspCamera;
        if (controls.maxDistance !== undefined && dPrime > controls.maxDistance) controls.maxDistance = dPrime * 2;
        if (controls.minDistance !== undefined && dPrime < controls.minDistance) controls.minDistance = Math.max(dPrime * 0.5, 0.0001);
        controls.object = perspCamera;
        controls.update();

        const btn = document.getElementById('vc-btn-persp');
        if (btn) {
          btn.innerText = 'Persp';
          btn.classList.remove('active');
          btn.title = 'Switch to Orthographic Camera [O]';
        }
        if (!silent && typeof window.showToast === 'function') {
          window.showToast('Switched to Perspective Camera');
        }
      }
      applyViewportInsetToCameras(_currentViewportInsetPx);
      requestRender(3);
    }

    function toggleOrthoPersp() {
      switchCamera();
    }

    function onResize() {
      const aspect = (window.innerWidth && window.innerHeight) ? (window.innerWidth / window.innerHeight) : 1.0;
      const detectedInset = detectActiveDrawerInsetPx();
      if (detectedInset > 0 || (typeof document !== 'undefined' && document.body && document.body.classList && !document.body.classList.contains('drawer-open') && _targetViewportInsetPx > 0 && detectedInset === 0)) {
        // Keep explicitly set inset if drawer DOM isn't mounted, otherwise sync to actual open drawer width
        if (detectedInset > 0) {
          _targetViewportInsetPx = detectedInset;
          _currentViewportInsetPx = detectedInset;
          _viewportInsetAnimActive = false;
        }
      }
      if (camera && camera.isOrthographicCamera) {
        camera.aspect = aspect;
        const halfH = (camera.userData && camera.userData.baseHalfH)
          ? camera.userData.baseHalfH
          : ((camera.top - camera.bottom) / 2);
        camera.left = -halfH * aspect;
        camera.right = halfH * aspect;
        camera.top = halfH;
        camera.bottom = -halfH;
        camera.updateProjectionMatrix();
      } else if (camera) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
      applyViewportInsetToCameras(_currentViewportInsetPx);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
      renderer.setSize(window.innerWidth, window.innerHeight);
      if (_ssaoRenderTarget && renderer) {
        const dpr = (typeof renderer.getPixelRatio === 'function') ? renderer.getPixelRatio() : 1;
        const rw = Math.max(1, Math.round(window.innerWidth * dpr));
        const rh = Math.max(1, Math.round(window.innerHeight * dpr));
        _ssaoRenderTarget.setSize(rw, rh);
        if (_ssaoMaterial && _ssaoMaterial.uniforms && _ssaoMaterial.uniforms.uResolution) {
          _ssaoMaterial.uniforms.uResolution.value.set(rw, rh);
        }
      }
      requestRender(3);
    }

    function updateScreenSpaceAnnotations() {
      if (!measureGroup || !camera) return;
      const h = window.innerHeight || 800;
      const isOrtho = !!camera.isOrthographicCamera;
      let orthoWorldPerPx = 0;
      let tanHalf = 0;

      if (isOrtho) {
        orthoWorldPerPx = (camera.top - camera.bottom) / (h * (camera.zoom || 1.0));
      } else {
        const vFovRad = THREE.MathUtils.degToRad(camera.fov || 45);
        tanHalf = Math.tan(vFovRad / 2);
      }

      measureGroup.traverse(obj => {
        if (obj.userData && obj.userData.isScreenScaled) {
          const dist = camera.position.distanceTo(obj.position);
          const worldPerPx = isOrtho ? orthoWorldPerPx : ((2 * tanHalf * dist) / h);
          const r = Math.max(worldPerPx * (obj.userData.screenPixelRadius || 7.5), 0.0001);
          obj.scale.set(r, r, r);
        } else if (obj.userData && obj.userData.isScreenScaledSprite) {
          const dist = camera.position.distanceTo(obj.position);
          const worldPerPx = isOrtho ? orthoWorldPerPx : ((2 * tanHalf * dist) / h);
          const sh = Math.max(worldPerPx * (obj.userData.pixelHeight || 34), 0.0001);
          const sw = sh * (obj.userData.aspect || 4.0);
          obj.scale.set(sw, sh, 1);
        }
      });

      if (snapIndicator && snapIndicator.visible) {
        const dist = camera.position.distanceTo(snapIndicator.position);
        const worldPerPx = isOrtho ? orthoWorldPerPx : ((2 * tanHalf * dist) / h);
        const r = Math.max(worldPerPx * 7.0, 0.0001);
        snapIndicator.scale.set(r, r, r);
      }
    }

    function hasCameraChanged() {
      if (!camera || !_lastCameraPos || !_lastCameraQuat) return true;
      const posDiff = camera.position.distanceToSquared(_lastCameraPos);
      const quatDot = Math.abs(camera.quaternion.dot(_lastCameraQuat));
      const curZoom = camera.zoom || 1;
      const zoomDiff = Math.abs(curZoom - _lastCameraZoom);
      if (posDiff > 1e-8 || (1.0 - quatDot) > 1e-7 || zoomDiff > 1e-6) {
        _lastCameraPos.copy(camera.position);
        _lastCameraQuat.copy(camera.quaternion);
        _lastCameraZoom = curZoom;
        return true;
      }
      return false;
    }

    function animate() {
      animFrameId = requestAnimationFrame(animate);
      if (isAutoRotateActive && controls) {
        controls.autoRotate = true;
        controls.autoRotateSpeed = 2.0;
      } else if (controls) {
        controls.autoRotate = false;
      }
      if (_viewportInsetAnimActive) {
        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
        const t = Math.min(1.0, Math.max(0.0, (now - _viewportInsetAnimStartTime) / VIEWPORT_INSET_DURATION_MS));
        const ease = 1 - Math.pow(1 - t, 3);
        _currentViewportInsetPx = _viewportInsetAnimStartPx + (_targetViewportInsetPx - _viewportInsetAnimStartPx) * ease;
        applyViewportInsetToCameras(_currentViewportInsetPx);
        if (t >= 1.0) {
          _currentViewportInsetPx = _targetViewportInsetPx;
          _viewportInsetAnimActive = false;
        }
        requestRender(2);
      }

      const controlsChanged = controls ? Boolean(controls.update()) : false;
      const camMoved = hasCameraChanged();
      const hasActiveAnimations = Boolean(
        isAutoRotateActive ||
        activeCameraTween !== null ||
        _viewportInsetAnimActive ||
        (typeof explodeAnimId !== 'undefined' && explodeAnimId !== null) ||
        (typeof isDraggingSectionGizmo !== 'undefined' && isDraggingSectionGizmo)
      );

      if (!controlsChanged && !camMoved && !hasActiveAnimations && renderDirtyFrames <= 0) {
        return;
      }

      if (renderDirtyFrames > 0) {
        renderDirtyFrames--;
      }

      updateScreenSpaceAnnotations();
      renderViewportFrame();
      drawTriad();
      if (typeof window.updateViewCube === "function") window.updateViewCube();
    }

    // Pre-allocated Triad vectors, matrix, and cached DOM context (zero per-frame heap allocations)
    let _triadCanvas = null;
    let _triadCtx = null;
    const _triadRotMatrix = typeof THREE !== 'undefined' ? new THREE.Matrix4() : null;
    const _triadAxes = typeof THREE !== 'undefined' ? [
      { dir: new THREE.Vector3(1, 0, 0), proj: new THREE.Vector3(), label: 'X', color: '#e05656' },
      { dir: new THREE.Vector3(0, 1, 0), proj: new THREE.Vector3(), label: 'Y', color: '#3eb86f' },
      { dir: new THREE.Vector3(0, 0, 1), proj: new THREE.Vector3(), label: 'Z', color: '#4a9eed' }
    ] : [];
    const _triadOrder = [0, 1, 2];

    // 3D Triad Orientation Indicator in Corner
    function drawTriad() {
      if (!camera || !_triadRotMatrix) return;
      if (!_triadCanvas && typeof document !== 'undefined') {
        _triadCanvas = document.getElementById('triad-canvas');
        if (_triadCanvas && typeof _triadCanvas.getContext === 'function') {
          _triadCtx = _triadCanvas.getContext('2d');
        }
      }
      if (!_triadCanvas || !_triadCtx) return;
      const ctx = _triadCtx;
      ctx.clearRect(0, 0, 70, 70);
      const cx = 35, cy = 35, r = 22;

      _triadRotMatrix.extractRotation(camera.matrixWorldInverse);

      for (let i = 0; i < 3; i++) {
        _triadAxes[i].proj.copy(_triadAxes[i].dir).applyMatrix4(_triadRotMatrix);
        _triadOrder[i] = i;
      }
      _triadOrder.sort((ia, ib) => _triadAxes[ia].proj.z - _triadAxes[ib].proj.z);

      for (let i = 0; i < 3; i++) {
        const a = _triadAxes[_triadOrder[i]];
        const px = cx + a.proj.x * r;
        const py = cy - a.proj.y * r;

        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(px, py);
        ctx.strokeStyle = a.color;
        ctx.lineWidth = 2.0;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, 5.0, 0, Math.PI * 2);
        ctx.fillStyle = a.color;
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 7px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(a.label, px, py);
      }
    }

    // 2. Web Worker Management (with loadId correlation & busy worker termination on rapid file switch)
    function terminateBusyWorkers() {
      if (currentWorker && stepWorkerBusy) {
        currentWorker.terminate();
        currentWorker = null;
        workerReady = false;
        stepWorkerBusy = false;
      }
      if (stlWorker && stlWorkerBusy) {
        stlWorker.terminate();
        stlWorker = null;
        stlWorkerBusy = false;
      }
      if (solidworksWorker && solidworksWorkerBusy) {
        solidworksWorker.terminate();
        solidworksWorker = null;
        solidworksWorkerBusy = false;
      }
      if (meshWorker && meshWorkerBusy) {
        meshWorker.terminate();
        meshWorker = null;
        meshWorkerBusy = false;
      }
    }

    function saveModelToCache(cacheKey, modelData, bufferSize) {
      if (!cacheKey || !modelData || !Array.isArray(modelData.meshes) || modelData.meshes.length === 0) return;
      if (typeof window !== 'undefined' && window.ModelCache && typeof window.ModelCache.saveCachedModel === 'function') {
        window.ModelCache.saveCachedModel(cacheKey, modelData, {
          format: modelData.format || activeCadFormat,
          fileName: modelData.fileName || pendingFileName,
          bufferSize: bufferSize || 0
        });
      }
    }

    function initWorker() {
      if (currentWorker) {
        currentWorker.terminate();
      }

      currentWorker = new Worker('stepWorker.js');
      workerReady = false;
      stepWorkerBusy = false;

      currentWorker.onmessage = function (e) {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'READY') {
          workerReady = true;
          stepWorkerBusy = false;
          window._workerReadyInfo = msg;

          if (pendingFileBuffer) {
            const buf = pendingFileBuffer;
            const fn = pendingFileName;
            pendingFileBuffer = null;
            startTessellation(buf, fn);
          } else if (activeCadFormat !== 'STL' && !isSolidWorksFormat(activeCadFormat) && !isDirectMeshFormat(activeCadFormat)) {
            const stEl = document.getElementById('status-text');
            if (stEl && (stEl.innerText === 'Initializing OpenCASCADE engine...' || !stEl.innerText)) {
              stEl.innerText = 'Ready for CAD files';
            }
            const spEl = document.getElementById('spinner');
            if (spEl) spEl.style.display = 'none';
          }
        } else if (msg.type === 'PARSE_SUCCESS') {
          stepWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (workerDispatchedLoadId !== activeLoadId || activeCadFormat === 'STL' || isSolidWorksFormat(activeCadFormat) || isDirectMeshFormat(activeCadFormat)) return;
          window._lastTessellationElapsed = msg.elapsedMs;
          window._lastWasmSource = msg.wasmSource;
          onTessellationComplete(msg);
          if (msg.cacheKey && msg.meshes) {
            saveModelToCache(msg.cacheKey, msg, msg.bufferSize || 0);
          }
        } else if (msg.type === 'PARSE_ERROR') {
          stepWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (workerDispatchedLoadId !== activeLoadId || activeCadFormat === 'STL' || isSolidWorksFormat(activeCadFormat) || isDirectMeshFormat(activeCadFormat)) return;
          showError('CAD Parse Error: ' + (msg.message || 'Unknown error'));
        }
      };

      currentWorker.onerror = function (err) {
        stepWorkerBusy = false;
        showError('Worker Error: ' + (err.message || 'Failed to execute worker'));
      };

      currentWorker.postMessage({ type: 'INIT' });
    }

    function initStlWorker() {
      if (stlWorker) {
        stlWorker.terminate();
      }

      stlWorker = new Worker('stlWorker.js');
      stlWorkerBusy = false;

      stlWorker.onmessage = function (e) {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'STL_PARSE_SUCCESS') {
          stlWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (activeCadFormat !== 'STL') return;
          const res = msg.result;
          if (res && msg.loadId && !res.loadId) res.loadId = msg.loadId;
          if (res && res._cacheKey) {
            saveModelToCache(res._cacheKey, res, 0);
          }
          onTessellationComplete(res);
        } else if (msg.type === 'STL_PARSE_ERROR') {
          stlWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (activeCadFormat !== 'STL') return;
          showError('STL Parse Error: ' + (msg.message || 'Failed to parse STL file'));
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'STL Parse Error';
          const spEl = document.getElementById('spinner');
          if (spEl) spEl.style.display = 'none';
        }
      };

      stlWorker.onerror = function (err) {
        stlWorkerBusy = false;
        showError('STL Worker Error: ' + ((err && err.message) || 'Failed to execute STL worker'));
        const stEl = document.getElementById('status-text');
        if (stEl) stEl.innerText = 'STL Worker Error';
        const spEl = document.getElementById('spinner');
        if (spEl) spEl.style.display = 'none';
      };
    }

    function initSolidWorksWorker() {
      if (solidworksWorker) {
        solidworksWorker.terminate();
      }

      solidworksWorker = new Worker('solidworksWorker.js');
      solidworksWorkerBusy = false;

      solidworksWorker.onmessage = function (e) {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'SOLIDWORKS_PARSE_SUCCESS') {
          solidworksWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (!isSolidWorksFormat(activeCadFormat)) return;
          const res = msg.result;
          if (res && msg.loadId && !res.loadId) res.loadId = msg.loadId;
          onTessellationComplete(res);
        } else if (msg.type === 'SOLIDWORKS_PARSE_ERROR') {
          solidworksWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (!isSolidWorksFormat(activeCadFormat)) return;
          showError('SolidWorks Parse Error: ' + (msg.message || 'Failed to parse SolidWorks file'));
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'SolidWorks Parse Error';
          const spEl = document.getElementById('spinner');
          if (spEl) spEl.style.display = 'none';
        }
      };

      solidworksWorker.onerror = function (err) {
        solidworksWorkerBusy = false;
        showError('SolidWorks Worker Error: ' + ((err && err.message) || 'Failed to execute SolidWorks worker'));
        const stEl = document.getElementById('status-text');
        if (stEl) stEl.innerText = 'SolidWorks Worker Error';
        const spEl = document.getElementById('spinner');
        if (spEl) spEl.style.display = 'none';
      };
    }

    function initMeshWorker() {
      if (meshWorker) {
        meshWorker.terminate();
      }

      meshWorker = new Worker('meshWorker.js');
      meshWorkerBusy = false;

      meshWorker.onmessage = function (e) {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'MESH_PARSE_SUCCESS') {
          meshWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (!isDirectMeshFormat(activeCadFormat)) return;
          const res = msg.result;
          if (res && msg.loadId && !res.loadId) res.loadId = msg.loadId;
          onTessellationComplete(res);
        } else if (msg.type === 'MESH_PARSE_ERROR') {
          meshWorkerBusy = false;
          if (msg.loadId && msg.loadId !== activeLoadId) return;
          if (!isDirectMeshFormat(activeCadFormat)) return;
          showError(`${activeCadFormat} Parse Error: ` + (msg.message || `Failed to parse ${activeCadFormat} file`));
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = `${activeCadFormat} Parse Error`;
          const spEl = document.getElementById('spinner');
          if (spEl) spEl.style.display = 'none';
        }
      };

      meshWorker.onerror = function (err) {
        meshWorkerBusy = false;
        showError(`${activeCadFormat} Worker Error: ` + ((err && err.message) || 'Failed to execute mesh worker'));
        const stEl = document.getElementById('status-text');
        if (stEl) stEl.innerText = `${activeCadFormat} Worker Error`;
        const spEl = document.getElementById('spinner');
        if (spEl) spEl.style.display = 'none';
      };
    }

    // 3. Start CAD Tessellation (With Split-Store ModelCache & Off-Thread Workers)
    async function startTessellation(buffer, fileName) {
      if (fileName) {
        pendingFileName = fileName;
        window.pendingFileName = fileName;
        window.currentLoadedModelName = fileName;
      } else if (!pendingFileName) {
        pendingFileName = 'CAD_Model';
        window.pendingFileName = 'CAD_Model';
        window.currentLoadedModelName = 'CAD_Model';
      }
      if (typeof window !== 'undefined') {
        window.getLoadedFileName = () => pendingFileName;
      }
      activeCadFormat = detectCadFormat(pendingFileName);
      if (typeof window !== 'undefined') {
        window.activeCadFormat = activeCadFormat;
      }
      const loadId = ++activeLoadId;
      if (typeof window !== 'undefined') {
        window._activeLoadId = activeLoadId;
      }

      if (workerIdleTimer) {
        clearTimeout(workerIdleTimer);
        workerIdleTimer = null;
      }

      if (loadTimer) {
        clearInterval(loadTimer);
        loadTimer = null;
      }

      // Immediately terminate any busy workers from an earlier file load on rapid file switch
      terminateBusyWorkers();

      const byteLength = (buffer && typeof buffer.byteLength === 'number') ? buffer.byteLength : 0;
      const bufferMB = byteLength / (1024 * 1024);
      const sizeFormatted = bufferMB >= 1 ? `${bufferMB.toFixed(1)} MB` : `${Math.round(byteLength / 1024)} KB`;
      const fnEl = document.getElementById('badge-filename');
      if (fnEl) fnEl.innerText = `${pendingFileName} (${sizeFormatted})`;
      const spEl = document.getElementById('spinner');
      if (spEl) spEl.style.display = 'inline-block';
      hideError();

      // Clear previous models
      clearModel();

      const cacheEngine = (typeof window !== 'undefined' && window.ModelCache) ? window.ModelCache : null;
      const cacheKey = (cacheEngine && typeof cacheEngine.computeCacheKey === 'function')
        ? cacheEngine.computeCacheKey(pendingFileName, buffer)
        : ((pendingFileName || 'model') + '_' + byteLength + '_v8');

      // 1. Check instant ModelCache first (<15ms) across formats
      if (cacheEngine && typeof cacheEngine.getCachedModel === 'function') {
        try {
          const cached = await cacheEngine.getCachedModel(cacheKey);
          if (loadId !== activeLoadId) return;
          if (cached && cached.meshes && cached.meshes.length > 0) {
            onTessellationComplete({
              format: cached.format || activeCadFormat,
              fileName: pendingFileName,
              meshes: cached.meshes,
              assemblyTree: cached.assemblyTree || null,
              meshCount: cached.meshCount || cached.meshes.length,
              elapsedMs: 12,
              isCached: true,
              loadId: loadId
            });
            return;
          }
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[ModelCache] Cache read skipped:', err && err.message ? err.message : err);
          }
        }
      }

      // Native Pure JS STL fast-path: 100% bypass of OpenCASCADE WASM worker
      if (activeCadFormat === 'STL') {
        pendingFileBuffer = null;
        if (loadTimer) {
          clearInterval(loadTimer);
          loadTimer = null;
        }
        const progressBar = document.getElementById('loading-progress-bar');
        if (progressBar) progressBar.style.display = 'none';

        if (typeof Worker !== 'undefined') {
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'Parsing STL geometry...';
          if (!stlWorker) {
            initStlWorker();
          }
          stlWorkerBusy = true;
          const transferables = (buffer instanceof ArrayBuffer) ? [buffer] : [];
          stlWorker.postMessage({
            type: 'PARSE_STL',
            buffer: buffer,
            fileName: pendingFileName,
            loadId: loadId
          }, transferables);
          return;
        }

        // Synchronous fallback when Web Workers are unavailable (e.g., Node/mocked test environments)
        try {
          const t0 = performance.now();
          const stlEngine = (typeof window !== 'undefined' && window.StlLoader) ? window.StlLoader : (typeof StlLoader !== 'undefined' ? StlLoader : null);
          if (!stlEngine || typeof stlEngine.parse !== 'function') {
            throw new Error('StlLoader is not loaded');
          }
          const result = stlEngine.parse(buffer, pendingFileName);
          result.elapsedMs = Math.round(performance.now() - t0);
          result.loadId = loadId;

          const detector = (typeof window !== 'undefined' && window.MeshFeatureDetector) ? window.MeshFeatureDetector : (typeof MeshFeatureDetector !== 'undefined' ? MeshFeatureDetector : null);
          if (detector && typeof detector.detectFeatures === 'function' && result.meshes) {
            for (let i = 0; i < result.meshes.length; i++) {
              const m = result.meshes[i];
              const existingBrepFaces = m.brepFaces;
              const features = detector.detectFeatures(m);
              if (features) {
                m.edgeFeatures = features.edgeFeatures || [];
                m.edgeIndices = features.edgeIndices || null;
                if (existingBrepFaces && existingBrepFaces.length > 0 && existingBrepFaces.some(bf => bf && bf.color)) {
                  m.brepFaces = existingBrepFaces;
                } else {
                  m.brepFaces = features.brepFaces || [];
                }
              }
              m._featuresDetected = true;
            }
          }

          onTessellationComplete(result);
        } catch (err) {
          showError('STL Parse Error: ' + (err.message || 'Failed to parse STL file'));
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'STL Parse Error';
          const spEl = document.getElementById('spinner');
          if (spEl) spEl.style.display = 'none';
        }
        return;
      }

      // Native Pure JS SolidWorks fast-path (.SLDPRT / .SLDASM): bypass OpenCASCADE WASM worker
      if (isSolidWorksFormat(activeCadFormat)) {
        pendingFileBuffer = null;
        if (loadTimer) {
          clearInterval(loadTimer);
          loadTimer = null;
        }
        const progressBar = document.getElementById('loading-progress-bar');
        if (progressBar) progressBar.style.display = 'none';

        if (typeof Worker !== 'undefined') {
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = `Parsing ${activeCadFormat} geometry...`;
          if (!solidworksWorker) {
            initSolidWorksWorker();
          }
          solidworksWorkerBusy = true;
          const transferables = (buffer instanceof ArrayBuffer) ? [buffer] : [];
          solidworksWorker.postMessage({
            type: 'PARSE_SOLIDWORKS',
            buffer: buffer,
            fileName: pendingFileName,
            loadId: loadId
          }, transferables);
          return;
        }

        // Synchronous/Async fallback when Web Workers are unavailable (e.g., Node/mocked test environments)
        const swEngine = (typeof window !== 'undefined' && window.SolidWorksLoader) ? window.SolidWorksLoader : (typeof SolidWorksLoader !== 'undefined' ? SolidWorksLoader : null);
        if (!swEngine || typeof swEngine.parse !== 'function') {
          showError('SolidWorksLoader is not loaded');
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'SolidWorks Parse Error';
          const spErr = document.getElementById('spinner');
          if (spErr) spErr.style.display = 'none';
          return;
        }

        const t0 = performance.now();
        const siblingResolver = (typeof fetch === 'function')
          ? async (sibName) => {
              try {
                const res = await fetch('https://cad-stream.local/cad-sibling?name=' + encodeURIComponent(sibName));
                if (!res.ok) return null;
                return await res.arrayBuffer();
              } catch (err) {
                if (typeof console !== 'undefined' && typeof console.warn === 'function') {
                  console.warn('[SolidWorksLoader] Sibling fetch failed:', err && err.message ? err.message : err);
                }
                return null;
              }
            }
          : null;

        Promise.resolve(swEngine.parse(buffer, pendingFileName, siblingResolver)).then((result) => {
          if (loadId !== activeLoadId) return;
          result.elapsedMs = result.elapsedMs || Math.round(performance.now() - t0);
          result.loadId = loadId;

          const detector = (typeof window !== 'undefined' && window.MeshFeatureDetector) ? window.MeshFeatureDetector : (typeof MeshFeatureDetector !== 'undefined' ? MeshFeatureDetector : null);
          if (detector && typeof detector.detectFeatures === 'function' && result.meshes) {
            for (let i = 0; i < result.meshes.length; i++) {
              const m = result.meshes[i];
              const existingBrepFaces = m.brepFaces;
              const features = detector.detectFeatures(m);
              if (features) {
                m.edgeFeatures = features.edgeFeatures || [];
                m.edgeIndices = features.edgeIndices || null;
                if (existingBrepFaces && existingBrepFaces.length > 0 && existingBrepFaces.some(bf => bf && bf.color)) {
                  m.brepFaces = existingBrepFaces;
                } else {
                  m.brepFaces = features.brepFaces || [];
                }
              }
              m._featuresDetected = true;
            }
          }

          onTessellationComplete(result);
        }).catch((err) => {
          if (loadId !== activeLoadId) return;
          showError('SolidWorks Parse Error: ' + ((err && err.message) || 'Failed to parse SolidWorks file'));
          const stEl = document.getElementById('status-text');
          if (stEl) stEl.innerText = 'SolidWorks Parse Error';
          const spErr = document.getElementById('spinner');
          if (spErr) spErr.style.display = 'none';
        });
        return;
      }

      // Off-Thread Mesh Worker fast-path (3MF, OBJ, PLY, GLB, GLTF) with fallback to MeshFormatLoader
      if (isDirectMeshFormat(activeCadFormat)) {
        pendingFileBuffer = null;
        if (loadTimer) {
          clearInterval(loadTimer);
          loadTimer = null;
        }
        const progressBar = document.getElementById('loading-progress-bar');
        if (progressBar) progressBar.style.display = 'none';

        const stEl = document.getElementById('status-text');
        if (stEl) stEl.innerText = `Parsing ${activeCadFormat} mesh...`;

        if (typeof Worker !== 'undefined') {
          try {
            if (!meshWorker) {
              initMeshWorker();
            }
            meshWorkerBusy = true;
            const transferables = (buffer instanceof ArrayBuffer) ? [buffer] : [];
            meshWorker.postMessage({
              type: 'PARSE_MESH',
              format: activeCadFormat,
              buffer: buffer,
              fileName: pendingFileName,
              loadId: loadId
            }, transferables);
            return;
          } catch (workerErr) {
            meshWorkerBusy = false;
            if (typeof console !== 'undefined' && typeof console.warn === 'function') {
              console.warn('[MeshWorker] Falling back to main-thread MeshFormatLoader:', workerErr && workerErr.message ? workerErr.message : workerErr);
            }
          }
        }

        const meshLoader = (typeof window !== 'undefined' && window.MeshFormatLoader) ? window.MeshFormatLoader : (typeof MeshFormatLoader !== 'undefined' ? MeshFormatLoader : null);
        if (!meshLoader || typeof meshLoader.parse !== 'function') {
          showError(`${activeCadFormat} Loader is not loaded`);
          return;
        }

        meshLoader.parse(activeCadFormat, buffer, pendingFileName).then((result) => {
          if (loadId !== activeLoadId) return;
          result.loadId = loadId;
          onTessellationComplete(result);
        }).catch((err) => {
          if (loadId !== activeLoadId) return;
          showError(`${activeCadFormat} Parse Error: ` + ((err && err.message) || `Failed to parse ${activeCadFormat} file`));
          if (stEl) stEl.innerText = `${activeCadFormat} Parse Error`;
          const spErr = document.getElementById('spinner');
          if (spErr) spErr.style.display = 'none';
        });
        return;
      }

      const statusEl = document.getElementById('status-text');
      const progressBar = document.getElementById('loading-progress-bar');
      if (progressBar) progressBar.style.display = 'block';

      let elapsedSec = 0;
      if (statusEl) statusEl.innerText = `Processing ${activeCadFormat} geometry... (0s)`;
      loadTimer = setInterval(() => {
        elapsedSec++;
        if (!statusEl) return;
        if (elapsedSec < 3) {
          statusEl.innerText = `Reading ${activeCadFormat} entity stream... (${elapsedSec}s)`;
        } else if (elapsedSec < 15) {
          statusEl.innerText = `Resolving CAD topology & B-Rep curves... (${elapsedSec}s)`;
        } else if (elapsedSec < 26) {
          statusEl.innerText = `Sewing solid faces & healing entities... (${elapsedSec}s)`;
        } else {
          statusEl.innerText = `Tessellating 3D surface mesh... (${elapsedSec}s)`;
        }
      }, 1000);

      // Lazy initialization of OpenCASCADE worker for STEP, IGES, and BREP
      if (!workerReady) {
        pendingFileBuffer = buffer;
        if (!currentWorker && typeof initWorker === 'function') {
          initWorker();
        }
        return;
      }

      // Default null params for optimal Open CASCADE internal fast-path (skips bounding box pass)
      pendingFileBuffer = null;
      workerDispatchedLoadId = loadId;
      stepWorkerBusy = true;
      const transferables = (buffer instanceof ArrayBuffer) ? [buffer] : [];
      currentWorker.postMessage({
        type: 'PARSE',
        buffer: buffer,
        fileName: pendingFileName,
        cacheKey: cacheKey,
        bufferSize: byteLength,
        params: null,
        loadId: loadId
      }, transferables);
    }

    function onTessellationComplete(data) {
      if (!data) return;
      if (data.loadId && data.loadId !== activeLoadId) return;
      pendingFileBuffer = null;
      if (loadTimer) {
        clearInterval(loadTimer);
        loadTimer = null;
      }
      const progressBar = document.getElementById('loading-progress-bar');
      if (progressBar) progressBar.style.display = 'none';

      if (data.fileName) {
        pendingFileName = data.fileName;
        window.pendingFileName = data.fileName;
        window.currentLoadedModelName = data.fileName;
        const bEl = document.getElementById('badge-filename');
        if (bEl && data.bufferSize) {
          const bufferMB = data.bufferSize / (1024 * 1024);
          const sizeFormatted = bufferMB >= 1 ? `${bufferMB.toFixed(1)} MB` : `${Math.round(data.bufferSize / 1024)} KB`;
          bEl.innerText = `${pendingFileName} (${sizeFormatted})`;
        }
      }
      if (data.format) {
        activeCadFormat = data.format;
      } else if (pendingFileName) {
        activeCadFormat = detectCadFormat(pendingFileName);
      }
      if (typeof window !== 'undefined') {
        window.activeCadFormat = activeCadFormat;
      }

      const elapsedMsVal = typeof data.elapsedMs === 'number' ? data.elapsedMs : 0;
      const speedLabel = data.isCached ? 'Instant Cache (12ms)' : `Parsed in ${(elapsedMsVal / 1000).toFixed(1)}s`;
      const stEl = document.getElementById('status-text');
      if (stEl) stEl.innerText = `${speedLabel} (${data.meshCount || (data.meshes ? data.meshes.length : 0)} solids)`;
      const spDone = document.getElementById('spinner');
      if (spDone) spDone.style.display = 'none';

      clearModel();

      modelEdgeFeatures = [];
      if (data.meshes) {
        const detector = (typeof window !== 'undefined' && window.MeshFeatureDetector) ? window.MeshFeatureDetector : (typeof MeshFeatureDetector !== 'undefined' ? MeshFeatureDetector : null);
        for (let i = 0; i < data.meshes.length; i++) {
          const m = data.meshes[i];
          if (!m._featuresDetected && (!m.edgeFeatures || m.edgeFeatures.length === 0) && detector && typeof detector.detectFeatures === 'function' && (activeCadFormat === 'STL' || (!m.brepFaces || m.brepFaces.length === 0))) {
            const features = detector.detectFeatures(m);
            if (features) {
              m.edgeFeatures = features.edgeFeatures || [];
              m.brepFaces = features.brepFaces || [];
              m.edgeIndices = features.edgeIndices || null;
            }
            m._featuresDetected = true;
          }
          if (m.edgeFeatures && m.edgeFeatures.length > 0) {
            modelEdgeFeatures.push(...m.edgeFeatures);
          }
        }
      }
      if (typeof indexModelVertices === 'function') indexModelVertices(data.meshes);

      if (!data.meshes || data.meshes.length === 0) {
        if (data.previewPngDataUrl) {
          hideError();
          const swFallback = document.getElementById('sw-preview-fallback');
          const swImg = document.getElementById('sw-preview-img');
          const swCaption = document.getElementById('sw-preview-caption');
          if (swImg) swImg.src = data.previewPngDataUrl;
          if (swCaption) swCaption.innerText = pendingFileName || data.fileName || '';
          if (swFallback) swFallback.style.display = 'flex';
          const fmtLabel = data.format || activeCadFormat || 'SLDPRT';
          const timeDisplay = (typeof data.elapsedMs === 'number')
            ? (data.elapsedMs >= 1000 ? `${(data.elapsedMs / 1000).toFixed(1)}s` : `${data.elapsedMs}ms`)
            : '';
          if (stEl) {
            stEl.innerHTML = `<span style="color:#94a3b8;">✓</span> ${fmtLabel} Preview Thumbnail${timeDisplay ? ' • ' + timeDisplay : ''}`;
          }
          notifyHost({
            type: 'MODEL_READY',
            action: 'LOADED',
            meshCount: 0,
            triangles: 0,
            elapsedMs: data.elapsedMs || 0
          });
          return;
        }
        showError(`This ${activeCadFormat} file was successfully parsed, but contains only 2D wireframe curves/sketches (no 3D solid or surface geometry).`);
        const errStEl = document.getElementById('status-text');
        if (errStEl) errStEl.innerText = '2D Wireframe Sketch (No 3D Solids)';
        return;
      }

      let totalTriangles = 0;
      let totalAreaMm2 = 0;
      let totalVolMm3 = 0;

      for (let i = 0; i < data.meshes.length; i++) {
        const m = data.meshes[i];
        const geometry = new THREE.BufferGeometry();

        // Zero-copy BufferAttribute creation when worker transfers TypedArrays directly (eliminates 2x RAM duplication)
        const posTyped = (m.position instanceof Float32Array) ? m.position : new Float32Array(m.position || []);
        geometry.setAttribute('position', new THREE.BufferAttribute(posTyped, 3));
        m.position = posTyped;

        if (m.normal) {
          const normTyped = (m.normal instanceof Float32Array) ? m.normal : new Float32Array(m.normal);
          geometry.setAttribute('normal', new THREE.BufferAttribute(normTyped, 3));
          // Release duplicate normal reference on m after attaching to geometry
          m.normal = null;
        } else {
          geometry.computeVertexNormals();
        }

        let numTris = 0;
        if (m.index) {
          const idxTyped = (m.index instanceof Uint32Array || m.index instanceof Uint16Array)
            ? m.index
            : new Uint32Array(m.index);
          geometry.setIndex(new THREE.BufferAttribute(idxTyped, 1));
          m.index = idxTyped;
          numTris = idxTyped.length / 3;
        } else {
          numTris = posTyped.length / 9;
        }
        totalTriangles += numTris;

        const precomputedArea = (typeof m.areaMm2 === 'number' && !isNaN(m.areaMm2))
          ? m.areaMm2
          : ((typeof m.surfaceAreaMm2 === 'number' && !isNaN(m.surfaceAreaMm2)) ? m.surfaceAreaMm2 : null);
        const precomputedVol = (typeof m.volumeMm3 === 'number' && !isNaN(m.volumeMm3)) ? m.volumeMm3 : null;

        if (precomputedArea !== null && precomputedVol !== null && (precomputedArea > 0 || precomputedVol > 0 || numTris === 0)) {
          totalAreaMm2 += precomputedArea;
          totalVolMm3 += Math.abs(precomputedVol);
          m.areaMm2 = precomputedArea;
          m.volumeMm3 = Math.abs(precomputedVol);
        } else if (m.index) {
          let bodyArea = 0;
          let bodyVol = 0;
          const pos = posTyped;
          const idx = m.index;
          for (let t = 0; t < numTris; t++) {
            const i0 = idx[t * 3] * 3;
            const i1 = idx[t * 3 + 1] * 3;
            const i2 = idx[t * 3 + 2] * 3;

            const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
            const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
            const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];

            const abx = bx - ax, aby = by - ay, abz = bz - az;
            const acx = cx - ax, acy = cy - ay, acz = cz - az;
            const crossX = aby * acz - abz * acy;
            const crossY = abz * acx - abx * acz;
            const crossZ = abx * acy - aby * acx;
            bodyArea += 0.5 * Math.hypot(crossX, crossY, crossZ);
            bodyVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;
          }
          m.areaMm2 = bodyArea;
          m.volumeMm3 = Math.abs(bodyVol);
          totalAreaMm2 += bodyArea;
          totalVolMm3 += Math.abs(bodyVol);
        } else {
          let bodyArea = 0;
          let bodyVol = 0;
          const pos = posTyped;
          for (let t = 0; t < numTris; t++) {
            const k = t * 9;
            const ax = pos[k],     ay = pos[k + 1], az = pos[k + 2];
            const bx = pos[k + 3], by = pos[k + 4], bz = pos[k + 5];
            const cx = pos[k + 6], cy = pos[k + 7], cz = pos[k + 8];

            const abx = bx - ax, aby = by - ay, abz = bz - az;
            const acx = cx - ax, acy = cy - ay, acz = cz - az;
            const crossX = aby * acz - abz * acy;
            const crossY = abz * acx - abx * acz;
            const crossZ = abx * acy - aby * acx;
            bodyArea += 0.5 * Math.hypot(crossX, crossY, crossZ);
            bodyVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;
          }
          m.areaMm2 = bodyArea;
          m.volumeMm3 = Math.abs(bodyVol);
          totalAreaMm2 += bodyArea;
          totalVolMm3 += Math.abs(bodyVol);
        }

        // Color handling (respecting m.colorSpace === 'linear' for GLB/GLTF so colors are never double-converted!)
        const isLinearColor = (m.colorSpace === 'linear');
        let meshColor = new THREE.Color(0xb8c0cc).convertSRGBToLinear();
        if (m.color && Array.isArray(m.color) && m.color.length >= 3) {
          const r = m.color[0] > 1 ? m.color[0] / 255 : m.color[0];
          const g = m.color[1] > 1 ? m.color[1] / 255 : m.color[1];
          const b = m.color[2] > 1 ? m.color[2] / 255 : m.color[2];
          meshColor = new THREE.Color(r, g, b);
          if (!isLinearColor && typeof meshColor.convertSRGBToLinear === 'function') {
            meshColor.convertSRGBToLinear();
          }
        }

        let hasOriginalFaceColors = false;
        if (m.vertexColors && m.vertexColors.length >= geometry.attributes.position.count * 3) {
          const vcTyped = (m.vertexColors instanceof Float32Array) ? m.vertexColors : new Float32Array(m.vertexColors);
          if (!isLinearColor) {
            const tmpC = new THREE.Color();
            for (let v = 0; v < vcTyped.length; v += 3) {
              tmpC.setRGB(vcTyped[v], vcTyped[v + 1], vcTyped[v + 2]);
              if (typeof tmpC.convertSRGBToLinear === 'function') tmpC.convertSRGBToLinear();
              vcTyped[v] = tmpC.r;
              vcTyped[v + 1] = tmpC.g;
              vcTyped[v + 2] = tmpC.b;
            }
          }
          geometry.setAttribute('color', new THREE.BufferAttribute(vcTyped, 3));
          m.vertexColors = null;
          hasOriginalFaceColors = true;
        } else if (Array.isArray(m.brepFaces) && m.brepFaces.length > 0 && geometry.attributes && geometry.attributes.position) {
          const coloredFaces = m.brepFaces.filter(bf => bf && Array.isArray(bf.color) && bf.color.length >= 3);
          if (coloredFaces.length > 0) {
            const posCount = geometry.attributes.position.count;
            const idxAttr = geometry.index;
            const vertColors = new Float32Array(posCount * 3);
            for (let v = 0; v < posCount; v++) {
              vertColors[v * 3] = meshColor.r;
              vertColors[v * 3 + 1] = meshColor.g;
              vertColors[v * 3 + 2] = meshColor.b;
            }
            const tmpFaceColor = new THREE.Color();
            for (let f = 0; f < coloredFaces.length; f++) {
              const bf = coloredFaces[f];
              const fr = bf.color[0] > 1 ? bf.color[0] / 255 : bf.color[0];
              const fg = bf.color[1] > 1 ? bf.color[1] / 255 : bf.color[1];
              const fb = bf.color[2] > 1 ? bf.color[2] / 255 : bf.color[2];
              tmpFaceColor.setRGB(fr, fg, fb);
              if (!isLinearColor && typeof tmpFaceColor.convertSRGBToLinear === 'function') {
                tmpFaceColor.convertSRGBToLinear();
              }
              const firstTri = Math.max(0, bf.first | 0);
              const lastTri = bf.last | 0;
              for (let t = firstTri; t <= lastTri; t++) {
                for (let k = 0; k < 3; k++) {
                  const vi = idxAttr ? idxAttr.getX(t * 3 + k) : (t * 3 + k);
                  if (vi >= 0 && vi < posCount) {
                    vertColors[vi * 3] = tmpFaceColor.r;
                    vertColors[vi * 3 + 1] = tmpFaceColor.g;
                    vertColors[vi * 3 + 2] = tmpFaceColor.b;
                  }
                }
              }
            }
            geometry.setAttribute('color', new THREE.BufferAttribute(vertColors, 3));
            hasOriginalFaceColors = true;
          }
        }

        const activeSectionClips = (typeof getActiveSectionPlanes === 'function')
          ? getActiveSectionPlanes()
          : (isSectionActive ? [sectionPlane] : []);

        const material = new THREE.MeshStandardMaterial({
          color: hasOriginalFaceColors ? new THREE.Color(0xffffff) : meshColor,
          vertexColors: hasOriginalFaceColors,
          metalness: isRealViewActive ? 0.65 : 0.35,
          roughness: isRealViewActive ? 0.18 : 0.34,
          envMapIntensity: isRealViewActive ? 2.5 : 1.0,
          side: THREE.DoubleSide,
          wireframe: isWireframeActive,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          clippingPlanes: activeSectionClips
        });

        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = m.name;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = {
          bodyId: i,
          name: m.name,
          originalColor: meshColor.clone(),
          hasOriginalFaceColors: hasOriginalFaceColors,
          isGhosted: false,
          isHidden: Boolean(m.isHidden),
          brepFaces: m.brepFaces || [],
          edgeIndices: m.edgeIndices || null,
          volumeMm3: m.volumeMm3 || 0,
          areaMm2: m.areaMm2 || 0
        };

        // SolidWorks-style Mechanical Feature Edges (True B-Rep Topological Boundaries)
        let edgesMat = null;
        let edgeLines = null;
        try {
          edgesMat = new THREE.LineBasicMaterial({
            color: 0x0f172a,
            transparent: true,
            opacity: 0.85,
            depthTest: true,
            depthWrite: false,
            clippingPlanes: activeSectionClips
          });

          if (m.edgeIndices && m.edgeIndices.length > 0) {
            const edgesGeom = new THREE.BufferGeometry();
            edgesGeom.setAttribute('position', geometry.attributes.position);
            const edgeIdxTyped = (m.edgeIndices instanceof Uint32Array || m.edgeIndices instanceof Uint16Array)
              ? m.edgeIndices
              : new Uint32Array(m.edgeIndices);
            edgesGeom.setIndex(new THREE.BufferAttribute(edgeIdxTyped, 1));
            m.edgeIndices = edgeIdxTyped;
            edgeLines = new THREE.LineSegments(edgesGeom, edgesMat);
          } else {
            const edgesGeom = new THREE.EdgesGeometry(geometry, 28);
            edgeLines = new THREE.LineSegments(edgesGeom, edgesMat);
          }

          if (edgeLines) {
            edgeLines.name = 'solidworks_edges';
            edgeLines.renderOrder = isSectionActive ? 3 : 1;
            edgeLines.visible = isEdgesActive && !isWireframeActive;
            mesh.add(edgeLines);
            mesh.userData.edgeLines = edgeLines;
          }
        } catch (e) {
          console.warn('Edges generation skipped:', e);
        }

        modelGroup.add(mesh);

        modelBodies.push({
          id: i,
          name: m.name,
          mesh: mesh,
          edgeMesh: edgeLines,
          data: m,
          isGhosted: false,
          isHidden: Boolean(m.isHidden),
          material: material,
          edgesMat: edgesMat,
          originalColor: meshColor.clone(),
          customColor: null,
          materialPreset: null,
          materialDensity: null
        });
      }
      window.modelBodies = modelBodies;

      if (currentDisplayMode !== 'shaded_edges') {
        setDisplayMode(currentDisplayMode);
      }

      modelPhysicalProps = {
        volumeMm3: Math.abs(totalVolMm3),
        areaMm2: totalAreaMm2,
        bbox: null,
        triangles: totalTriangles
      };
      evaluateAutoSsao(totalTriangles);

      // Default to Orthographic Camera on Model Load (TSK-01: True 1:1 Engineering Scale)
      if (!camera || !camera.isOrthographicCamera) {
        switchCamera('ortho', true);
      }

      // Auto-fit Camera & Grid
      autoFitCamera();

      // Build Model Tree & Multi-Body Assembly UI
      if (typeof buildModelTree === 'function') buildModelTree(data.meshes, data.assemblyTree || null);
      if (typeof updatePropsBodySelect === 'function') updatePropsBodySelect();

      if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.emit === 'function') {
        window.CadStore.emit('modelLoaded', {
          format: activeCadFormat,
          fileName: pendingFileName,
          meshCount: data.meshCount || data.meshes.length,
          triangles: totalTriangles
        });
      }

      // Reveal tree dock automatically if multi-body
      if ((data.meshCount || data.meshes.length) > 1) {
        if (window.WorkbenchUI) window.WorkbenchUI.openDrawer('tree');
        else if (typeof toggleTreePanel === 'function') toggleTreePanel(true);
      } else {
        if (typeof toggleTreePanel === 'function') toggleTreePanel(false);
      }

      const timeDisplay = data.isCached ? '12ms (Cache)' : (elapsedMsVal >= 1000 ? `${(elapsedMsVal / 1000).toFixed(1)}s` : `${elapsedMsVal}ms`);
      const statusTextSpan = document.getElementById('status-text');
      let formattedStatus;
      if (activeCadFormat === 'STL' || data.format === 'STL') {
        const mesh0 = (data.meshes && data.meshes[0]) || {};
        let topoStatus = 'Watertight';
        if (mesh0.isWatertight === false) {
          topoStatus = mesh0.isManifold === false ? 'Non-Manifold' : 'Open Mesh';
        } else if (mesh0.isWatertight === true) {
          topoStatus = 'Watertight';
        }
        formattedStatus = `<span style="color:#94a3b8;">✓</span> STL Mesh • ${Math.round(totalTriangles).toLocaleString()} Triangles • ${topoStatus} • ${timeDisplay}`;
      } else if (isSolidWorksFormat(activeCadFormat) || isSolidWorksFormat(data.format)) {
        const fmtLabel = data.format || activeCadFormat;
        const partCount = data.meshCount || (data.meshes ? data.meshes.length : 1);
        if (fmtLabel === 'SLDASM') {
          formattedStatus = `<span style="color:#94a3b8;">✓</span> SLDASM Assembly • ${partCount} Bodies • ${Math.round(totalTriangles).toLocaleString()} Triangles • ${timeDisplay}`;
        } else {
          formattedStatus = `<span style="color:#94a3b8;">✓</span> SLDPRT Part • ${Math.round(totalTriangles).toLocaleString()} Triangles • ${timeDisplay}`;
        }
      } else if (isDirectMeshFormat(activeCadFormat) || isDirectMeshFormat(data.format)) {
        const fmtLabel = data.format || activeCadFormat;
        const partCount = data.meshCount || (data.meshes ? data.meshes.length : 1);
        formattedStatus = `<span style="color:#94a3b8;">✓</span> ${fmtLabel} Mesh • ${partCount} Body • ${Math.round(totalTriangles).toLocaleString()} Triangles • ${timeDisplay}`;
      } else {
        const partCount = data.meshCount || (data.meshes ? data.meshes.length : 1);
        formattedStatus = `<span style="color:#94a3b8;">✓</span> ${partCount} Part(s) • ${Math.round(totalTriangles).toLocaleString()} Triangles • ${timeDisplay}`;
      }

      if (statusTextSpan) {
        statusTextSpan.innerHTML = formattedStatus;
      } else {
        const badgeStatusEl = document.getElementById('badge-status');
        if (badgeStatusEl) {
          badgeStatusEl.innerHTML = `<span class="spinner" id="spinner" style="display:none;"></span><span id="status-text">${formattedStatus}</span>`;
        }
      }

      notifyHost({
        type: 'MODEL_READY',
        action: 'LOADED',
        meshCount: data.meshCount || data.meshes.length,
        triangles: totalTriangles,
        elapsedMs: elapsedMsVal
      });

      if (renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      requestRender(4);

      if (workerIdleTimer) {
        clearTimeout(workerIdleTimer);
        workerIdleTimer = null;
      }
      if (currentWorker && activeCadFormat !== 'STL' && !isSolidWorksFormat(activeCadFormat) && !isDirectMeshFormat(activeCadFormat)) {
        const scheduledLoadId = activeLoadId;
        workerIdleTimer = setTimeout(() => {
          workerIdleTimer = null;
          if (currentWorker && activeLoadId === scheduledLoadId && !stepWorkerBusy) {
            currentWorker.terminate();
            currentWorker = null;
            workerReady = false;
          }
        }, STEP_WORKER_IDLE_TIMEOUT_MS);
      }
    }
    window.onTessellationComplete = onTessellationComplete;

    function updateBoundingBoxBadge() {
      if (!modelPhysicalProps || !modelPhysicalProps.bbox) return;
      const size = modelPhysicalProps.bbox;
      const dimX = currentUnit === 'mm' ? size.x.toFixed(1) : (size.x / 25.4).toFixed(2);
      const dimY = currentUnit === 'mm' ? size.y.toFixed(1) : (size.y / 25.4).toFixed(2);
      const dimZ = currentUnit === 'mm' ? size.z.toFixed(1) : (size.z / 25.4).toFixed(2);
      const unitLabel = currentUnit;
      const dimEl = document.getElementById('badge-dim');
      const dimText = document.getElementById('dim-text');
      if (dimEl && dimText) {
        dimText.innerText = `${dimX} × ${dimY} × ${dimZ} ${unitLabel}`;
        dimEl.style.display = 'block';
      }
    }

    // =============================================================
    // Studio Ground Contact Shadow Engine (THREE.ShadowMaterial)
    // =============================================================
    let contactShadowMesh = null;
    let contactShadowMaterial = null;

    function updateGroundContactShadow(boxParam, centerParam, sizeParam) {
      let box = boxParam;
      let center = centerParam;
      let size = sizeParam;

      if (!box || !center || !size) {
        if (!modelGroup || modelGroup.children.length === 0) return;
        box = new THREE.Box3().setFromObject(modelGroup);
        if (box.isEmpty()) return;
        center = box.getCenter(new THREE.Vector3());
        size = box.getSize(new THREE.Vector3());
      }

      if (!contactShadowMaterial) {
        contactShadowMaterial = new THREE.ShadowMaterial({
          opacity: 0.30,
          transparent: true,
          depthWrite: false
        });
      }

      if (contactShadowMesh) {
        scene.remove(contactShadowMesh);
        if (contactShadowMesh.geometry) contactShadowMesh.geometry.dispose();
      }

      const shadowW = Math.max(size.x * 2.0, size.z * 2.0, 20);
      const shadowGeom = new THREE.PlaneGeometry(shadowW, shadowW);
      shadowGeom.rotateX(-Math.PI / 2);
      contactShadowMesh = new THREE.Mesh(shadowGeom, contactShadowMaterial);
      contactShadowMesh.position.set(center.x, box.min.y - 0.01, center.z);
      contactShadowMesh.receiveShadow = true;
      contactShadowMesh.name = 'ground_contact_shadow';
      const includeShadow = (typeof snapExportIncludeShadow !== 'undefined') ? Boolean(snapExportIncludeShadow) : true;
      contactShadowMesh.visible = !isRealViewActive && currentDisplayMode !== 'hlr' && includeShadow;
      scene.add(contactShadowMesh);

      // Position GridHelper below contact shadow plane to eliminate z-fighting
      if (gridHelper) {
        gridHelper.position.set(center.x, box.min.y - 0.02, center.z);
      }

      window.contactShadowMesh = contactShadowMesh;
      window.contactShadowMaterial = contactShadowMaterial;
      if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
    }
    window.updateGroundContactShadow = updateGroundContactShadow;

    function autoFitCamera() {
      const box = new THREE.Box3().setFromObject(modelGroup);
      if (box.isEmpty()) return;

      if (typeof sectionBox !== 'undefined' && sectionBox) sectionBox.copy(box);
      if (typeof updateSectionPlane === 'function') updateSectionPlane();
      if (typeof isSectionActive !== 'undefined' && isSectionActive && typeof rebuildSectionStencilMeshes === 'function') {
        rebuildSectionStencilMeshes();
      }

      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);

      if (typeof modelPhysicalProps !== 'undefined' && modelPhysicalProps) {
        modelPhysicalProps.bbox = { x: size.x, y: size.y, z: size.z };
        if (typeof updatePhysicalPropertiesCard === 'function') updatePhysicalPropertiesCard();
      }
      if (typeof updateBoundingBoxBadge === 'function') updateBoundingBoxBadge();

      // Auto-detect open Right Inspector drawer width for Active Viewport Framing
      const detectedDrawerPx = detectActiveDrawerInsetPx();
      const effectiveInsetPx = detectedDrawerPx > 0 ? detectedDrawerPx : _targetViewportInsetPx;
      setActiveViewportInset(effectiveInsetPx, true);

      const cameraDistance = computeSafeCameraDistance(box, 1.25);

      currentModelCenter.copy(center);
      currentModelDistance = cameraDistance;

      if (camera && camera.isOrthographicCamera) {
        const aspect = (window.innerWidth && window.innerHeight) ? (window.innerWidth / window.innerHeight) : 1.0;
        const fov = 45;
        const vFovRad = fov * (Math.PI / 180);
        const halfH = cameraDistance * Math.tan(vFovRad / 2);
        const halfW = halfH * aspect;
        camera.left = -halfW;
        camera.right = halfW;
        camera.top = halfH;
        camera.bottom = -halfH;
        camera.near = -Math.max(cameraDistance * 10, 50000);
        camera.far = Math.max(cameraDistance * 10, 50000);
        camera.zoom = 1.0;
        camera.aspect = aspect;
        camera.fov = fov;
        camera.userData = { baseHalfH: halfH, baseDistance: cameraDistance };
        camera.updateProjectionMatrix();
      } else if (camera) {
        camera.near = cameraDistance / 100;
        camera.far = cameraDistance * 100;
        camera.updateProjectionMatrix();
      }
      applyViewportInsetToCameras(_currentViewportInsetPx);

      // Normalized Isometric view angle (centered strictly via camera.setViewOffset — zero target shift)
      const isoDir = new THREE.Vector3(1, 0.85, 1).normalize();
      const targetCenter = center.clone();
      const targetPos = targetCenter.clone().add(isoDir.multiplyScalar(cameraDistance));

      camera.up.set(0, 1, 0);
      camera.position.copy(targetPos);
      camera.lookAt(targetCenter);
      controls.target.copy(targetCenter);
      controls.update();

      initialCameraState.position.copy(targetPos);
      initialCameraState.target.copy(targetCenter);

      // Create or adjust ground grid (offset 0.02 below model base to eliminate Z-fighting)
      if (gridHelper) scene.remove(gridHelper);
      const gridSize = Math.max(maxDim * 2.5, 20);
      gridHelper = new THREE.GridHelper(gridSize, 20, 0x2d3340, 0x1f232c);
      gridHelper.position.set(center.x, box.min.y - 0.02, center.z);
      if ((typeof isRealViewActive !== 'undefined' && isRealViewActive) || currentDisplayMode === 'hlr') {
        gridHelper.visible = false;
      }
      scene.add(gridHelper);
      window.gridHelper = gridHelper;

      // Studio Ground Contact Shadow & RealView floor
      if (typeof isRealViewActive !== 'undefined' && isRealViewActive) {
        updateRealViewFloor(true);
      } else {
        updateGroundContactShadow(box, center, size);
      }

      // KeyLight shadow frustum, scale-aware normalBias, and adaptive controls limits
      if (keyLight && keyLight.shadow) {
        const lightDir = new THREE.Vector3(1.2, 2.0, 1.5).normalize();
        const d = Math.max(maxDim * 1.5, 0.1);
        const shadowDistance = Math.max(maxDim * 2.5, 10.0);
        keyLight.position.copy(center).add(lightDir.clone().multiplyScalar(shadowDistance));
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
      if (renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (controls) {
        controls.minDistance = Math.max(maxDim * 0.05, 0.001);
        controls.maxDistance = Math.max(maxDim * 20, cameraDistance * 4);
        controls.minZoom = 0.01;
        controls.maxZoom = 100.0;
      }
      requestRender(3);
    }

    function updateThemeLighting(isLight) {
      if (!renderer) return;
      const baseAmbient = isLight ? 0.38 : 0.35;
      const baseKey = isLight ? 0.92 : 1.05;
      const baseRim = isLight ? 0.32 : 0.38;

      if (typeof isRealViewActive !== 'undefined' && isRealViewActive) {
        // Respect RealView v2 presets & lighting multipliers when switching themes
        if (activeRealViewScene !== 'showroom') {
          activeRealViewScene = isLight ? 'sw_studio_light' : 'industrial_dark';
        }
        const preset = resolveRealViewPreset(activeRealViewScene);
        realViewSavedLights = {
          ambient: baseAmbient,
          key: baseKey,
          rim: baseRim
        };
        applyRealViewPresetVisuals(preset.id);
      } else {
        renderer.toneMappingExposure = isLight ? 0.98 : 1.08;
        if (ambientLight) ambientLight.intensity = baseAmbient;
        if (keyLight) keyLight.intensity = baseKey;
        if (rimLight) rimLight.intensity = baseRim;
        if (contactShadowMaterial) contactShadowMaterial.opacity = isLight ? 0.22 : 0.30;
      }
      if (currentDisplayMode === 'hlr' && scene) {
        scene.background = new THREE.Color(isLight ? 0xf8fafc : 0x0b0f17);
        if (_hlrDisplayMaterial) {
          _hlrDisplayMaterial.color.setHex(isLight ? 0xf8fafc : 0x0b0f17);
        }
      }
      requestRender(3);
    }
    window.updateThemeLighting = updateThemeLighting;

    function clearModel() {
      const swFallback = document.getElementById('sw-preview-fallback');
      if (swFallback) swFallback.style.display = 'none';
      const swImg = document.getElementById('sw-preview-img');
      if (swImg) swImg.removeAttribute('src');
      if (window.CadAnalysis && typeof window.CadAnalysis.resetAnalysisState === 'function') {
        window.CadAnalysis.resetAnalysisState();
      }
      if (window.WorkbenchUI && typeof window.WorkbenchUI.toggleBoundingBox === 'function') {
        window.WorkbenchUI.toggleBoundingBox(false);
      }
      if (typeof closeColorPickerPopover === 'function') closeColorPickerPopover();
      if (contactShadowMesh) {
        scene.remove(contactShadowMesh);
        if (contactShadowMesh.geometry) contactShadowMesh.geometry.dispose();
        contactShadowMesh = null;
      }
      disposeRealViewFloor();
      if (typeof deselectFace === 'function') deselectFace();
      if (typeof deselectBody === 'function') deselectBody();
      if (faceHighlightMesh) {
        scene.remove(faceHighlightMesh);
        if (faceHighlightMesh.geometry) faceHighlightMesh.geometry.dispose();
        if (faceHighlightMesh.material) faceHighlightMesh.material.dispose();
        faceHighlightMesh = null;
      }
      if (typeof hideIsolateBanner === 'function') hideIsolateBanner();
      modelBodies.forEach(b => {
        if (b.material) b.material.dispose();
        if (b.edgesMat) b.edgesMat.dispose();
      });
      modelBodies = [];
      window.modelBodies = modelBodies;
      isolatedBodyId = null;
      selectedBodyForProps = -1;
      const treeContainer = document.getElementById('tree-content');
      if (treeContainer) treeContainer.innerHTML = '';
      const treeCount = document.getElementById('tree-body-count');
      if (treeCount) treeCount.innerText = '0 Bodies';
      const bodySelect = document.getElementById('props-body-select');
      if (bodySelect) bodySelect.innerHTML = '';
      const bodyRow = document.getElementById('props-body-row');
      if (bodyRow) bodyRow.style.display = 'none';

      modelPhysicalProps = null;
      evaluateAutoSsao(0);
      if (typeof togglePropsModal === 'function') togglePropsModal(false);
      modelEdgeFeatures = [];
      modelCadVertices = [];
      selectedCadEntities = [];
      currentHoverTarget = null;
      if (typeof clearMeasurement === 'function') clearMeasurement(true);
      const dimEl = document.getElementById('badge-dim');
      if (dimEl) dimEl.style.display = 'none';

      while (modelGroup.children.length > 0) {
        const obj = modelGroup.children[0];
        obj.traverse((child) => {
          if (child.geometry) child.geometry.dispose();
          if (child.material) {
            if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
            else child.material.dispose();
          }
        });
        modelGroup.remove(obj);
      }
      if (gridHelper) {
        scene.remove(gridHelper);
        gridHelper = null;
      }
      if (isSectionActive) {
        toggleSectionView(false);
      } else {
        sectionStencilGroup.clear();
        sectionCapMesh = null;
        sectionPlaneHelperMesh = null;
      }
      if (typeof resetExplodedView === 'function') resetExplodedView();
      if (typeof renderer !== 'undefined' && renderer) {
        if (renderer.renderLists) renderer.renderLists.dispose();
        if (renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
      }
      requestRender(2);
    }
    window.clearModel = clearModel;

    // =============================================================

// 2. Interaction Handlers, Pointer Events, Camera Pivot & Hotkeys
      if (typeof initSnapshotSystem === 'function') initSnapshotSystem();

      function showToast(msg) {
        if (typeof window.onToastMessage === 'function') window.onToastMessage(msg);
        const toast = document.getElementById('toast-notify');
        if (!toast) return;
        toast.innerText = msg;
        toast.style.display = 'block';
        toast.style.opacity = '1';
        if (window._toastTimer) clearTimeout(window._toastTimer);
        window._toastTimer = setTimeout(() => {
          toast.style.display = 'none';
        }, 3500);
      }
      window.showToast = showToast;

      // Double-Click on 3D Model to Pivot & Center View
      const container = document.getElementById('canvas-container');
      const raycaster = new THREE.Raycaster();
      const mouse = new THREE.Vector2();

      // Pointer interactions for measurement & vertex snapping & 3D section gizmo
      let pointerDownPos = { x: 0, y: 0 };

      container.addEventListener('pointerdown', (e) => {
        pointerDownPos = { x: e.clientX, y: e.clientY };

        // 3D Section Manipulator Gizmo Grab
        if (isSectionActive && sectionGizmoMesh && sectionGizmoMesh.visible && e.button === 0) {
          getViewportMouseNDC(e.clientX, e.clientY, mouse);
          raycaster.setFromCamera(mouse, camera);
          const intersects = raycaster.intersectObjects(sectionGizmoMesh.children, true);
          if (intersects.length > 0) {
            isDraggingSectionGizmo = true;
            controls.enabled = false;
            highlightSectionGizmo(true);
            if (typeof updateSectionDragHudPill === 'function') updateSectionDragHudPill();
            container.style.cursor = 'ew-resize';
            requestRender(2);
            return;
          }
        }
      });

      container.addEventListener('pointermove', (e) => {
        // 1. Active dragging of 3D Section Manipulator Handle
        if (isDraggingSectionGizmo) {
          getViewportMouseNDC(e.clientX, e.clientY, mouse);
          raycaster.setFromCamera(mouse, camera);
          dragSectionGizmoWithRay(raycaster);
          requestRender(2);
          return;
        }

        // 2. Hover detection on 3D Section Manipulator Handle
        if (isSectionActive && sectionGizmoMesh && sectionGizmoMesh.visible && !isMeasureActive) {
          getViewportMouseNDC(e.clientX, e.clientY, mouse);
          raycaster.setFromCamera(mouse, camera);
          const intersects = raycaster.intersectObjects(sectionGizmoMesh.children, true);
          if (intersects.length > 0) {
            highlightSectionGizmo(true);
            container.style.cursor = 'grab';
            requestRender(2);
            return;
          } else if (isSectionGizmoHovered) {
            highlightSectionGizmo(false);
            container.style.cursor = '';
            requestRender(2);
          }
        }

        if (!isMeasureActive) return;

        const tooltip = document.getElementById('measure-tooltip');
        const snap = findSnapTarget(e);

        if (snap) {
          currentHoverTarget = snap;

          if (snap.type === 'cylinder') {
            if (hoverEdgeMesh) hoverEdgeMesh.visible = false;
            snapIndicator.position.copy(snap.point);
            snapIndicator.material.color.setHex(snap.isHole ? 0x38bdf8 : 0x10b981);
            snapIndicator.visible = true;

            if (tooltip) {
              const kind = snap.isHole ? '⭕ Cylindrical Hole' : '🔵 Cylindrical Shaft';
              const depthStr = snap.depth > 0 ? ` &nbsp;|&nbsp; Depth: <span style="color:#f1f5f9; font-weight:600;">${formatDim(snap.depth)}</span>` : '';
              tooltip.innerHTML = `<span style="color:#38bdf8; font-weight:700;">${kind}:</span> <span style="color:#f1f5f9; font-weight:700;">Ø ${formatDim(snap.diameter)}</span> <span style="color:#94a3b8;">(R ${formatDim(snap.radius)})</span>${depthStr}`;
              tooltip.style.left = (e.clientX + 14) + 'px';
              tooltip.style.top = (e.clientY + 14) + 'px';
              tooltip.style.display = 'block';
            }
          } else if (snap.type === 'surface' || snap.subType === 'surface') {
            if (hoverEdgeMesh) hoverEdgeMesh.visible = false;
            snapIndicator.position.copy(snap.point);
            snapIndicator.material.color.setHex(0x38bdf8);
            snapIndicator.visible = true;

            if (tooltip) {
              const areaVal = snap.areaMm2 || 0;
              const areaStr = areaVal > 0.01 ? (currentUnit === 'mm' ? `${areaVal.toFixed(1)} mm²` : `${(areaVal / 645.16).toFixed(2)} in²`) : '';
              const areaText = areaStr ? `<span style="color:#f1f5f9; font-weight:700;">${areaStr}</span> &nbsp;|&nbsp; ` : '';
              tooltip.innerHTML = `<span style="color:#38bdf8">Planar Face:</span> ${areaText}<span style="color:#94a3b8">(${formatCoord(snap.point.x)}, ${formatCoord(snap.point.y)}, ${formatCoord(snap.point.z)})</span>`;
              tooltip.style.left = (e.clientX + 14) + 'px';
              tooltip.style.top = (e.clientY + 14) + 'px';
              tooltip.style.display = 'block';
            }
          } else if (snap.type === 'point') {
            if (hoverEdgeMesh) hoverEdgeMesh.visible = false;
            snapIndicator.position.copy(snap.point);
            const colorHex = snap.subType === 'midpoint' ? 0x38bdf8 : (snap.subType === 'center' ? 0x10b981 : 0xf59e0b);
            snapIndicator.material.color.setHex(colorHex);
            snapIndicator.visible = true;

            if (tooltip) {
              const label = snap.subType === 'midpoint' ? '⟷ Midpoint' : (snap.subType === 'center' ? '⭕ Hole Center' : '📍 Point');
              tooltip.innerHTML = `<span style="color:#38bdf8">${label}:</span> (${formatCoord(snap.point.x)}, ${formatCoord(snap.point.y)}, ${formatCoord(snap.point.z)})`;
              tooltip.style.left = (e.clientX + 14) + 'px';
              tooltip.style.top = (e.clientY + 14) + 'px';
              tooltip.style.display = 'block';
            }
          } else if (snap.type === 'line') {
            if (snapIndicator) snapIndicator.visible = false;
            updateHoverEdgeGeometry(snap.feature);

            if (tooltip) {
              tooltip.innerHTML = `<span style="color:#38bdf8">Edge:</span> ${snap.feature.length.toFixed(2)} mm`;
              tooltip.style.left = (e.clientX + 14) + 'px';
              tooltip.style.top = (e.clientY + 14) + 'px';
              tooltip.style.display = 'block';
            }
          } else if (snap.type === 'circle') {
            if (snapIndicator) snapIndicator.visible = false;
            updateHoverEdgeGeometry(snap.feature);

            if (tooltip) {
              const depthVal = snap.feature.cylinder ? snap.feature.cylinder.depth : 0;
              const depthStr = depthVal > 0 ? ` &nbsp;|&nbsp; Depth: <span style="color:#f1f5f9; font-weight:600;">${formatDim(depthVal)}</span>` : '';
              tooltip.innerHTML = `<span style="color:#38bdf8; font-weight:700;">Ø:</span> <span style="color:#f1f5f9; font-weight:700;">${formatDim(snap.feature.diameter)}</span> &nbsp;<span style="color:#94a3b8;">(R ${formatDim(snap.feature.radius)})</span>${depthStr}`;
              tooltip.style.left = (e.clientX + 14) + 'px';
              tooltip.style.top = (e.clientY + 14) + 'px';
              tooltip.style.display = 'block';
            }
          }

          if (selectedCadEntities.length === 1) {
            const origPt = getEntityOriginPoint(selectedCadEntities[0]);
            if (origPt) {
              updateRubberband(origPt, snap.point);
            }
          }
          requestRender(2);
          return;
        }

        currentHoverTarget = null;
        if (hoverEdgeMesh) hoverEdgeMesh.visible = false;
        if (snapIndicator) snapIndicator.visible = false;
        if (tooltip) tooltip.style.display = 'none';
        removeRubberband();
        requestRender(2);
      });

      container.addEventListener('pointerup', (e) => {
        if (isDraggingSectionGizmo) {
          isDraggingSectionGizmo = false;
          controls.enabled = true;
          highlightSectionGizmo(false);
          if (typeof hideSectionDragHudPill === 'function') hideSectionDragHudPill();
          container.style.cursor = '';
          requestRender(2);
          return;
        }

        const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
        if (dragDist > 6) return; // Ignore drag/rotation gestures

        // Milestone 3: Check if active face picking for Draft Analysis is engaged (TSK-05)
        if (window.CadAnalysis && typeof window.CadAnalysis.isPickingFace === 'function' && window.CadAnalysis.isPickingFace()) {
          if (e.button === 0) {
            if (window.CadAnalysis.handleFacePick(e)) {
              requestRender(2);
              return;
            }
          } else if (e.button === 2) {
            window.CadAnalysis.stopFacePicking();
            requestRender(2);
            return;
          }
        }

        if (e.button === 2) { // 2nd mouse button (Right-Click) quick clear/cancel
          if (isMeasureActive) {
            if (typeof window.clearActiveMeasurement === 'function') {
              window.clearActiveMeasurement(true);
            } else {
              clearMeasurement(false);
              showToast('Measurement cleared [C]');
            }
          } else if (selectedFaceInfo) {
            deselectFace();
          } else if (selectedBodyId !== null) {
            deselectBody();
          }
          requestRender(2);
          return;
        }

        if (e.button !== 0) return; // Only primary left click beyond here

        if (!isMeasureActive) {
          if (selectedFaceInfo) {
            deselectFace();
          }
          if (selectedBodyId !== null) {
            deselectBody();
          }
          requestRender(2);
          return;
        }

        const snap = findSnapTarget(e);
        if (!snap) return;

        handleUnifiedClick(snap);
        requestRender(2);
      });

      container.addEventListener('pointerleave', () => {
        if (hoverEdgeMesh) hoverEdgeMesh.visible = false;
        const tooltip = document.getElementById('measure-tooltip');
        if (tooltip) tooltip.style.display = 'none';
        if (snapIndicator) snapIndicator.visible = false;
        removeRubberband();
        requestRender(2);
      });

      window.addEventListener('pointerup', () => {
        if (isDraggingSectionGizmo) {
          isDraggingSectionGizmo = false;
          controls.enabled = true;
          highlightSectionGizmo(false);
          if (typeof hideSectionDragHudPill === 'function') hideSectionDragHudPill();
          container.style.cursor = '';
          requestRender(2);
        }
      });

      container.addEventListener('dblclick', (e) => {
        if (isMeasureActive) return;
        getViewportMouseNDC(e.clientX, e.clientY, mouse);

        raycaster.setFromCamera(mouse, camera);
        const intersects = raycaster.intersectObjects(modelGroup.children, true);

        if (intersects && intersects.length > 0) {
          const hit = intersects.find(i => i.object.isMesh && i.object.name !== 'solidworks_edges') || intersects[0];
          const hitPoint = hit.point;
          const delta = hitPoint.clone().sub(controls.target);
          const newCamPos = camera.position.clone().add(delta);
          tweenCamera(newCamPos, hitPoint, camera.up, 300);
        }
      });

      // Keyboard Shortcuts for Instant CAD Inspection
      window.addEventListener('keydown', (e) => {
        if (e.target && (
          e.target.tagName === 'INPUT' ||
          e.target.tagName === 'TEXTAREA' ||
          e.target.tagName === 'SELECT' ||
          e.target.isContentEditable
        )) {
          return;
        }
        const key = e.key.toLowerCase();
        if (key !== 'escape' && (e.ctrlKey || e.metaKey || e.altKey)) return;
        if (key === 'f') {
          autoFitCamera();
        } else if (key === '1') {
          document.getElementById('btn-view-iso')?.click();
        } else if (key === '2') {
          document.getElementById('btn-view-top')?.click();
        } else if (key === '3') {
          document.getElementById('btn-view-front')?.click();
        } else if (key === '4') {
          document.getElementById('btn-view-right')?.click();
        } else if (key === 'e') {
          document.getElementById('btn-edges')?.click();
        } else if (key === 'w') {
          document.getElementById('btn-wireframe')?.click();
        } else if (key === 'm') {
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('measure');
          else toggleMeasureMode();
        } else if (key === 's') {
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('section');
          else toggleSectionView();
        } else if (key === 'p') {
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('mass');
          else togglePropsModal();
        } else if (key === 't') {
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('tree');
          else toggleTreePanel();
        } else if (key === 'x') {
          toggleExplode();
        } else if (key === 'u') {
          toggleUnits();
        } else if (key === 'k') {
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('export');
          else toggleSnapshotModal();
        } else if (key === 'a') {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          if (window.WorkbenchUI) window.WorkbenchUI.toggleDrawer('analysis');
          else document.getElementById('btn-analysis')?.click();
        } else if (key === 'o') {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          toggleOrthoPersp();
        } else if (key === 'c') {
          // Guard against modifier keys: Ctrl+C (copy), Cmd+C, Alt+C must NOT trigger CAD clear
          if (e.ctrlKey || e.metaKey || e.altKey) return;

          if (isMeasureActive) {
            // TSK-09: Always clear active measurement visuals and reset point arrays
            // strictly maintaining isMeasureActive = true, crosshair cursor, and open drawer.
            if (typeof window.clearActiveMeasurement === 'function') {
              window.clearActiveMeasurement(true);
            } else if (typeof clearMeasurement === 'function') {
              clearMeasurement(false);
              if (typeof showToast === 'function') showToast('Measurement cleared [C]');
            }
          } else if (selectedFaceInfo) {
            deselectFace();
            showToast('Face deselected');
          } else if (selectedBodyId !== null) {
            deselectBody();
            showToast('Body deselected');
          }
          requestRender(2);
        } else if (key === 'escape') {
          // 0. Cancel Draft Face Picking if engaged (TSK-05)
          if (window.CadAnalysis && typeof window.CadAnalysis.isPickingFace === 'function' && window.CadAnalysis.isPickingFace()) {
            window.CadAnalysis.stopFacePicking();
            requestRender(2);
            return;
          }
          // Iron Rule #6: Strict hierarchical dismissal
          // 1. Color Picker popover dismissal
          if (activeColorPopoverBodyId !== null) {
            closeColorPickerPopover();
            return;
          }
          // 1b. Blueprint Preview Modal dismissal
          const bpModal = document.getElementById('blueprint-preview-modal');
          if (bpModal && (bpModal.classList.contains('open') || (bpModal.style.display && bpModal.style.display !== 'none'))) {
            window.BlueprintEngine?.closePreview?.();
            return;
          }
          // 2. Right Inspector Drawer dismissal
          if (window.WorkbenchUI?.isDrawerOpen && window.WorkbenchUI.isDrawerOpen()) {
            window.WorkbenchUI.closeDrawer();
            return;
          } else if (document.body.classList.contains('drawer-open') || document.getElementById('inspector-drawer')?.classList.contains('open')) {
            if (typeof window.closeDrawer === 'function') window.closeDrawer();
            return;
          }
          // 3. Isolated body reset
          if (isolatedBodyId !== null) {
            resetBodyIsolation();
            requestRender(2);
            return;
          }
          // 4. Face / Body / Measurement selection dismissal
          if (selectedFaceInfo || selectedBodyId !== null || (isMeasureActive && selectedCadEntities.length > 0)) {
            deselectFace();
            deselectBody();
            if (faceHighlightMesh) {
              scene.remove(faceHighlightMesh);
              if (faceHighlightMesh.geometry) faceHighlightMesh.geometry.dispose();
              if (faceHighlightMesh.material) faceHighlightMesh.material.dispose();
              faceHighlightMesh = null;
            }
            if (isMeasureActive) clearMeasurement(false);
            requestRender(2);
            return;
          }
          // 5. Default: Do not consume Escape; allow QuickLook host to close preview window
        } else if (key === 'r') {
          document.getElementById('btn-reset')?.click();
        } else if (key === '?' || (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
          if (typeof toggleShortcuts === 'function') {
            toggleShortcuts();
          }
        }
      });

      // =============================================================
      // Keyboard Shortcuts Bar Toggle & LocalStorage Persistence (TSK-11)
      // =============================================================
      const STORAGE_KEY_SHORTCUTS = 'quicklook_stp_shortcuts_visible';
      const hintsBar = document.getElementById('hints-bar');
      const btnToggleShortcuts = document.getElementById('btn-toggle-shortcuts');
      let isShortcutsVisible = true;
      let shortcutsHideTimeout = null;

      function setShortcutsVisibility(visible, animate = true) {
        if (!hintsBar) return;
        isShortcutsVisible = !!visible;
        if (shortcutsHideTimeout) {
          clearTimeout(shortcutsHideTimeout);
          shortcutsHideTimeout = null;
        }

        if (visible) {
          hintsBar.style.display = 'flex';
          if (animate) {
            requestAnimationFrame(() => {
              if (isShortcutsVisible) {
                hintsBar.classList.remove('hints-hidden');
              }
            });
          } else {
            hintsBar.classList.remove('hints-hidden');
          }
        } else {
          hintsBar.classList.add('hints-hidden');
          if (animate) {
            shortcutsHideTimeout = setTimeout(() => {
              if (!isShortcutsVisible) {
                hintsBar.style.display = 'none';
              }
              shortcutsHideTimeout = null;
            }, 180);
          } else {
            hintsBar.style.display = 'none';
          }
        }

        if (btnToggleShortcuts) {
          btnToggleShortcuts.classList.toggle('active', visible);
          btnToggleShortcuts.setAttribute('aria-expanded', String(visible));
        }
      }

      function toggleShortcuts() {
        const nextVisible = !isShortcutsVisible;
        try {
          localStorage.setItem(STORAGE_KEY_SHORTCUTS, String(nextVisible));
        } catch (e) {
          console.warn('[STP-Quicklook] Failed to write shortcuts preference to localStorage:', e);
        }
        setShortcutsVisibility(nextVisible, true);
        if (typeof showToast === 'function') {
          showToast(nextVisible ? 'Shortcuts bar visible' : 'Shortcuts bar hidden');
        }
      }

      // Initial state from localStorage (defaults to true for initial user discoverability)
      let initialShortcutsVisible = true;
      try {
        const savedPref = localStorage.getItem(STORAGE_KEY_SHORTCUTS);
        if (savedPref !== null) {
          initialShortcutsVisible = (savedPref === 'true');
        }
      } catch (e) {
        initialShortcutsVisible = true;
      }
      setShortcutsVisibility(initialShortcutsVisible, false);

      if (btnToggleShortcuts) {
        btnToggleShortcuts.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleShortcuts();
        });
      }

      // Expose to window for testing & integration
      window.toggleShortcuts = toggleShortcuts;
      window.setShortcutsVisibility = setShortcutsVisibility;

    function showError(msg) {
      const container = document.getElementById('error-container');
      if (container) {
        container.innerText = msg;
        container.style.display = 'block';
      }
      const spErr = document.getElementById('spinner');
      if (spErr) spErr.style.display = 'none';
      const stErr = document.getElementById('status-text');
      if (stErr) stErr.innerText = 'Failed to load model';
      notifyHost({ type: 'LOAD_ERROR', action: 'ERROR', message: msg });
      requestRender(2);
    }
    window.showError = showError;

    function hideError() {
      const errEl = document.getElementById('error-container');
      if (errEl) errEl.style.display = 'none';
      const swFallback = document.getElementById('sw-preview-fallback');
      if (swFallback) swFallback.style.display = 'none';
    }

    function notifyHost(obj) {
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(obj);
      }
    }

    function terminateAllWorkersAndTimers() {
      if (workerIdleTimer) {
        clearTimeout(workerIdleTimer);
        workerIdleTimer = null;
      }
      if (loadTimer) {
        clearInterval(loadTimer);
        loadTimer = null;
      }
      pendingFileBuffer = null;
      workerDispatchedLoadId = 0;
      stepWorkerBusy = false;
      stlWorkerBusy = false;
      solidworksWorkerBusy = false;
      meshWorkerBusy = false;
      if (currentWorker) {
        currentWorker.terminate();
        currentWorker = null;
        workerReady = false;
      }
      if (stlWorker) {
        stlWorker.terminate();
        stlWorker = null;
      }
      if (solidworksWorker) {
        solidworksWorker.terminate();
        solidworksWorker = null;
      }
      if (meshWorker) {
        meshWorker.terminate();
        meshWorker = null;
      }
    }

    function handleHostMessage(msg) {
      if (!msg) return;
      const cmd = String(msg.type || msg.action || '').toUpperCase();
      const payload = (msg.payload && typeof msg.payload === 'object') ? msg.payload : msg;

      if (cmd === 'LOAD_URL') {
        const targetUrl = payload.url || msg.url;
        const targetFileName = payload.fileName || msg.fileName || '';
        if (!targetUrl) {
          showError('Invalid LOAD_URL payload: missing url');
          return;
        }
        // Fetch raw binary directly from Virtual Host
        fetch(targetUrl)
          .then(res => {
            if (!res.ok) throw new Error('HTTP ' + res.status + ' loading CAD file');
            return res.arrayBuffer();
          })
          .then(buffer => {
            startTessellation(buffer, targetFileName);
          })
          .catch(err => {
            showError('Failed to fetch file stream: ' + err.message);
          });
      } else if (cmd === 'RESET_SCENE') {
        activeLoadId++;
        terminateAllWorkersAndTimers();
        hideError();
        clearModel();
        const sp = document.getElementById('spinner');
        if (sp) sp.style.display = 'none';
        const st = document.getElementById('status-text');
        if (st) st.innerText = 'Ready';
        requestRender(2);
      } else if (cmd === 'APP_VERSION') {
        const ver = payload.version || msg.version || '';
        if (ver) {
          window.APP_CURRENT_VERSION = String(ver);
          if (window.CadStore) {
            window.CadStore.appVersion = String(ver);
          }
          const verEl = document.getElementById('app-version-badge');
          if (verEl) verEl.innerText = 'v' + String(ver);
        }
      } else if (cmd === 'CANCEL' || cmd === 'DISPOSE') {
        activeLoadId++;
        terminateAllWorkersAndTimers();
        clearModel();
      } else if (cmd === 'RESET_VIEW') {
        document.getElementById('btn-reset')?.click();
      } else if (cmd === 'TOGGLE_WIREFRAME') {
        document.getElementById('btn-wireframe')?.click();
      }
    }
    window.handleHostMessage = handleHostMessage;

    // 5. Host IPC (WebView2 Message Handler)
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.addEventListener('message', function (e) {
        handleHostMessage(e.data);
      });
    }

// Window exports
window.camera = camera;
window.controls = controls;
window.renderer = renderer;
window.scene = scene;
window.initViewport = initViewport;
window.updateScreenSpaceAnnotations = updateScreenSpaceAnnotations;
window.startTessellation = startTessellation;
window.tweenCamera = tweenCamera;
window.computeSafeCameraDistance = computeSafeCameraDistance;
window.switchCamera = switchCamera;
window.toggleOrthoPersp = toggleOrthoPersp;
window.onResize = onResize;
window.autoFitCamera = autoFitCamera;
window.onTessellationComplete = onTessellationComplete;
window.evaluateAutoSsao = evaluateAutoSsao;
window.buildProceduralHdrEquirectData = buildProceduralHdrEquirectData;
window._getActiveLoadId = () => activeLoadId;
window._getWorkerDispatchedLoadId = () => workerDispatchedLoadId;

// Lifecycle cleanup function to prevent memory leaks on window close
window.__cleanupViewer = function() {
  terminateAllWorkersAndTimers();
  if (_drawerMutationObserver) {
    _drawerMutationObserver.disconnect();
    _drawerMutationObserver = null;
  }
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  if (typeof clearModel === 'function') {
    clearModel();
  }
  disposeSsaoResources();
  if (window.MaterialsEngine && typeof window.MaterialsEngine.disposeTriplanarMicroSurfaceCache === 'function') {
    window.MaterialsEngine.disposeTriplanarMicroSurfaceCache();
  }
  if (_matcapDisplayMaterial) {
    _matcapDisplayMaterial.dispose();
    _matcapDisplayMaterial = null;
  }
  if (typeof _matcapDataTexture !== 'undefined' && _matcapDataTexture) {
    _matcapDataTexture.dispose();
    _matcapDataTexture = null;
  }
  if (_zebraDisplayMaterial) {
    _zebraDisplayMaterial.dispose();
    _zebraDisplayMaterial = null;
  }
  if (_hlrDisplayMaterial) {
    _hlrDisplayMaterial.dispose();
    _hlrDisplayMaterial = null;
  }
  if (typeof studioEnvTexture !== 'undefined' && studioEnvTexture) {
    studioEnvTexture.dispose();
    studioEnvTexture = null;
  }
  Object.keys(realViewEnvCache).forEach(k => {
    const tex = realViewEnvCache[k];
    if (tex && typeof tex.dispose === 'function') tex.dispose();
    delete realViewEnvCache[k];
  });
  realViewEnvTexture = null;
  if (typeof realViewBackdropTex !== 'undefined' && realViewBackdropTex) {
    realViewBackdropTex.dispose();
    realViewBackdropTex = null;
  }
  if (typeof scene !== 'undefined' && scene) {
    scene.environment = null;
  }
  if (typeof controls !== 'undefined' && controls && typeof controls.dispose === 'function') {
    controls.dispose();
  }
  if (typeof renderer !== 'undefined' && renderer) {
    if (renderer.renderLists) renderer.renderLists.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
};

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initViewport);
} else {
  initViewport();
}
