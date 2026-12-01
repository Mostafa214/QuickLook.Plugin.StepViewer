/**
 * QuickLook CAD Studio v4 - B-Rep Assembly Tree & Multi-Body Hierarchy Engine (ES module)
 *
 * Wave 3 fixes:
 * - NEVER shares live body `posAttr` on disposable highlight geometries: copies ONLY the
 *   highlighted face's triangle subset into a dedicated Float32Array BufferAttribute so
 *   hover-out `.dispose()` can NEVER delete live body GPU VBOs!
 * - Converts linear -> sRGB on tree color swatches via `.clone().convertLinearToSRGB()`.
 * - Syncs CadAnalysis original material on Ghost toggle.
 * - Syncs sub-assembly eye icons whenever any child body visibility changes.
 * - Zero legacy cyan accents, zero raw OS emojis.
 */

import * as THREE from 'three';
import { cadStore, formatArea } from '../core/cadStore.js';
import { escapeHtml } from '../core/sanitize.js';

const TREE_ICONS = Object.freeze({
  eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  hideOthers: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>',
  ghost: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="12" height="12" rx="1.5" stroke-dasharray="3 2"/></svg>',
  isolate: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>'
});

/**
 * Convert a THREE.Color (linear working space) to an sRGB '#rrggbb' hex string for CSS swatches.
 * @param {any} b
 * @returns {string}
 */
export function getBodySwatchHex(b) {
  const mats = [];
  if (b?.mesh?.material) {
    if (Array.isArray(b.mesh.material)) mats.push(...b.mesh.material);
    else mats.push(b.mesh.material);
  } else if (b?.material) {
    if (Array.isArray(b.material)) mats.push(...b.material);
    else mats.push(b.material);
  }

  for (const mat of mats) {
    if (mat?.color && typeof mat.color.clone === 'function') {
      const cloned = mat.color.clone();
      if (typeof cloned.convertLinearToSRGB === 'function') {
        cloned.convertLinearToSRGB();
      }
      if (typeof cloned.getHexString === 'function') {
        return '#' + cloned.getHexString(THREE.LinearSRGBColorSpace);
      }
    }
  }
  if (b?.data && Array.isArray(b.data.color) && b.data.color.length >= 3) {
    const r = Math.max(0, Math.min(255, Math.round(b.data.color[0] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(b.data.color[1] * 255)));
    const bl = Math.max(0, Math.min(255, Math.round(b.data.color[2] * 255)));
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
  }
  return '#b8c0cc';
}

/**
 * Iterate all triangles belonging to a B-Rep face.
 * @param {{ triangles?: number[], first?: number, last?: number }} face
 * @param {THREE.BufferAttribute | THREE.InterleavedBufferAttribute} posAttr
 * @param {THREE.BufferAttribute | null} idxAttr
 * @param {(i0: number, i1: number, i2: number) => void} callback
 */
function forEachFaceTriangle(face, posAttr, idxAttr, callback) {
  const numTris = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (face.triangles && face.triangles.length > 0) {
    for (let k = 0; k < face.triangles.length; k++) {
      const t = face.triangles[k];
      if (t < 0 || t >= numTris) continue;
      const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
      callback(i0, i1, i2);
    }
  } else {
    const first = face.first ?? 0;
    const last = face.last ?? -1;
    for (let t2 = first; t2 <= last && t2 < numTris; t2++) {
      const j0 = idxAttr ? idxAttr.getX(t2 * 3) : t2 * 3;
      const j1 = idxAttr ? idxAttr.getX(t2 * 3 + 1) : t2 * 3 + 1;
      const j2 = idxAttr ? idxAttr.getX(t2 * 3 + 2) : t2 * 3 + 2;
      callback(j0, j1, j2);
    }
  }
}

/**
 * Create a face highlight group with its OWN copied Float32Array vertex buffers
 * (NEVER aliases the source mesh's live `posAttr`!).
 * @param {any} body
 * @param {any} face
 * @param {boolean} isPersistent
 * @returns {THREE.Group | null}
 */
export function buildFaceHighlightGroupFromBody(body, face, isPersistent) {
  if (!body?.mesh?.geometry || !face) return null;
  const fullGeom = body.mesh.geometry;
  const posAttr = fullGeom.attributes && fullGeom.attributes.position;
  const idxAttr = fullGeom.index || null;
  if (!posAttr) return null;

  /** @type {number[]} */
  const triCoords = [];
  /** @type {Map<string, { a: number, b: number, count: number }>} */
  const edgeMap = new Map();

  const addFaceEdge = (/** @type {number} */ v0, /** @type {number} */ v1) => {
    const min = v0 < v1 ? v0 : v1;
    const max = v0 < v1 ? v1 : v0;
    const key = `${min}_${max}`;
    const entry = edgeMap.get(key);
    if (entry) entry.count++;
    else edgeMap.set(key, { a: min, b: max, count: 1 });
  };

  forEachFaceTriangle(face, posAttr, idxAttr, (i0, i1, i2) => {
    triCoords.push(
      posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0),
      posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1),
      posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2)
    );
    addFaceEdge(i0, i1);
    addFaceEdge(i1, i2);
    addFaceEdge(i2, i0);
  });

  if (triCoords.length === 0) return null;

  const group = new THREE.Group();
  group.name = isPersistent ? 'selected_face_highlight' : 'preview_face_highlight';

  // Dedicated copied position buffer (completely decoupled from body.mesh.geometry.attributes.position!)
  const hGeom = new THREE.BufferGeometry();
  hGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triCoords), 3));

  const fillColor = isPersistent ? 0xf97316 : 0xfb923c;
  const fillMat = new THREE.MeshBasicMaterial({
    color: fillColor,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: isPersistent ? 0.55 : 0.38,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });
  const faceMesh = new THREE.Mesh(hGeom, fillMat);
  faceMesh.renderOrder = 998;
  group.add(faceMesh);

  /** @type {number[]} */
  const boundaryCoords = [];
  edgeMap.forEach((edge) => {
    if (edge.count === 1) {
      boundaryCoords.push(
        posAttr.getX(edge.a), posAttr.getY(edge.a), posAttr.getZ(edge.a),
        posAttr.getX(edge.b), posAttr.getY(edge.b), posAttr.getZ(edge.b)
      );
    }
  });

  if (boundaryCoords.length > 0) {
    const edgeGeom = new THREE.BufferGeometry();
    edgeGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(boundaryCoords), 3));

    const edgeMat = new THREE.LineBasicMaterial({
      color: 0xea580c,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
      depthWrite: false
    });
    const edgeLines = new THREE.LineSegments(edgeGeom, edgeMat);
    edgeLines.renderOrder = 999;
    group.add(edgeLines);

    const ghostMat = new THREE.LineBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.28,
      depthTest: false
    });
    const ghostLines = new THREE.LineSegments(edgeGeom, ghostMat);
    ghostLines.renderOrder = 997;
    group.add(ghostLines);
  }

  body.mesh.updateWorldMatrix?.(true, false);
  group.matrix.copy(body.mesh.matrixWorld);
  if (body.mesh.isInstancedMesh && typeof body.instanceId === 'number' && typeof body.mesh.getMatrixAt === 'function') {
    const instMat = new THREE.Matrix4();
    body.mesh.getMatrixAt(body.instanceId, instMat);
    group.matrix.multiply(instMat);
  }
  group.matrixAutoUpdate = false;

  return group;
}

