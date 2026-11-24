/**
 * QuickLook CAD Studio - Interactive 3D ViewCube & NavCube Engine (v3.0.0)
 * Top-Right 3D navigation cube synchronized with main viewport camera.
 * 26 Interactive Hitboxes (6 Faces, 12 Edges at 45°, 8 Isometric Corners)
 * Single-WebGL-Context Architecture: 3D Three.js scene graph for exact 26-hitbox raycasting
 * paired with zero-VRAM hardware-accelerated 2D affine canvas projection.
 */
(function () {
  'use strict';

  let cubeScene, cubeCamera, cubeMesh;
  let cubeCanvas, cubeContainer, cubeCtx2d;
  let raycaster, mouse;
  let isViewCubeInitialized = false;
  let hitboxMeshes = [];
  let currentlyHoveredHitbox = null;
  let faceTexturesNormal = [];
  let faceTexturesHover = [];

  const FACE_NAMES = ['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK'];
  const FACE_COLORS = {
    normal: '#181C24',
    text: '#94A3B8',
    hover: '#EA580C',
    hoverText: '#FFFFFF',
    border: 'rgba(148, 163, 184, 0.24)'
  };

  // Space-Filling Hitbox Dimensions (L = 1.6)
  const L = 1.6;
  const H = L / 2; // 0.8
  const b = 0.22;  // Edge & Corner thickness
  const wf = L - 2 * b; // 1.16 Face core width
  const c = H - b / 2;  // 0.69 Center offset

  // 26 Orientation Definitions (zero unused quaternion arrays)
  const ORIENTATIONS = {
    // 6 Faces
    RIGHT: { id: 'RIGHT', cat: 'face', faceIdx: 0, size: [b, wf, wf], pos: [c, 0, 0], dir: [1, 0, 0], up: [0, 1, 0] },
    LEFT: { id: 'LEFT', cat: 'face', faceIdx: 1, size: [b, wf, wf], pos: [-c, 0, 0], dir: [-1, 0, 0], up: [0, 1, 0] },
    TOP: { id: 'TOP', cat: 'face', faceIdx: 2, size: [wf, b, wf], pos: [0, c, 0], dir: [0, 1, 0], up: [0, 1, 0] },
    BOTTOM: { id: 'BOTTOM', cat: 'face', faceIdx: 3, size: [wf, b, wf], pos: [0, -c, 0], dir: [0, -1, 0], up: [0, 1, 0] },
    FRONT: { id: 'FRONT', cat: 'face', faceIdx: 4, size: [wf, wf, b], pos: [0, 0, c], dir: [0, 0, 1], up: [0, 1, 0] },
    BACK: { id: 'BACK', cat: 'face', faceIdx: 5, size: [wf, wf, b], pos: [0, 0, -c], dir: [0, 0, -1], up: [0, 1, 0] },

    // 12 Edges (Top Ring, Bottom Ring, Vertical Ring)
    TOP_FRONT: { id: 'TOP_FRONT', cat: 'edge', size: [wf, b, b], pos: [0, c, c], dir: [0, 1, 1], up: [0, 1, 0] },
    TOP_BACK: { id: 'TOP_BACK', cat: 'edge', size: [wf, b, b], pos: [0, c, -c], dir: [0, 1, -1], up: [0, 1, 0] },
    TOP_RIGHT: { id: 'TOP_RIGHT', cat: 'edge', size: [b, b, wf], pos: [c, c, 0], dir: [1, 1, 0], up: [0, 1, 0] },
    TOP_LEFT: { id: 'TOP_LEFT', cat: 'edge', size: [b, b, wf], pos: [-c, c, 0], dir: [-1, 1, 0], up: [0, 1, 0] },

    BOTTOM_FRONT: { id: 'BOTTOM_FRONT', cat: 'edge', size: [wf, b, b], pos: [0, -c, c], dir: [0, -1, 1], up: [0, 1, 0] },
    BOTTOM_BACK: { id: 'BOTTOM_BACK', cat: 'edge', size: [wf, b, b], pos: [0, -c, -c], dir: [0, -1, -1], up: [0, 1, 0] },
    BOTTOM_RIGHT: { id: 'BOTTOM_RIGHT', cat: 'edge', size: [b, b, wf], pos: [c, -c, 0], dir: [1, -1, 0], up: [0, 1, 0] },
    BOTTOM_LEFT: { id: 'BOTTOM_LEFT', cat: 'edge', size: [b, b, wf], pos: [-c, -c, 0], dir: [-1, -1, 0], up: [0, 1, 0] },

    FRONT_RIGHT: { id: 'FRONT_RIGHT', cat: 'edge', size: [b, wf, b], pos: [c, 0, c], dir: [1, 0, 1], up: [0, 1, 0] },
    FRONT_LEFT: { id: 'FRONT_LEFT', cat: 'edge', size: [b, wf, b], pos: [-c, 0, c], dir: [-1, 0, 1], up: [0, 1, 0] },
    BACK_RIGHT: { id: 'BACK_RIGHT', cat: 'edge', size: [b, wf, b], pos: [c, 0, -c], dir: [1, 0, -1], up: [0, 1, 0] },
    BACK_LEFT: { id: 'BACK_LEFT', cat: 'edge', size: [b, wf, b], pos: [-c, 0, -c], dir: [-1, 0, -1], up: [0, 1, 0] },

    // 8 Isometric Corners
    TOP_FRONT_RIGHT: { id: 'TOP_FRONT_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, c, c], dir: [1, 1, 1], up: [0, 1, 0] },
    TOP_FRONT_LEFT: { id: 'TOP_FRONT_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, c, c], dir: [-1, 1, 1], up: [0, 1, 0] },
    TOP_BACK_RIGHT: { id: 'TOP_BACK_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, c, -c], dir: [1, 1, -1], up: [0, 1, 0] },
    TOP_BACK_LEFT: { id: 'TOP_BACK_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, c, -c], dir: [-1, 1, -1], up: [0, 1, 0] },

    BOTTOM_FRONT_RIGHT: { id: 'BOTTOM_FRONT_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, -c, c], dir: [1, -1, 1], up: [0, 1, 0] },
    BOTTOM_FRONT_LEFT: { id: 'BOTTOM_FRONT_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, -c, c], dir: [-1, -1, 1], up: [0, 1, 0] },
    BOTTOM_BACK_RIGHT: { id: 'BOTTOM_BACK_RIGHT', cat: 'corner', size: [b, b, b], pos: [c, -c, -c], dir: [1, -1, -1], up: [0, 1, 0] },
    BOTTOM_BACK_LEFT: { id: 'BOTTOM_BACK_LEFT', cat: 'corner', size: [b, b, b], pos: [-c, -c, -c], dir: [-1, -1, -1], up: [0, 1, 0] }
  };

  // Alias ISO to Home
  ORIENTATIONS.ISO = ORIENTATIONS.TOP_FRONT_RIGHT;

  // 6 Cube Face Quads (origin top-left, uVec top-right, vVec bottom-left in texture space)
  const CUBE_FACE_QUADS = [
    // 0: RIGHT (+X)
    { faceIdx: 0, normal: [1, 0, 0], corners: [[H, H, H], [H, H, -H], [H, -H, -H], [H, -H, H]] },
    // 1: LEFT (-X)
    { faceIdx: 1, normal: [-1, 0, 0], corners: [[-H, H, -H], [-H, H, H], [-H, -H, H], [-H, -H, -H]] },
    // 2: TOP (+Y)
    { faceIdx: 2, normal: [0, 1, 0], corners: [[-H, H, -H], [H, H, -H], [H, H, H], [-H, H, H]] },
    // 3: BOTTOM (-Y)
    { faceIdx: 3, normal: [0, -1, 0], corners: [[-H, -H, H], [H, -H, H], [H, -H, -H], [-H, -H, -H]] },
    // 4: FRONT (+Z)
    { faceIdx: 4, normal: [0, 0, 1], corners: [[-H, H, H], [H, H, H], [H, -H, H], [-H, -H, H]] },
    // 5: BACK (-Z)
    { faceIdx: 5, normal: [0, 0, -1], corners: [[H, H, -H], [-H, H, -H], [-H, -H, -H], [H, -H, -H]] }
  ];

  function createFaceTexture(label, isHovered = false) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    if (ctx) {
      // Background fill
      ctx.fillStyle = isHovered ? FACE_COLORS.hover : FACE_COLORS.normal;
      ctx.fillRect(0, 0, 256, 256);

      // Border
      ctx.strokeStyle = isHovered ? '#F97316' : FACE_COLORS.border;
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, 248, 248);

      // Inner chamfer delineation lines (b / L = 0.22 / 1.6 ~= 35px)
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2;
      ctx.strokeRect(35, 35, 186, 186);

      // Corner markers
      ctx.fillStyle = isHovered ? '#FFFFFF' : 'rgba(249, 115, 22, 0.72)';
      ctx.fillRect(8, 8, 12, 12);
      ctx.fillRect(236, 8, 12, 12);
      ctx.fillRect(8, 236, 12, 12);
      ctx.fillRect(236, 236, 12, 12);

      // Typography
      ctx.fillStyle = isHovered ? FACE_COLORS.hoverText : FACE_COLORS.text;
      ctx.font = 'bold 44px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 128, 128);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 4;
    return texture;
  }

  function initViewCube() {
    cubeContainer = document.getElementById('viewcube-container');
    cubeCanvas = document.getElementById('viewcube-canvas');
    if (!cubeContainer || !cubeCanvas) return;

    cubeScene = new THREE.Scene();
    cubeCamera = new THREE.OrthographicCamera(-1.4, 1.4, 1.4, -1.4, 0.1, 50);
    cubeCamera.position.set(0, 0, 4);

    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    cubeCanvas.width = Math.round(110 * dpr);
    cubeCanvas.height = Math.round(110 * dpr);
    if (cubeCanvas.style) {
      cubeCanvas.style.width = '110px';
      cubeCanvas.style.height = '110px';
    }
    cubeCtx2d = (typeof cubeCanvas.getContext === 'function') ? cubeCanvas.getContext('2d') : null;

    // Pre-create & cache normal and hovered face textures
    faceTexturesNormal = FACE_NAMES.map(name => createFaceTexture(name, false));
    faceTexturesHover = FACE_NAMES.map(name => createFaceTexture(name, true));

    // Base Textured Box Geometry (unlit MeshBasicMaterial — zero dead lights in cubeScene)
    const materials = FACE_NAMES.map((name, idx) => new THREE.MeshBasicMaterial({
      map: faceTexturesNormal[idx],
      transparent: true,
      opacity: 0.95
    }));

    const geom = new THREE.BoxGeometry(1.6, 1.6, 1.6);
    cubeMesh = new THREE.Mesh(geom, materials);
    cubeScene.add(cubeMesh);

    // Outline Edges
    const edgesGeom = new THREE.EdgesGeometry(geom);
    const edgesMat = new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.75 });
    cubeMesh.add(new THREE.LineSegments(edgesGeom, edgesMat));

    // Construct 26 Space-Filling Hitbox Meshes
    hitboxMeshes.length = 0;
    const hitboxGroup = new THREE.Group();
    cubeScene.add(hitboxGroup);

    Object.entries(ORIENTATIONS).forEach(([id, def]) => {
      if (id === 'ISO') return;
      const hbGeom = new THREE.BoxGeometry(...def.size);
      const hbMat = new THREE.MeshBasicMaterial({
        color: def.cat === 'corner' ? 0xF97316 : 0xEA580C,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1.0,
        polygonOffsetUnits: -4.0
      });
      const mesh = new THREE.Mesh(hbGeom, hbMat);
      mesh.position.set(...def.pos);
      mesh.name = 'hitbox_' + id;
      mesh.userData = { id, def, orientation: id };
      hitboxGroup.add(mesh);
      hitboxMeshes.push(mesh);
    });
    cubeScene.updateMatrixWorld(true);

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();

    setupInteractions();
    isViewCubeInitialized = true;
    updateViewCube();
  }

  function setupInteractions() {
    if (!cubeCanvas) return;

    cubeCanvas.addEventListener('pointermove', (e) => {
      const rect = cubeCanvas.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(mouse, cubeCamera);
      const intersects = raycaster.intersectObjects(hitboxMeshes);

      if (intersects.length > 0) {
        const hit = intersects[0].object;
        if (currentlyHoveredHitbox !== hit) {
          resetHoverMaterial();
          currentlyHoveredHitbox = hit;
          const def = hit.userData.def;
          if (def.cat === 'corner') {
            hit.material.opacity = 0.85;
            hit.material.color.setHex(0xF97316);
          } else if (def.cat === 'edge') {
            hit.material.opacity = 0.75;
            hit.material.color.setHex(0xEA580C);
          } else if (def.cat === 'face') {
            hit.material.opacity = 0.40;
            const fIdx = def.faceIdx;
            if (cubeMesh && cubeMesh.material && cubeMesh.material[fIdx] && faceTexturesHover[fIdx]) {
              cubeMesh.material[fIdx].map = faceTexturesHover[fIdx];
              cubeMesh.material[fIdx].needsUpdate = true;
            }
          }
          updateViewCube();
        }
        cubeCanvas.style.cursor = 'pointer';
      } else {
        if (currentlyHoveredHitbox) {
          resetHoverMaterial();
          updateViewCube();
        }
        cubeCanvas.style.cursor = 'default';
      }
    });

    cubeCanvas.addEventListener('pointerleave', () => {
      if (currentlyHoveredHitbox) {
        resetHoverMaterial();
        updateViewCube();
      }
      cubeCanvas.style.cursor = 'default';
    });

    cubeCanvas.addEventListener('click', (e) => {
      const rect = cubeCanvas.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(mouse, cubeCamera);
      const intersects = raycaster.intersectObjects(hitboxMeshes);

      if (intersects.length > 0) {
        const hitId = intersects[0].object.userData.id;
        rotateMainCameraToFace(hitId);
      }
    });

    document.getElementById('vc-btn-home')?.addEventListener('click', () => {
      rotateMainCameraToFace('TOP_FRONT_RIGHT');
    });

    document.getElementById('vc-btn-persp')?.addEventListener('click', () => {
      toggleOrthoPersp();
    });
  }

  function resetHoverMaterial() {
    if (currentlyHoveredHitbox) {
      currentlyHoveredHitbox.material.opacity = 0.0;
      if (currentlyHoveredHitbox.userData && currentlyHoveredHitbox.userData.def && currentlyHoveredHitbox.userData.def.cat === 'face') {
        const fIdx = currentlyHoveredHitbox.userData.def.faceIdx;
        if (cubeMesh && cubeMesh.material && cubeMesh.material[fIdx] && faceTexturesNormal[fIdx]) {
          cubeMesh.material[fIdx].map = faceTexturesNormal[fIdx];
          cubeMesh.material[fIdx].needsUpdate = true;
        }
      }
      currentlyHoveredHitbox = null;
    }
  }

  function rotateMainCameraToFace(orientationKey) {
    if (!window.camera || !window.controls) return;
    const key = String(orientationKey).toUpperCase();
    const orient = ORIENTATIONS[key] || ORIENTATIONS.ISO;

    const center = window.controls.target.clone();
    let dist = 100;
    if (window.modelGroup && window.modelGroup.children.length > 0) {
      const box = new THREE.Box3().setFromObject(window.modelGroup);
      if (!box.isEmpty()) {
        if (typeof window.computeSafeCameraDistance === 'function') {
          dist = window.computeSafeCameraDistance(box, 1.25);
        } else {
          const sz = box.getSize(new THREE.Vector3());
          dist = Math.max(sz.x, sz.y, sz.z) * 1.8;
        }
      }
    } else if (typeof window.currentModelDistance === 'number' && window.currentModelDistance > 0) {
      dist = window.currentModelDistance;
    }

    const dir = new THREE.Vector3(...orient.dir).normalize();
    const targetPos = center.clone().addScaledVector(dir, dist);
    const targetUp = new THREE.Vector3(...orient.up).normalize();

    if (typeof window.tweenCamera === 'function') {
      window.tweenCamera(targetPos, center, targetUp, 450);
    } else {
      window.camera.position.copy(targetPos);
      window.camera.up.copy(targetUp);
      window.controls.target.copy(center);
      window.controls.update();
    }
  }

  function toggleOrthoPersp() {
    if (typeof window.switchCamera === 'function') {
      window.switchCamera();
      return;
    }
    if (typeof window.toggleOrthoPersp === 'function' && window.toggleOrthoPersp !== toggleOrthoPersp) {
      window.toggleOrthoPersp();
      return;
    }
    const btn = document.getElementById('vc-btn-persp');
    if (!btn || !window.camera) return;
    const isPersp = window.camera.isPerspectiveCamera;
    if (btn) {
      btn.innerText = isPersp ? 'Persp' : 'Ortho';
      if (isPersp) {
        btn.classList.remove('active');
        btn.title = 'Switch to Orthographic Camera [O]';
      } else {
        btn.classList.add('active');
        btn.title = 'Switch to Perspective Camera [O]';
      }
    }
    if (typeof window.showToast === 'function') {
      window.showToast(isPersp ? 'Switched to Perspective Camera' : 'Switched to Orthographic Camera');
    }
  }

  // Reusable projection vectors for zero-allocation 2D canvas rendering
  const _tmpVec = typeof THREE !== 'undefined' ? new THREE.Vector3() : null;
  const _tmpNormal = typeof THREE !== 'undefined' ? new THREE.Vector3() : null;

  function projectToCubeCanvas(x, y, z, w, h) {
    _tmpVec.set(x, y, z).project(cubeCamera);
    return {
      x: (_tmpVec.x * 0.5 + 0.5) * w,
      y: (-_tmpVec.y * 0.5 + 0.5) * h,
      z: _tmpVec.z
    };
  }

  function renderViewCube2D() {
    if (!cubeCtx2d || !cubeCanvas || !cubeCamera) return;
    const w = cubeCanvas.width || 110;
    const h = cubeCanvas.height || 110;
    const ctx = cubeCtx2d;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const viewDir = new THREE.Vector3(0, 0, 1).applyQuaternion(cubeCamera.quaternion);
    const visibleFaces = [];

    for (let i = 0; i < CUBE_FACE_QUADS.length; i++) {
      const fq = CUBE_FACE_QUADS[i];
      _tmpNormal.set(fq.normal[0], fq.normal[1], fq.normal[2]);
      const facing = _tmpNormal.dot(viewDir);
      if (facing <= 1e-4) continue;
      const p0 = projectToCubeCanvas(fq.corners[0][0], fq.corners[0][1], fq.corners[0][2], w, h);
      const p1 = projectToCubeCanvas(fq.corners[1][0], fq.corners[1][1], fq.corners[1][2], w, h);
      const p2 = projectToCubeCanvas(fq.corners[2][0], fq.corners[2][1], fq.corners[2][2], w, h);
      const p3 = projectToCubeCanvas(fq.corners[3][0], fq.corners[3][1], fq.corners[3][2], w, h);
      const depth = (p0.z + p1.z + p2.z + p3.z) * 0.25;
      visibleFaces.push({ fq, facing, depth, pts: [p0, p1, p2, p3] });
    }

    // Painter's algorithm: back-to-front by NDC depth
    visibleFaces.sort((a, b) => b.depth - a.depth);

    const hoveredDef = (currentlyHoveredHitbox && currentlyHoveredHitbox.userData)
      ? currentlyHoveredHitbox.userData.def
      : null;

    for (let i = 0; i < visibleFaces.length; i++) {
      const vf = visibleFaces[i];
      const fIdx = vf.fq.faceIdx;
      const isFaceHovered = Boolean(hoveredDef && hoveredDef.cat === 'face' && hoveredDef.faceIdx === fIdx);
      const tex = isFaceHovered ? faceTexturesHover[fIdx] : faceTexturesNormal[fIdx];
      const img = tex && tex.image;
      const [p0, p1, , p3] = vf.pts;

      if (img && typeof ctx.drawImage === 'function' && typeof ctx.setTransform === 'function') {
        const ux = (p1.x - p0.x) / 256;
        const uy = (p1.y - p0.y) / 256;
        const vx = (p3.x - p0.x) / 256;
        const vy = (p3.y - p0.y) / 256;
        ctx.save();
        ctx.setTransform(ux, uy, vx, vy, p0.x, p0.y);
        ctx.globalAlpha = 0.95;
        ctx.drawImage(img, 0, 0, 256, 256);
        ctx.restore();
      }

      // Crisp edge outline
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.moveTo(vf.pts[0].x, vf.pts[0].y);
      ctx.lineTo(vf.pts[1].x, vf.pts[1].y);
      ctx.lineTo(vf.pts[2].x, vf.pts[2].y);
      ctx.lineTo(vf.pts[3].x, vf.pts[3].y);
      ctx.closePath();
      ctx.strokeStyle = isFaceHovered ? '#F97316' : 'rgba(148, 163, 184, 0.48)';
      ctx.lineWidth = Math.max(1.2, (w / 110) * 1.3);
      ctx.stroke();
    }

    // Highlight hovered edge or corner hitbox in 2D
    if (hoveredDef && (hoveredDef.cat === 'edge' || hoveredDef.cat === 'corner')) {
      const centerPt = projectToCubeCanvas(hoveredDef.pos[0], hoveredDef.pos[1], hoveredDef.pos[2], w, h);
      const radius = (hoveredDef.cat === 'corner' ? 8 : 10) * (w / 110);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.arc(centerPt.x, centerPt.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = hoveredDef.cat === 'corner' ? 'rgba(249, 115, 22, 0.88)' : 'rgba(234, 88, 12, 0.78)';
      ctx.fill();
    }
  }

  function updateViewCube() {
    if (!isViewCubeInitialized || !window.camera || !window.controls || !cubeMesh) return;

    // Pure quaternion orientation sync - gimbal lock free, zero NaN at poles
    cubeCamera.position.set(0, 0, 3.5).applyQuaternion(window.camera.quaternion);
    cubeCamera.quaternion.copy(window.camera.quaternion);
    cubeCamera.updateMatrixWorld(true);
    cubeCamera.updateProjectionMatrix();

    renderViewCube2D();
  }

  window.ViewCube = {
    init: initViewCube,
    update: updateViewCube,
    rotateToFace: rotateMainCameraToFace,
    rotateToOrientation: rotateMainCameraToFace,
    orientations: ORIENTATIONS,
    get hitboxes() { return hitboxMeshes; },
    get hitboxMeshes() { return hitboxMeshes; },
    toggleOrthoPersp: toggleOrthoPersp
  };

  window.initViewCube = initViewCube;
  window.updateViewCube = updateViewCube;
  window.rotateMainCameraToFace = rotateMainCameraToFace;
  window.toggleOrthoPersp = window.toggleOrthoPersp || toggleOrthoPersp;
})();