/**
 * Create the v4 Assembly Tree controller.
 * @param {Record<string, any>} [deps]
 */
export function createAssemblyTree(deps = {}) {
  const store = deps.store || cadStore;

  function toast(/** @type {string} */ msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  /** @param {string} reason @param {boolean} [updateShadows=true] */
  function requestTreeRender(reason, updateShadows = true) {
    if (typeof deps.requestRender === 'function') deps.requestRender(3);
    store.emit('renderRequested', { reason, frames: 3, updateShadows });
  }

  function getBodies() {
    const list = deps.getModelBodies?.() || store.get('modelBodies');
    return Array.isArray(list) ? list : [];
  }

  /** @param {any} bodyId */
  function findBodyById(bodyId) {
    const bodies = getBodies();
    for (let i = 0; i < bodies.length; i++) {
      if (bodies[i] && bodies[i].id === bodyId) return bodies[i];
    }
    return null;
  }

  /** @param {any} b */
  function getBodyMaterials(b) {
    if (!b) return [];
    if (b.mesh?.material) return Array.isArray(b.mesh.material) ? b.mesh.material : [b.mesh.material];
    if (b.material) return Array.isArray(b.material) ? b.material : [b.material];
    return [];
  }

  /** @param {any} b */
  function syncBodyMeshUserData(b) {
    if (!b || !b.mesh) return;
    if (!b.mesh.userData) b.mesh.userData = {};
    b.mesh.userData.isHidden = !b.mesh.visible;
    b.mesh.userData.isGhosted = Boolean(b.isGhosted);
  }

  /** @param {any} b */
  function syncBodyTrailVisibility(b) {
    if (!b || !b.trailLine) return;
    const explodePercent = store.get('currentExplodePercent') || 0;
    const trailsActive = store.get('isExplodeTrailsActive') !== false;
    const isVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    b.trailLine.visible = Boolean(isVisible && explodePercent > 3 && trailsActive);
  }

  /**
   * Sync every sub-assembly header eye icon based on its descendants' current visibility.
   */
  function syncAllSubAssemblyEyeIcons() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    const bodies = getBodies();
    const bodyById = new Map();
    for (const b of bodies) bodyById.set(String(b.id), b);

    container.querySelectorAll('.tree-subassembly').forEach((grp) => {
      const el = /** @type {HTMLElement} */ (grp);
      const rawIds = el.dataset?.descendantIds || '';
      const ids = rawIds ? rawIds.split(',').filter(Boolean) : [];
      const anyVisible = ids.some((idStr) => {
        const b = bodyById.get(idStr);
        return b && (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden);
      });
      const visBtn = el.querySelector(':scope > .tree-subassembly-header .btn-subasm-vis') || el.querySelector('.btn-subasm-vis');
      if (visBtn) {
        visBtn.innerHTML = anyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
        visBtn.classList.toggle('active', anyVisible);
      }
    });
  }

  /** @param {any} b */
  function getBodyBoundingBox(b) {
    if (!b || !b.mesh) return null;
    if (b.mesh.isInstancedMesh && typeof b.instanceId === 'number' && b.mesh.geometry) {
      if (!b.mesh.geometry.boundingBox) b.mesh.geometry.computeBoundingBox?.();
      if (b.mesh.geometry.boundingBox) {
        b.mesh.updateWorldMatrix?.(true, false);
        const worldMat = new THREE.Matrix4().copy(b.mesh.matrixWorld);
        const instMat = new THREE.Matrix4();
        b.mesh.getMatrixAt?.(b.instanceId, instMat);
        worldMat.multiply(instMat);
        return b.mesh.geometry.boundingBox.clone().applyMatrix4(worldMat);
      }
    }
    return new THREE.Box3().setFromObject(b.mesh);
  }

  /** @param {HTMLElement} container */
  function ensureTreeSearchBar(container) {
    if (typeof document === 'undefined' || !container) return null;
    const existing = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
    if (existing) {
      if (!existing.dataset.boundTreeSearch) {
        existing.dataset.boundTreeSearch = '1';
        existing.addEventListener('input', () => filterTreeNodes(existing.value));
      }
      return existing;
    }
    const parent = container.parentElement;
    if (!parent) return null;

    const bar = document.createElement('div');
    bar.id = 'tree-search-bar';
    bar.className = 'tree-search-bar';

    const input = document.createElement('input');
    input.type = 'search';
    input.id = 'tree-search-input';
    input.className = 'tree-search-input';
    input.placeholder = 'Filter parts & assemblies...';
    input.dataset.boundTreeSearch = '1';
    input.addEventListener('input', () => filterTreeNodes(input.value));

    bar.appendChild(input);
    parent.insertBefore(bar, container);
    return input;
  }

  function bindBatchButtons() {
    if (typeof document === 'undefined') return;
    const bind = (/** @type {string} */ id, /** @type {() => void} */ fn) => {
      const btn = document.getElementById(id);
      if (btn && !btn.dataset.boundAssemblyTree) {
        btn.dataset.boundAssemblyTree = '1';
        btn.addEventListener('click', fn);
      }
    };
    bind('btn-tree-showall', () => showAllBodies());
    bind('btn-tree-solidall', () => solidAllBodies());
    bind('btn-tree-resetiso', () => resetBodyIsolation());
    bind('btn-tree-autocolor', () => deps.appearancePopover?.autoColorizeAssembly?.());
    bind('btn-exit-isolate', () => resetBodyIsolation());

    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
    if (searchInput && !searchInput.dataset.boundTreeSearch) {
      searchInput.dataset.boundTreeSearch = '1';
      searchInput.addEventListener('input', () => filterTreeNodes(searchInput.value));
    }
  }

  /** @param {any} b */
  function createBodyNodeElement(b) {
    const isolatedBodyId = store.get('isolatedBodyId');
    const isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    const node = document.createElement('div');
    node.className = 'tree-node' + (isEffectivelyVisible ? '' : ' hidden-body') + (isolatedBodyId === b.id ? ' isolated' : '');
    node.id = 'tree-node-' + b.id;
    node.dataset.bodyId = String(b.id);
    node.dataset.bodyName = String(b.name || '').toLowerCase();

    const colorHex = getBodySwatchHex(b);
    const volCm3 = (((b.data && b.data.volumeMm3) || 0) / 1000.0).toFixed(1);
    const facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    const triCount = b.data?.index
      ? Math.round(b.data.index.length / 3).toLocaleString()
      : b.data?.position
        ? Math.round(b.data.position.length / 9).toLocaleString()
        : '0';
    const safeName = escapeHtml(b.name);
    const instanceBadge =
      b.data && (b.data.isInstanced || b.data.sharedGeometryId !== undefined)
        ? '<span class="tree-instance-badge" title="Instanced / Shared Geometry">×Inst</span>'
        : '';

    node.innerHTML =
      '<div class="tree-node-top">' +
      '<div class="tree-node-info" title="Click to Highlight & Focus">' +
      `<span class="tree-color-swatch" style="background-color: ${colorHex};" title="Click to Change Body Color & Material"></span>` +
      `<span class="tree-node-name" title="${safeName}">${safeName}</span>` +
      instanceBadge +
      '</div>' +
      '<div class="tree-node-actions">' +
      `<button class="btn-tree-action btn-tree-vis ${isEffectivelyVisible ? 'active' : ''}" title="Toggle Visibility" aria-label="Toggle Visibility" data-id="${b.id}">${isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff}</button>` +
      `<button class="btn-tree-action btn-tree-hide-others" title="Hide Others" aria-label="Hide Others" data-id="${b.id}">${TREE_ICONS.hideOthers}</button>` +
      `<button class="btn-tree-action btn-tree-ghost ${b.isGhosted ? 'active' : ''}" title="Toggle Transparent X-Ray" aria-label="Toggle Transparent X-Ray" data-id="${b.id}">${TREE_ICONS.ghost}</button>` +
      `<button class="btn-tree-action btn-tree-isolate ${isolatedBodyId === b.id ? 'active' : ''}" title="Isolate Body" aria-label="Isolate Body" data-id="${b.id}">${TREE_ICONS.isolate}</button>` +
      '</div></div>' +
      `<div class="tree-node-meta"><span>${volCm3} cm³</span><span>•</span><span>${facesCount} Faces</span><span>•</span><span>${triCount} Tri</span></div>` +
      (facesCount > 0
        ? `<div class="tree-faces-toggle" data-id="${b.id}"><span class="tree-chevron">▶</span> <span>B-Rep Faces (${facesCount})</span></div><div class="tree-faces-list" id="tree-faces-${b.id}" style="display: none;"></div>`
        : '');

    const nameSpan = /** @type {HTMLElement | null} */ (node.querySelector('.tree-node-name'));
    if (nameSpan) {
      nameSpan.textContent = b.name || '';
      nameSpan.title = b.name || '';
    }

    const topEl = node.querySelector('.tree-node-top');
    topEl?.addEventListener('mouseenter', () => previewBodyInScene(b.id));
    topEl?.addEventListener('mouseleave', () => clearBodyPreview());
    topEl?.addEventListener('click', (e) => {
      const t = /** @type {HTMLElement | null} */ (e.target);
      if (t?.closest?.('.tree-node-actions') || t?.closest?.('.tree-color-swatch') || t?.closest?.('button')) return;
      e.stopPropagation?.();
      selectAndFocusBody(b.id);
    });

    const swatch = node.querySelector('.tree-color-swatch');
    swatch?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      deps.appearancePopover?.openColorPickerPopover?.(b.id, swatch);
    });

    node.querySelector('.btn-tree-vis')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      setBodyVisibility(b.id);
    });
    node.querySelector('.btn-tree-hide-others')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      hideOtherBodies(b.id);
    });
    node.querySelector('.btn-tree-ghost')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      setBodyGhostMode(b.id);
    });
    node.querySelector('.btn-tree-isolate')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      isolateBody(b.id);
    });

    const facesToggle = node.querySelector('.tree-faces-toggle');
    facesToggle?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const facesList = /** @type {HTMLElement | null} */ (node.querySelector(`#tree-faces-${b.id}`));
      const chevron = facesToggle.querySelector('.tree-chevron');
      if (!facesList) return;
      const isExp = facesList.style.display !== 'none';
      if (isExp) {
        facesList.style.display = 'none';
        if (chevron) chevron.textContent = '▶';
      } else {
        facesList.style.display = 'flex';
        if (chevron) chevron.textContent = '▼';
        if (facesList.children.length === 0) renderFacesSubList(b.id, facesList);
      }
    });

    return node;
  }

  /** @param {any} treeNode @param {Map<any, any>} bodyById @param {any[]} out */
  function collectDescendantBodyIds(treeNode, bodyById, out) {
    if (!treeNode || typeof treeNode !== 'object') return;
    if (Array.isArray(treeNode.meshes)) {
      for (const idx of treeNode.meshes) {
        if (bodyById.has(idx)) out.push(idx);
      }
    }
    if (Array.isArray(treeNode.children)) {
      for (const ch of treeNode.children) collectDescendantBodyIds(ch, bodyById, out);
    }
  }

  /** @param {any} treeNode */
  function hasHierarchyDepth(treeNode) {
    if (!treeNode || !Array.isArray(treeNode.children) || treeNode.children.length === 0) return false;
    return treeNode.children.some(
      (/** @type {any} */ ch) =>
        ch && ((Array.isArray(ch.children) && ch.children.length > 0) || (Array.isArray(ch.meshes) && ch.meshes.length > 0))
    );
  }

  /** @param {any} treeNode @param {Map<any, any>} bodyById @param {Set<any>} renderedBodyIds @param {number} depth */
  function renderSubAssemblyNode(treeNode, bodyById, renderedBodyIds, depth) {
    const groupEl = document.createElement('div');
    groupEl.className = 'tree-subassembly';
    groupEl.dataset.subassemblyName = String(treeNode.name || 'Assembly').toLowerCase();
    groupEl.style.paddingLeft = (depth > 0 ? Math.min(depth * 10, 40) : 0) + 'px';

    /** @type {any[]} */
    const descendantIds = [];
    collectDescendantBodyIds(treeNode, bodyById, descendantIds);
    groupEl.dataset.descendantIds = descendantIds.join(',');

    const headerEl = document.createElement('div');
    headerEl.className = 'tree-subassembly-header';
    headerEl.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 6px; cursor:pointer; user-select:none; border-radius:4px;';

    const anyVisibleInit = descendantIds.some((id) => {
      const b = bodyById.get(id);
      return b && (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden);
    });
    const safeGroupName = escapeHtml(treeNode.name || 'Sub-Assembly');
    headerEl.innerHTML =
      '<div class="tree-subassembly-title" style="display:flex; align-items:center; gap:5px; min-width:0;">' +
      '<span class="tree-subassembly-chevron">▼</span>' +
      `<span class="tree-subassembly-name" title="${safeGroupName}" style="font-weight:600; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeGroupName}</span>` +
      `<span class="tree-subassembly-count" style="opacity:0.65; font-size:10px;">(${descendantIds.length})</span>` +
      '</div>' +
      `<button type="button" class="btn-tree-action btn-subasm-vis ${anyVisibleInit ? 'active' : ''}" title="Toggle Sub-Assembly Visibility" aria-label="Toggle Sub-Assembly Visibility">${anyVisibleInit ? TREE_ICONS.eye : TREE_ICONS.eyeOff}</button>`;

    const childrenContainer = document.createElement('div');
    childrenContainer.className = 'tree-subassembly-children';
    childrenContainer.style.cssText = 'display:flex; flex-direction:column; gap:4px;';

    if (Array.isArray(treeNode.meshes)) {
      for (const bId of treeNode.meshes) {
        const body = bodyById.get(bId);
        if (body && !renderedBodyIds.has(body.id)) {
          renderedBodyIds.add(body.id);
          childrenContainer.appendChild(createBodyNodeElement(body));
        }
      }
    }
    if (Array.isArray(treeNode.children)) {
      for (const childNode of treeNode.children) {
        if (!childNode) continue;
        /** @type {any[]} */
        const childIds = [];
        collectDescendantBodyIds(childNode, bodyById, childIds);
        if (childIds.length === 0 && !childNode.isHidden) continue;
        if ((!childNode.children || childNode.children.length === 0) && Array.isArray(childNode.meshes) && childNode.meshes.length === 1) {
          const singleBody = bodyById.get(childNode.meshes[0]);
          if (singleBody && !renderedBodyIds.has(singleBody.id)) {
            renderedBodyIds.add(singleBody.id);
            childrenContainer.appendChild(createBodyNodeElement(singleBody));
          }
        } else {
          childrenContainer.appendChild(renderSubAssemblyNode(childNode, bodyById, renderedBodyIds, depth + 1));
        }
      }
    }

    const chevronEl = headerEl.querySelector('.tree-subassembly-chevron');
    headerEl.addEventListener('click', (e) => {
      if (/** @type {HTMLElement | null} */ (e.target)?.closest?.('.btn-subasm-vis')) return;
      const collapsed = childrenContainer.style.display === 'none';
      childrenContainer.style.display = collapsed ? 'flex' : 'none';
      if (chevronEl) chevronEl.textContent = collapsed ? '▼' : '▶';
    });

    headerEl.querySelector('.btn-subasm-vis')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const anyVisible = descendantIds.some((id) => {
        const b = bodyById.get(id);
        return b && (b.mesh ? b.mesh.visible : !b.isHidden);
      });
      const nextVisible = !anyVisible;
      if (store.get('isolatedBodyId') !== null) {
        store.set('isolatedBodyId', null);
        hideIsolateBanner();
      }
      for (const id of descendantIds) {
        const b = bodyById.get(id);
        if (!b) continue;
        b.isHidden = !nextVisible;
        if (b.mesh) b.mesh.visible = nextVisible;
        syncBodyMeshUserData(b);
        syncBodyTrailVisibility(b);
        updateTreeItemState(b.id);
      }
      syncAllSubAssemblyEyeIcons();
      store.emit('visibilityChanged', { groupName: treeNode.name || 'Sub-Assembly', visible: nextVisible, bodyIds: descendantIds.slice() });
      requestTreeRender('subassemblyVisibility', true);
    });

    groupEl.appendChild(headerEl);
    groupEl.appendChild(childrenContainer);
    return groupEl;
  }

  /** @param {string} query */
  function filterTreeNodes(query) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    const q = String(query || '').trim().toLowerCase();

    container.querySelectorAll('.tree-node').forEach((leaf) => {
      const el = /** @type {HTMLElement} */ (leaf);
      const name = el.dataset?.bodyName || (el.textContent || '').toLowerCase();
      el.style.display = !q || name.includes(q) ? '' : 'none';
    });

    const groups = Array.from(container.querySelectorAll('.tree-subassembly'));
    for (let g = groups.length - 1; g >= 0; g--) {
      const grp = /** @type {HTMLElement} */ (groups[g]);
      const gMatches = Boolean(q && (grp.dataset?.subassemblyName || '').includes(q));
      const childLeaves = Array.from(grp.querySelectorAll('.tree-node'));
      let anyVisibleLeaf = false;
      for (const l of childLeaves) {
        const leafEl = /** @type {HTMLElement} */ (l);
        if (gMatches) {
          leafEl.style.display = '';
          anyVisibleLeaf = true;
        } else if (leafEl.style.display !== 'none') {
          anyVisibleLeaf = true;
        }
      }
      grp.style.display = !q || gMatches || anyVisibleLeaf ? '' : 'none';
    }
  }

  /** @param {any} [_meshes] @param {any} [assemblyTreeArg] */
  function buildModelTree(_meshes, assemblyTreeArg) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    const countBadge = document.getElementById('tree-body-count');
    if (!container) return;
    container.innerHTML = '';

    const bodies = getBodies();
    const bodyCount = bodies.length;
    if (countBadge) countBadge.textContent = `${bodyCount} ${bodyCount === 1 ? 'Solid' : 'Bodies'}`;

    for (const body of bodies) {
      if (body?.data?.isHidden && !body.isHidden) {
        body.isHidden = true;
        if (body.mesh) body.mesh.visible = false;
      }
      syncBodyMeshUserData(body);
    }

    deps.explodedView?.initExplodeVectors?.();
    const explodeSec = document.getElementById('tree-explode-section');
    if (explodeSec) explodeSec.style.display = bodyCount > 1 ? 'block' : 'none';

    ensureTreeSearchBar(container);
    bindBatchButtons();

    if (bodyCount === 0) {
      container.innerHTML = '<div style="color:#64748b; font-size:11px; text-align:center; padding:16px;">No 3D solids in model</div>';
      return;
    }

    const assemblyTree = assemblyTreeArg || store.get('assemblyTree') || null;
    if (assemblyTreeArg) store.set('assemblyTree', assemblyTreeArg);

    const bodyById = new Map();
    for (const b of bodies) bodyById.set(b.id, b);

    if (assemblyTree && hasHierarchyDepth(assemblyTree)) {
      const renderedBodyIds = new Set();
      container.appendChild(renderSubAssemblyNode(assemblyTree, bodyById, renderedBodyIds, 0));
      for (const b of bodies) {
        if (!renderedBodyIds.has(b.id)) container.appendChild(createBodyNodeElement(b));
      }
    } else {
      for (const b of bodies) container.appendChild(createBodyNodeElement(b));
    }

    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
    if (searchInput && searchInput.value) filterTreeNodes(searchInput.value);
  }

  /** @param {any} bodyId @param {HTMLElement} container */
  function renderFacesSubList(bodyId, container) {
    const b = findBodyById(bodyId);
    if (!b?.data?.brepFaces) return;
    const faces = b.data.brepFaces;
    const maxInitial = 25;
    const unit = store.get('currentUnit') || 'mm';

    const createFaceItem = (/** @type {any} */ face) => {
      const selectedFaceInfo = store.get('selectedFaceInfo');
      const fItem = document.createElement('div');
      fItem.className = 'tree-face-item';
      fItem.dataset.bodyId = String(bodyId);
      fItem.dataset.faceId = String(face.id);
      if (selectedFaceInfo && selectedFaceInfo.bodyId === bodyId && selectedFaceInfo.faceId === face.id) {
        fItem.classList.add('active');
      }
      fItem.innerHTML = `<span>Face #${escapeHtml(face.id)}</span> <span style="color:#64748b;">${escapeHtml(formatArea(face.areaMm2, unit))}</span>`;

      fItem.addEventListener('mouseenter', () => previewFaceInScene(bodyId, face));
      fItem.addEventListener('mouseleave', () => clearFacePreview());
      fItem.addEventListener('click', (e) => {
        e.stopPropagation?.();
        const cur = store.get('selectedFaceInfo');
        if (cur && cur.bodyId === bodyId && cur.faceId === face.id) {
          deselectFace();
          toast(`Deselected Face #${face.id}`);
        } else {
          selectAndFocusFace(bodyId, face, fItem);
        }
      });
      return fItem;
    };

    for (const face of faces.slice(0, maxInitial)) container.appendChild(createFaceItem(face));
    if (faces.length > maxInitial) {
      const moreItem = document.createElement('div');
      moreItem.className = 'tree-face-item';
      moreItem.style.color = '#F97316';
      moreItem.style.fontWeight = '600';
      moreItem.textContent = `+ ${faces.length - maxInitial} more faces...`;
      moreItem.addEventListener('click', (e) => {
        e.stopPropagation?.();
        moreItem.remove();
        for (let j = maxInitial; j < faces.length; j++) container.appendChild(createFaceItem(faces[j]));
      });
      container.appendChild(moreItem);
    }
  }

  /** @param {any} bodyId @param {boolean} [visible] */
  function setBodyVisibility(bodyId, visible) {
    const b = findBodyById(bodyId);
    if (!b) return;
    const isolatedBodyId = store.get('isolatedBodyId');
    const currentlyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    const targetVisible = visible !== undefined ? Boolean(visible) : !currentlyVisible;

    if (isolatedBodyId !== null) {
      for (const item of getBodies()) {
        if (!item) continue;
        const vis = item.id === bodyId ? targetVisible : item.id === isolatedBodyId;
        item.isHidden = !vis;
        if (item.mesh) item.mesh.visible = vis;
        syncBodyMeshUserData(item);
        syncBodyTrailVisibility(item);
      }
      store.set('isolatedBodyId', null);
      hideIsolateBanner();
      updateAllTreeNodes();
    } else {
      b.isHidden = !targetVisible;
      if (b.mesh) b.mesh.visible = targetVisible;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
      updateTreeItemState(bodyId);
      syncAllSubAssemblyEyeIcons();
    }

    store.emit('visibilityChanged', { bodyId, visible: targetVisible, isolatedBodyId: store.get('isolatedBodyId') });
    requestTreeRender('bodyVisibility', true);
  }

  function showAllBodies() {
    store.set('isolatedBodyId', null);
    hideIsolateBanner();
    for (const b of getBodies()) {
      if (!b) continue;
      b.isHidden = false;
      if (b.mesh) b.mesh.visible = true;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    store.emit('visibilityChanged', { action: 'showAll', isolatedBodyId: null });
    requestTreeRender('showAllBodies', true);
  }

  /** @param {any} bodyId */
  function hideOtherBodies(bodyId) {
    if (!findBodyById(bodyId)) return;
    store.set('isolatedBodyId', null);
    hideIsolateBanner();
    for (const b of getBodies()) {
      if (!b) continue;
      const keep = b.id === bodyId;
      b.isHidden = !keep;
      if (b.mesh) b.mesh.visible = keep;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    store.emit('visibilityChanged', { action: 'hideOthers', bodyId, isolatedBodyId: null });
    requestTreeRender('hideOtherBodies', true);
  }

  /** @param {any} bodyId @param {boolean} [enableGhost] */
  function setBodyGhostMode(bodyId, enableGhost) {
    const b = findBodyById(bodyId);
    if (!b) return;
    b.isGhosted = enableGhost !== undefined ? Boolean(enableGhost) : !b.isGhosted;

    for (const mat of getBodyMaterials(b)) {
      if (!mat) continue;
      if (b.isGhosted) {
        mat.transparent = true;
        mat.opacity = 0.22;
        mat.depthWrite = false;
      } else {
        mat.transparent = false;
        mat.opacity = 1.0;
        mat.depthWrite = true;
      }
      mat.needsUpdate = true;
    }

    if (b.mesh) b.mesh.renderOrder = b.isGhosted ? 10 : 0;
    if (b.edgeMesh && b.edgesMat) b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;

    // Sync CadAnalysis original material snapshot so analysis modes never clobber ghost state
    deps.cadAnalysis?.syncOriginalMaterial?.(b);

    syncBodyMeshUserData(b);
    updateTreeItemState(bodyId);
    store.emit('ghostChanged', { bodyId, isGhosted: b.isGhosted });
    requestTreeRender('bodyGhost', true);
  }

  function solidAllBodies() {
    for (const b of getBodies()) {
      if (b && b.isGhosted) setBodyGhostMode(b.id, false);
    }
    requestTreeRender('solidAllBodies', true);
  }

  /** @param {any} bodyId */
  function isolateBody(bodyId) {
    if (store.get('isolatedBodyId') === bodyId) {
      resetBodyIsolation();
      return;
    }
    store.set('isolatedBodyId', bodyId);
    for (const b of getBodies()) {
      if (!b) continue;
      if (b.mesh) b.mesh.visible = b.id === bodyId;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    zoomToBody(bodyId);
    showIsolateBanner(bodyId);
    updateAllTreeNodes();
    store.emit('visibilityChanged', { action: 'isolate', bodyId, isolatedBodyId: bodyId });
    requestTreeRender('isolateBody', true);
  }

  function resetBodyIsolation() {
    store.set('isolatedBodyId', null);
    for (const b of getBodies()) {
      if (!b) continue;
      if (b.mesh) b.mesh.visible = !b.isHidden;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    hideIsolateBanner();
    updateAllTreeNodes();
    store.emit('visibilityChanged', { action: 'resetIsolation', isolatedBodyId: null });
    requestTreeRender('resetIsolation', true);
  }

  /** @param {any} bodyId */
  function zoomToBody(bodyId) {
    const b = findBodyById(bodyId);
    const camera = deps.getCamera?.() || store.get('camera');
    const controls = deps.getControls?.() || store.get('controls');
    if (!b || !b.mesh || !camera || !controls) return;

    const box = getBodyBoundingBox(b);
    if (!box || box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);

    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.lengthSq() < 0.1) dir.set(1, 1, 1).normalize();

    let dist;
    let targetZoom = null;
    if (camera.isOrthographicCamera) {
      dist = Math.max(camera.position.distanceTo(controls.target), maxDim * 2, 10);
      const frustumW = Math.abs(camera.right - camera.left) || 1;
      const frustumH = Math.abs(camera.top - camera.bottom) || 1;
      targetZoom = Math.max(0.05, Math.min(Math.min(frustumW, frustumH) / (maxDim * 1.6), 100));
    } else {
      const vFovRad = THREE.MathUtils.degToRad(camera.fov || 45);
      dist = Math.max(((maxDim / 2) / Math.tan(vFovRad / 2)) * 1.6, 5);
    }

    const newPos = center.clone().add(dir.multiplyScalar(dist));
    deps.cameraFraming?.tweenCamera?.(newPos, center, camera.up, 350, targetZoom);
  }

  /** @param {any} b @param {number} hexColor */
  function setEmissiveOnBody(b, hexColor) {
    for (const mat of getBodyMaterials(b)) {
      if (mat?.emissive?.setHex) mat.emissive.setHex(hexColor);
    }
  }

  /** @param {any} bodyId */
  function previewBodyInScene(bodyId) {
    if (store.get('selectedBodyId') === bodyId) return;
    clearBodyPreview();
    const b = findBodyById(bodyId);
    if (!b) return;
    store.set('previewBodyId', bodyId);
    setEmissiveOnBody(b, 0x4d1d05);
    if (b.edgesMat?.color) {
      b.edgesMat.color.setHex(0xf97316);
      b.edgesMat.opacity = 1.0;
    }
    requestTreeRender('previewBody', true);
  }

  function clearBodyPreview() {
    const previewBodyId = store.get('previewBodyId');
    const selectedBodyId = store.get('selectedBodyId');
    if (previewBodyId !== null) {
      const b = findBodyById(previewBodyId);
      if (b && selectedBodyId !== previewBodyId) {
        setEmissiveOnBody(b, 0x000000);
        if (b.edgesMat?.color) {
          b.edgesMat.color.setHex(0x14171d);
          b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
        }
      }
      store.set('previewBodyId', null);
      requestTreeRender('clearBodyPreview', true);
    }
  }

  /** @param {any} bodyId */
  function selectAndFocusBody(bodyId) {
    clearBodyPreview();
    if (store.get('selectedBodyId') === bodyId) {
      deselectBody();
      const prevB = findBodyById(bodyId);
      toast(`Deselected ${prevB ? prevB.name : 'Body'}`);
      return;
    }
    deselectFace();
    deselectBody();

    const b = findBodyById(bodyId);
    if (!b) return;
    if (b.isHidden || (b.mesh && !b.mesh.visible)) setBodyVisibility(bodyId, true);

    store.set('selectedBodyId', bodyId);
    setEmissiveOnBody(b, 0x662506);
    if (b.edgesMat?.color) {
      b.edgesMat.color.setHex(0xf97316);
      b.edgesMat.opacity = 1.0;
    }

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach((el) => el.classList.remove('active-body'));
      document.getElementById('tree-node-' + bodyId)?.classList.add('active-body');
    }

    const volCm3 = (((b.data && b.data.volumeMm3) || 0) / 1000.0).toFixed(1);
    const facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    toast(`Selected Body: ${b.name} | ${volCm3} cm³ (${facesCount} Faces)`);
    zoomToBody(bodyId);
    store.emit('selectionChanged', { type: 'body', bodyId, faceId: null });
    requestTreeRender('selectBody', true);
  }

  function deselectBody() {
    const selectedBodyId = store.get('selectedBodyId');
    if (selectedBodyId !== null) {
      const b = findBodyById(selectedBodyId);
      if (b) {
        setEmissiveOnBody(b, 0x000000);
        if (b.edgesMat?.color) {
          b.edgesMat.color.setHex(0x14171d);
          b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
        }
      }
      store.set('selectedBodyId', null);
      store.emit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      requestTreeRender('deselectBody', true);
    }
    clearBodyPreview();
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach((el) => el.classList.remove('active-body'));
    }
  }

  /** @param {THREE.Object3D | null} group */
  function disposeHighlightGroup(group) {
    if (!group) return;
    const scene = deps.getScene?.() || store.get('scene');
    scene?.remove?.(group);
    const disposedGeoms = new Set();
    const disposedMats = new Set();
    group.traverse?.((child) => {
      const obj = /** @type {any} */ (child);
      if (obj.geometry && !disposedGeoms.has(obj.geometry)) {
        disposedGeoms.add(obj.geometry);
        obj.geometry.dispose?.();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose?.();
          }
        }
      }
    });
  }

  /** @param {any} bodyId @param {any} face @param {boolean} isPersistent */
  function createFaceHighlightGroup(bodyId, face, isPersistent) {
    const b = findBodyById(bodyId);
    return buildFaceHighlightGroupFromBody(b, face, isPersistent);
  }

  /** @param {any} bodyId @param {any} face */
  function previewFaceInScene(bodyId, face) {
    const sel = store.get('selectedFaceInfo');
    if (sel && sel.bodyId === bodyId && sel.faceId === face.id) return;
    clearFacePreview();
    const grp = createFaceHighlightGroup(bodyId, face, false);
    store.set('previewFaceGroup', grp);
    const scene = deps.getScene?.() || store.get('scene');
    if (grp) {
      if (scene) scene.add(grp);
      requestTreeRender('previewFace', true);
    }
  }

  function clearFacePreview() {
    const previewFaceGroup = store.get('previewFaceGroup');
    if (previewFaceGroup) {
      disposeHighlightGroup(previewFaceGroup);
      store.set('previewFaceGroup', null);
      requestTreeRender('clearFacePreview', true);
    }
  }

  function deselectFace() {
    const selGrp = store.get('selectedFaceGroup');
    const prevGrp = store.get('previewFaceGroup');
    const hadSel = Boolean(store.get('selectedFaceInfo') || selGrp);
    if (selGrp) {
      disposeHighlightGroup(selGrp);
      store.set('selectedFaceGroup', null);
    }
    if (prevGrp) {
      disposeHighlightGroup(prevGrp);
      store.set('previewFaceGroup', null);
    }
    store.set('selectedFaceInfo', null);
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach((el) => el.classList.remove('active'));
    }
    if (hadSel) {
      store.emit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      requestTreeRender('deselectFace', true);
    }
  }

  /** @param {any} bodyId @param {any} face @param {HTMLElement | null} [fItem] */
  function selectAndFocusFace(bodyId, face, fItem = null) {
    clearFacePreview();
    deselectBody();
    const b = findBodyById(bodyId);
    if (b && (b.isHidden || (b.mesh && !b.mesh.visible))) setBodyVisibility(bodyId, true);

    const prevGrp = store.get('selectedFaceGroup');
    if (prevGrp) disposeHighlightGroup(prevGrp);

    store.set('selectedFaceInfo', { bodyId, faceId: face.id });
    const nextGroup = createFaceHighlightGroup(bodyId, face, true);
    store.set('selectedFaceGroup', nextGroup);
    const scene = deps.getScene?.() || store.get('scene');
    if (nextGroup && scene) scene.add(nextGroup);

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach((el) => el.classList.remove('active'));
      const target = fItem || document.querySelector(`.tree-face-item[data-body-id="${bodyId}"][data-face-id="${face.id}"]`);
      target?.classList.add('active');
    }

    toast(`Selected Face #${face.id} | ${formatArea(face.areaMm2, store.get('currentUnit') || 'mm')} (${face.triangleCount || 0} Tri)`);
    store.emit('selectionChanged', { type: 'face', bodyId, faceId: face.id });
    requestTreeRender('selectFace', true);
  }

  /** @param {any} bodyId */
  function updateTreeItemState(bodyId) {
    if (typeof document === 'undefined') return;
    const b = findBodyById(bodyId);
    if (!b) return;
    const node = document.getElementById('tree-node-' + bodyId);
    if (!node) return;

    const isolatedBodyId = store.get('isolatedBodyId');
    const isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    node.classList.toggle('hidden-body', !isEffectivelyVisible);
    node.classList.toggle('isolated', isolatedBodyId === b.id);

    const swatch = /** @type {HTMLElement | null} */ (node.querySelector('.tree-color-swatch'));
    if (swatch) swatch.style.backgroundColor = getBodySwatchHex(b);

    const btnVis = node.querySelector('.btn-tree-vis');
    if (btnVis) {
      btnVis.innerHTML = isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
      btnVis.classList.toggle('active', isEffectivelyVisible);
    }
    node.querySelector('.btn-tree-ghost')?.classList.toggle('active', Boolean(b.isGhosted));
    node.querySelector('.btn-tree-isolate')?.classList.toggle('active', isolatedBodyId === b.id);
  }

  function updateAllTreeNodes() {
    for (const b of getBodies()) {
      if (b) updateTreeItemState(b.id);
    }
    syncAllSubAssemblyEyeIcons();
  }

  /** @param {any} bodyId */
  function showIsolateBanner(bodyId) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('isolate-banner');
    const nameEl = document.getElementById('isolate-body-name');
    const b = findBodyById(bodyId);
    if (banner && nameEl && b) {
      nameEl.textContent = b.name || '';
      banner.style.display = 'flex';
    }
  }

  function hideIsolateBanner() {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('isolate-banner');
    if (banner) banner.style.display = 'none';
  }

  return {
    bindBatchButtons,
    buildModelTree,
    filterTreeNodes,
    renderFacesSubList,
    setBodyVisibility,
    showAllBodies,
    hideOtherBodies,
    setBodyGhostMode,
    solidAllBodies,
    isolateBody,
    resetBodyIsolation,
    zoomToBody,
    previewBodyInScene,
    clearBodyPreview,
    selectAndFocusBody,
    deselectBody,
    disposeHighlightGroup,
    createFaceHighlightGroup,
    previewFaceInScene,
    clearFacePreview,
    deselectFace,
    selectAndFocusFace,
    updateTreeItemState,
    updateAllTreeNodes,
    syncAllSubAssemblyEyeIcons,
    showIsolateBanner,
    hideIsolateBanner
  };
}
