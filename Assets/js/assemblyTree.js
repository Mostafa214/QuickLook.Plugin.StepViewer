/**
 * B-Rep Assembly Tree & Multi-Body Hierarchy Engine (v3.0)
 * Clean IIFE module managing hierarchical collapsible sub-assemblies, live search/filter,
 * bulk visibility actions, transparent ghost mode, isolation, B-Rep face inspection,
 * instanced/shared geometry metadata, and CadStore event synchronization.
 */
(function (rootScope) {
  'use strict';

  // Crisp 1.5px stroke monochrome technical inline SVGs (zero OS emojis)
  var TREE_ICONS = {
    eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
    hideOthers: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>',
    ghost: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="12" height="12" rx="1.5" stroke-dasharray="3 2"/></svg>',
    isolate: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>'
  };

  // HTML entity escaping helper for safe DOM insertion (SEC-01)
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getStore() {
    if (typeof window !== 'undefined' && window.CadStore) return window.CadStore;
    if (rootScope && rootScope.CadStore) return rootScope.CadStore;
    return null;
  }

  function storeGet(key, fallback) {
    var store = getStore();
    if (store && typeof store.get === 'function') {
      var v = store.get(key);
      return v !== undefined ? v : fallback;
    }
    if (typeof window !== 'undefined' && window[key] !== undefined) {
      return window[key];
    }
    return fallback;
  }

  function storeSet(key, value) {
    var store = getStore();
    if (store && typeof store.set === 'function') {
      store.set(key, value);
      return;
    }
    if (typeof window !== 'undefined') {
      window[key] = value;
    }
  }

  function storeEmit(event, payload) {
    var store = getStore();
    if (store && typeof store.emit === 'function') {
      store.emit(event, payload);
    }
  }

  function getBodies() {
    var list = storeGet('modelBodies', []);
    return Array.isArray(list) ? list : [];
  }

  function findBodyById(bodyId) {
    var bodies = getBodies();
    for (var i = 0; i < bodies.length; i++) {
      if (bodies[i] && bodies[i].id === bodyId) return bodies[i];
    }
    return null;
  }

  function notifyToast(msg) {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  function formatAreaSafe(areaMm2) {
    var store = getStore();
    if (store && typeof store.formatArea === 'function') {
      return store.formatArea(areaMm2);
    }
    if (typeof window !== 'undefined' && typeof window.formatArea === 'function') {
      return window.formatArea(areaMm2);
    }
    var n = Number(areaMm2);
    return (isFinite(n) && n > 0 ? n.toFixed(1) : '0.0') + ' mm²';
  }

  function getBodyMaterials(b) {
    if (!b) return [];
    if (b.mesh && b.mesh.material) {
      return Array.isArray(b.mesh.material) ? b.mesh.material : [b.mesh.material];
    }
    if (b.material) {
      return Array.isArray(b.material) ? b.material : [b.material];
    }
    return [];
  }

  function getBodySwatchHex(b) {
    var mats = getBodyMaterials(b);
    for (var i = 0; i < mats.length; i++) {
      if (mats[i] && mats[i].color && typeof mats[i].color.getHexString === 'function') {
        return '#' + mats[i].color.getHexString();
      }
    }
    if (b && b.data && Array.isArray(b.data.color) && b.data.color.length >= 3) {
      var r = Math.max(0, Math.min(255, Math.round(b.data.color[0] * 255)));
      var g = Math.max(0, Math.min(255, Math.round(b.data.color[1] * 255)));
      var bl = Math.max(0, Math.min(255, Math.round(b.data.color[2] * 255)));
      return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
    }
    return '#b8c0cc';
  }

  function getBodyWorldMatrix(b, targetMatrix) {
    if (!b || !b.mesh || typeof THREE === 'undefined') return targetMatrix;
    b.mesh.updateWorldMatrix(true, false);
    targetMatrix.copy(b.mesh.matrixWorld);
    if (b.mesh.isInstancedMesh && typeof b.instanceId === 'number' && typeof b.mesh.getMatrixAt === 'function') {
      var instMat = new THREE.Matrix4();
      b.mesh.getMatrixAt(b.instanceId, instMat);
      targetMatrix.multiply(instMat);
    }
    return targetMatrix;
  }

  function getBodyBoundingBox(b) {
    if (!b || !b.mesh || typeof THREE === 'undefined') return null;
    if (b.mesh.isInstancedMesh && typeof b.instanceId === 'number' && b.mesh.geometry) {
      if (!b.mesh.geometry.boundingBox && typeof b.mesh.geometry.computeBoundingBox === 'function') {
        b.mesh.geometry.computeBoundingBox();
      }
      if (b.mesh.geometry.boundingBox) {
        var worldMat = getBodyWorldMatrix(b, new THREE.Matrix4());
        return b.mesh.geometry.boundingBox.clone().applyMatrix4(worldMat);
      }
    }
    return new THREE.Box3().setFromObject(b.mesh);
  }

  function syncBodyMeshUserData(b) {
    if (!b || !b.mesh) return;
    if (!b.mesh.userData) b.mesh.userData = {};
    b.mesh.userData.isHidden = !b.mesh.visible;
    b.mesh.userData.isGhosted = Boolean(b.isGhosted);
  }

  function syncBodyTrailVisibility(b) {
    if (!b || !b.trailLine) return;
    var explodePercent = storeGet('currentExplodePercent', 0);
    var trailsActive = storeGet('isExplodeTrailsActive', true);
    var isVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    b.trailLine.visible = Boolean(isVisible && explodePercent > 3 && trailsActive);
  }

  function toggleTreePanel(enable) {
    if (typeof window !== 'undefined' && window.WorkbenchUI && typeof window.WorkbenchUI.toggleDrawer === 'function') {
      if (enable === true) {
        window.WorkbenchUI.openDrawer('tree');
      } else if (enable === false) {
        if (typeof window.WorkbenchUI.getActiveTab === 'function' && window.WorkbenchUI.getActiveTab() === 'tree') {
          window.WorkbenchUI.closeDrawer();
        }
      } else {
        window.WorkbenchUI.toggleDrawer('tree');
      }
      return;
    }
    var currentActive = Boolean(storeGet('isTreeActive', false));
    var nextActive = (enable !== undefined) ? Boolean(enable) : !currentActive;
    storeSet('isTreeActive', nextActive);
    if (typeof document === 'undefined') return;
    var panel = document.getElementById('tree-panel');
    var btn = document.getElementById('btn-tree');
    if (panel) panel.style.display = nextActive ? 'flex' : 'none';
    if (btn) btn.classList.toggle('active', nextActive);
  }

  function ensureTreeSearchBar(container) {
    if (typeof document === 'undefined' || !container) return null;
    var parent = container.parentElement;
    var existing = document.getElementById('tree-search-input');
    if (existing) {
      if (!existing.dataset.boundTreeSearch) {
        existing.dataset.boundTreeSearch = '1';
        existing.addEventListener('input', function () {
          filterTreeNodes(existing.value);
        });
      }
      return existing;
    }
    if (!parent || typeof document.createElement !== 'function') return null;

    var bar = document.createElement('div');
    bar.id = 'tree-search-bar';
    bar.className = 'tree-search-bar';
    bar.style.cssText = 'display:flex; gap:4px; padding:6px 8px 4px 8px; align-items:center;';

    var input = document.createElement('input');
    input.type = 'search';
    input.id = 'tree-search-input';
    input.className = 'tree-search-input';
    input.placeholder = 'Filter parts & assemblies...';
    input.style.cssText = 'flex:1; min-width:0; padding:4px 8px; font-size:11px; border-radius:4px; border:1px solid rgba(148,163,184,0.28); background:rgba(15,23,42,0.45); color:inherit;';
    input.dataset.boundTreeSearch = '1';
    input.addEventListener('input', function () {
      filterTreeNodes(input.value);
    });

    bar.appendChild(input);
    if (typeof parent.insertBefore === 'function') {
      parent.insertBefore(bar, container);
    }
    return input;
  }

  function bindBatchButtons() {
    if (typeof document === 'undefined') return;
    var btnShowAll = document.getElementById('btn-tree-showall');
    if (btnShowAll && !btnShowAll.dataset.boundAssemblyTree) {
      btnShowAll.dataset.boundAssemblyTree = '1';
      btnShowAll.addEventListener('click', function () {
        showAllBodies();
      });
    }
    var btnSolidAll = document.getElementById('btn-tree-solidall');
    if (btnSolidAll && !btnSolidAll.dataset.boundAssemblyTree) {
      btnSolidAll.dataset.boundAssemblyTree = '1';
      btnSolidAll.addEventListener('click', function () {
        solidAllBodies();
      });
    }
    var btnResetIso = document.getElementById('btn-tree-resetiso');
    if (btnResetIso && !btnResetIso.dataset.boundAssemblyTree) {
      btnResetIso.dataset.boundAssemblyTree = '1';
      btnResetIso.addEventListener('click', function () {
        resetBodyIsolation();
      });
    }
  }

  function createBodyNodeElement(b) {
    var isolatedBodyId = storeGet('isolatedBodyId', null);
    var isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    var node = document.createElement('div');
    node.className = 'tree-node' + (isEffectivelyVisible ? '' : ' hidden-body') + (isolatedBodyId === b.id ? ' isolated' : '');
    node.id = 'tree-node-' + b.id;
    node.dataset.bodyId = String(b.id);
    node.dataset.bodyName = String(b.name || '').toLowerCase();

    var colorHex = getBodySwatchHex(b);
    var volVal = (b.data && b.data.volumeMm3) || 0;
    var volCm3 = (volVal / 1000.0).toFixed(1);
    var facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    var triCount = (b.data && b.data.index)
      ? Math.round(b.data.index.length / 3).toLocaleString()
      : ((b.data && b.data.position) ? Math.round(b.data.position.length / 9).toLocaleString() : '0');
    const safeName = escapeHtml(b.name);
    var instanceBadge = (b.data && (b.data.isInstanced || b.data.sharedGeometryId !== undefined))
      ? '<span class="tree-instance-badge" title="Instanced / Shared Geometry">×Inst</span>'
      : '';

    node.innerHTML =
      '<div class="tree-node-top">' +
        '<div class="tree-node-info" title="Double-click to Zoom, Click to Highlight">' +
          '<span class="tree-color-swatch" style="background-color: ' + colorHex + ';" title="Click to Change Body Color & 3D Print Material"></span>' +
          '<span class="tree-node-name" title="' + safeName + '">' + safeName + '</span>' +
          instanceBadge +
        '</div>' +
        '<div class="tree-node-actions">' +
          '<button class="btn-tree-action btn-tree-vis ' + (isEffectivelyVisible ? 'active' : '') + '" title="Toggle Visibility" aria-label="Toggle Visibility" data-id="' + b.id + '">' +
            (isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff) +
          '</button>' +
          '<button class="btn-tree-action btn-tree-hide-others" title="Hide Others" aria-label="Hide Others" data-id="' + b.id + '">' + TREE_ICONS.hideOthers + '</button>' +
          '<button class="btn-tree-action btn-tree-ghost ' + (b.isGhosted ? 'active' : '') + '" title="Toggle Transparent X-Ray" aria-label="Toggle Transparent X-Ray" data-id="' + b.id + '">' + TREE_ICONS.ghost + '</button>' +
          '<button class="btn-tree-action btn-tree-isolate ' + (isolatedBodyId === b.id ? 'active' : '') + '" title="Isolate Body" aria-label="Isolate Body" data-id="' + b.id + '">' + TREE_ICONS.isolate + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="tree-node-meta">' +
        '<span>' + volCm3 + ' cm³</span>' +
        '<span>•</span>' +
        '<span>' + facesCount + ' Faces</span>' +
        '<span>•</span>' +
        '<span>' + triCount + ' Tri</span>' +
      '</div>' +
      (facesCount > 0
        ? '<div class="tree-faces-toggle" data-id="' + b.id + '">' +
            '<span class="tree-chevron">▶</span> <span>B-Rep Faces (' + facesCount + ')</span>' +
          '</div>' +
          '<div class="tree-faces-list" id="tree-faces-' + b.id + '" style="display: none;"></div>'
        : '');

    // Defense-in-depth: Programmatic textContent assignment ensuring plain-text rendering (SEC-01)
    var nameSpan = node.querySelector('.tree-node-name');
    if (nameSpan) {
      nameSpan.textContent = b.name || '';
      nameSpan.title = b.name || '';
    }

    var topEl = node.querySelector('.tree-node-top');
    if (topEl) {
      topEl.addEventListener('mouseenter', function () { previewBodyInScene(b.id); });
      topEl.addEventListener('mouseleave', function () { clearBodyPreview(); });
      topEl.addEventListener('click', function (e) {
        if (e.target && e.target.closest && (e.target.closest('.tree-node-actions') || e.target.closest('.tree-color-swatch') || e.target.closest('button'))) {
          return;
        }
        if (e.stopPropagation) e.stopPropagation();
        selectAndFocusBody(b.id);
      });
    }

    var swatch = node.querySelector('.tree-color-swatch');
    if (swatch) {
      swatch.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        if (typeof window !== 'undefined' && typeof window.openColorPickerPopover === 'function') {
          window.openColorPickerPopover(b.id, swatch);
        }
      });
    }

    var btnVis = node.querySelector('.btn-tree-vis');
    if (btnVis) {
      btnVis.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        setBodyVisibility(b.id);
      });
    }

    var btnHideOthers = node.querySelector('.btn-tree-hide-others');
    if (btnHideOthers) {
      btnHideOthers.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        hideOtherBodies(b.id);
      });
    }

    var btnGhost = node.querySelector('.btn-tree-ghost');
    if (btnGhost) {
      btnGhost.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        setBodyGhostMode(b.id);
      });
    }

    var btnIso = node.querySelector('.btn-tree-isolate');
    if (btnIso) {
      btnIso.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        isolateBody(b.id);
      });
    }

    var facesToggle = node.querySelector('.tree-faces-toggle');
    if (facesToggle) {
      facesToggle.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        var facesList = node.querySelector('#tree-faces-' + b.id);
        var chevron = facesToggle.querySelector('.tree-chevron');
        if (!facesList) return;
        var isExp = facesList.style.display !== 'none';
        if (isExp) {
          facesList.style.display = 'none';
          if (chevron) chevron.innerText = '▶';
        } else {
          facesList.style.display = 'flex';
          if (chevron) chevron.innerText = '▼';
          if (facesList.children.length === 0) {
            renderFacesSubList(b.id, facesList);
          }
        }
      });
    }

    return node;
  }

  function collectDescendantBodyIds(treeNode, bodyById, out) {
    if (!treeNode || typeof treeNode !== 'object') return;
    if (Array.isArray(treeNode.meshes)) {
      for (var i = 0; i < treeNode.meshes.length; i++) {
        var idx = treeNode.meshes[i];
        if (bodyById.has(idx)) out.push(idx);
      }
    }
    if (Array.isArray(treeNode.children)) {
      for (var c = 0; c < treeNode.children.length; c++) {
        collectDescendantBodyIds(treeNode.children[c], bodyById, out);
      }
    }
  }

  function hasHierarchyDepth(treeNode) {
    if (!treeNode || !Array.isArray(treeNode.children) || treeNode.children.length === 0) return false;
    for (var i = 0; i < treeNode.children.length; i++) {
      var ch = treeNode.children[i];
      if (!ch) continue;
      if ((Array.isArray(ch.children) && ch.children.length > 0) || (Array.isArray(ch.meshes) && ch.meshes.length > 0)) {
        return true;
      }
    }
    return false;
  }

  function renderSubAssemblyNode(treeNode, bodyById, renderedBodyIds, depth) {
    var groupEl = document.createElement('div');
    groupEl.className = 'tree-subassembly';
    groupEl.dataset.subassemblyName = String(treeNode.name || 'Assembly').toLowerCase();
    groupEl.style.paddingLeft = (depth > 0 ? Math.min(depth * 10, 40) : 0) + 'px';

    var descendantIds = [];
    collectDescendantBodyIds(treeNode, bodyById, descendantIds);

    var headerEl = document.createElement('div');
    headerEl.className = 'tree-subassembly-header';
    headerEl.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 6px; cursor:pointer; user-select:none; border-radius:4px;';

    var safeGroupName = escapeHtml(treeNode.name || 'Sub-Assembly');
    headerEl.innerHTML =
      '<div class="tree-subassembly-title" style="display:flex; align-items:center; gap:5px; min-width:0;">' +
        '<span class="tree-subassembly-chevron">▼</span>' +
        '<span class="tree-subassembly-name" title="' + safeGroupName + '" style="font-weight:600; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + safeGroupName + '</span>' +
        '<span class="tree-subassembly-count" style="opacity:0.65; font-size:10px;">(' + descendantIds.length + ')</span>' +
      '</div>' +
      '<button type="button" class="btn-tree-action btn-subasm-vis active" title="Toggle Sub-Assembly Visibility" aria-label="Toggle Sub-Assembly Visibility">' + TREE_ICONS.eye + '</button>';

    var groupNameSpan = headerEl.querySelector('.tree-subassembly-name');
    if (groupNameSpan) {
      groupNameSpan.textContent = treeNode.name || 'Sub-Assembly';
    }

    var childrenContainer = document.createElement('div');
    childrenContainer.className = 'tree-subassembly-children';
    childrenContainer.style.display = 'flex';
    childrenContainer.style.flexDirection = 'column';
    childrenContainer.style.gap = '4px';

    if (Array.isArray(treeNode.meshes)) {
      for (var m = 0; m < treeNode.meshes.length; m++) {
        var bId = treeNode.meshes[m];
        var body = bodyById.get(bId);
        if (body && !renderedBodyIds.has(body.id)) {
          renderedBodyIds.add(body.id);
          childrenContainer.appendChild(createBodyNodeElement(body));
        }
      }
    }

    if (Array.isArray(treeNode.children)) {
      for (var c = 0; c < treeNode.children.length; c++) {
        var childNode = treeNode.children[c];
        if (!childNode) continue;
        var childIds = [];
        collectDescendantBodyIds(childNode, bodyById, childIds);
        if (childIds.length === 0 && !childNode.isHidden) continue;

        // If a child node wraps a single leaf mesh with no sub-children, render the leaf directly
        if ((!childNode.children || childNode.children.length === 0) && Array.isArray(childNode.meshes) && childNode.meshes.length === 1) {
          var singleBody = bodyById.get(childNode.meshes[0]);
          if (singleBody && !renderedBodyIds.has(singleBody.id)) {
            renderedBodyIds.add(singleBody.id);
            childrenContainer.appendChild(createBodyNodeElement(singleBody));
          }
        } else {
          childrenContainer.appendChild(renderSubAssemblyNode(childNode, bodyById, renderedBodyIds, depth + 1));
        }
      }
    }

    var chevronEl = headerEl.querySelector('.tree-subassembly-chevron');
    headerEl.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.btn-subasm-vis')) return;
      var collapsed = childrenContainer.style.display === 'none';
      childrenContainer.style.display = collapsed ? 'flex' : 'none';
      if (chevronEl) chevronEl.textContent = collapsed ? '▼' : '▶';
    });

    var visBtn = headerEl.querySelector('.btn-subasm-vis');
    if (visBtn) {
      visBtn.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        var anyVisible = descendantIds.some(function (id) {
          var b = bodyById.get(id);
          return b && (b.mesh ? b.mesh.visible : !b.isHidden);
        });
        var nextVisible = !anyVisible;
        if (storeGet('isolatedBodyId', null) !== null) {
          storeSet('isolatedBodyId', null);
          hideIsolateBanner();
        }
        for (var d = 0; d < descendantIds.length; d++) {
          var b = bodyById.get(descendantIds[d]);
          if (!b) continue;
          b.isHidden = !nextVisible;
          if (b.mesh) b.mesh.visible = nextVisible;
          syncBodyMeshUserData(b);
          syncBodyTrailVisibility(b);
          updateTreeItemState(b.id);
        }
        visBtn.innerHTML = nextVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
        visBtn.classList.toggle('active', nextVisible);
        storeEmit('visibilityChanged', { groupName: treeNode.name || 'Sub-Assembly', visible: nextVisible, bodyIds: descendantIds.slice() });
        storeEmit('renderRequested', { reason: 'subassemblyVisibility' });
      });
    }

    groupEl.appendChild(headerEl);
    groupEl.appendChild(childrenContainer);
    return groupEl;
  }

  function filterTreeNodes(query) {
    if (typeof document === 'undefined') return;
    var container = document.getElementById('tree-content');
    if (!container) return;
    var q = String(query || '').trim().toLowerCase();

    var leafNodes = container.querySelectorAll('.tree-node');
    for (var i = 0; i < leafNodes.length; i++) {
      var leaf = leafNodes[i];
      var name = (leaf.dataset && leaf.dataset.bodyName) ? leaf.dataset.bodyName : (leaf.textContent || '').toLowerCase();
      var match = !q || name.indexOf(q) >= 0;
      leaf.style.display = match ? '' : 'none';
    }

    var groups = container.querySelectorAll('.tree-subassembly');
    for (var g = groups.length - 1; g >= 0; g--) {
      var grp = groups[g];
      var gName = (grp.dataset && grp.dataset.subassemblyName) ? grp.dataset.subassemblyName : '';
      var gMatches = Boolean(q && gName.indexOf(q) >= 0);
      var childLeaves = grp.querySelectorAll('.tree-node');
      var anyVisibleLeaf = false;
      for (var k = 0; k < childLeaves.length; k++) {
        if (gMatches) {
          childLeaves[k].style.display = '';
          anyVisibleLeaf = true;
        } else if (childLeaves[k].style.display !== 'none') {
          anyVisibleLeaf = true;
        }
      }
      grp.style.display = (!q || gMatches || anyVisibleLeaf) ? '' : 'none';
      if (q && (gMatches || anyVisibleLeaf)) {
        var childWrap = grp.querySelector('.tree-subassembly-children');
        var chev = grp.querySelector('.tree-subassembly-chevron');
        if (childWrap) childWrap.style.display = 'flex';
        if (chev) chev.textContent = '▼';
      }
    }
  }

  function buildModelTree(meshes, assemblyTreeArg) {
    if (typeof document === 'undefined') return;
    var container = document.getElementById('tree-content');
    var countBadge = document.getElementById('tree-body-count');
    if (!container) return;
    container.innerHTML = '';

    var bodies = getBodies();
    var bodyCount = bodies.length;
    if (countBadge) {
      countBadge.innerText = bodyCount + ' ' + (bodyCount === 1 ? 'Solid' : 'Bodies');
    }

    // Apply initial hidden state from loaded mesh metadata (e.g. SolidWorks swHidden="YES")
    for (var i = 0; i < bodies.length; i++) {
      var body = bodies[i];
      if (body && body.data && body.data.isHidden && !body.isHidden) {
        body.isHidden = true;
        if (body.mesh) body.mesh.visible = false;
      }
      syncBodyMeshUserData(body);
    }

    if (typeof window !== 'undefined' && typeof window.initExplodeVectors === 'function') {
      window.initExplodeVectors();
    }
    var explodeSec = document.getElementById('tree-explode-section');
    if (explodeSec) {
      explodeSec.style.display = bodyCount > 1 ? 'block' : 'none';
    }

    ensureTreeSearchBar(container);
    bindBatchButtons();

    if (bodyCount === 0) {
      container.innerHTML = '<div style="color:#64748b; font-size:11px; text-align:center; padding:16px;">No 3D solids in model</div>';
      return;
    }

    var assemblyTree = assemblyTreeArg || storeGet('assemblyTree', null);
    if (assemblyTreeArg) {
      storeSet('assemblyTree', assemblyTreeArg);
    }

    var bodyById = new Map();
    for (var bIdx = 0; bIdx < bodies.length; bIdx++) {
      bodyById.set(bodies[bIdx].id, bodies[bIdx]);
    }

    if (assemblyTree && hasHierarchyDepth(assemblyTree)) {
      var renderedBodyIds = new Set();
      container.appendChild(renderSubAssemblyNode(assemblyTree, bodyById, renderedBodyIds, 0));
      // Append any remaining bodies not referenced in assemblyTree
      for (var r = 0; r < bodies.length; r++) {
        if (!renderedBodyIds.has(bodies[r].id)) {
          container.appendChild(createBodyNodeElement(bodies[r]));
        }
      }
    } else {
      for (var f = 0; f < bodies.length; f++) {
        container.appendChild(createBodyNodeElement(bodies[f]));
      }
    }

    var searchInput = document.getElementById('tree-search-input');
    if (searchInput && searchInput.value) {
      filterTreeNodes(searchInput.value);
    }
  }

  function renderFacesSubList(bodyId, container) {
    var b = findBodyById(bodyId);
    if (!b || !b.data || !b.data.brepFaces) return;
    var faces = b.data.brepFaces;
    var maxInitial = 25;
    var listToRender = faces.slice(0, maxInitial);

    function createFaceItem(face) {
      var selectedFaceInfo = storeGet('selectedFaceInfo', null);
      var fItem = document.createElement('div');
      fItem.className = 'tree-face-item';
      fItem.dataset.bodyId = bodyId;
      fItem.dataset.faceId = face.id;
      if (selectedFaceInfo && selectedFaceInfo.bodyId === bodyId && selectedFaceInfo.faceId === face.id) {
        fItem.classList.add('active');
      }
      var areaStr = formatAreaSafe(face.areaMm2);
      fItem.innerHTML = '<span>Face #' + escapeHtml(face.id) + '</span> <span style="color:#64748b;">' + escapeHtml(areaStr) + '</span>';

      fItem.addEventListener('mouseenter', function () {
        previewFaceInScene(bodyId, face);
      });
      fItem.addEventListener('mouseleave', function () {
        clearFacePreview();
      });
      fItem.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        var curFace = storeGet('selectedFaceInfo', null);
        if (curFace && curFace.bodyId === bodyId && curFace.faceId === face.id) {
          deselectFace();
          notifyToast('Deselected Face #' + face.id);
        } else {
          selectAndFocusFace(bodyId, face, fItem);
        }
      });
      return fItem;
    }

    for (var i = 0; i < listToRender.length; i++) {
      container.appendChild(createFaceItem(listToRender[i]));
    }

    if (faces.length > maxInitial) {
      var moreItem = document.createElement('div');
      moreItem.className = 'tree-face-item';
      moreItem.style.color = '#38bdf8';
      moreItem.style.fontWeight = '600';
      moreItem.innerText = '+ ' + (faces.length - maxInitial) + ' more faces...';
      moreItem.addEventListener('click', function (e) {
        if (e.stopPropagation) e.stopPropagation();
        moreItem.remove();
        for (var j = maxInitial; j < faces.length; j++) {
          container.appendChild(createFaceItem(faces[j]));
        }
      });
      container.appendChild(moreItem);
    }
  }

  function setBodyVisibility(bodyId, visible) {
    var b = findBodyById(bodyId);
    if (!b) return;

    var isolatedBodyId = storeGet('isolatedBodyId', null);
    var currentlyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    var targetVisible = (visible !== undefined) ? Boolean(visible) : !currentlyVisible;

    if (isolatedBodyId !== null) {
      // Exit isolation cleanly while syncing every body's visibility so Eye and Isolate never desync
      var bodies = getBodies();
      for (var i = 0; i < bodies.length; i++) {
        var item = bodies[i];
        if (!item) continue;
        if (item.id === bodyId) {
          item.isHidden = !targetVisible;
          if (item.mesh) item.mesh.visible = targetVisible;
        } else {
          var keepVis = (item.id === isolatedBodyId);
          item.isHidden = !keepVis;
          if (item.mesh) item.mesh.visible = keepVis;
        }
        syncBodyMeshUserData(item);
        syncBodyTrailVisibility(item);
      }
      storeSet('isolatedBodyId', null);
      hideIsolateBanner();
      updateAllTreeNodes();
    } else {
      b.isHidden = !targetVisible;
      if (b.mesh) b.mesh.visible = targetVisible;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
      updateTreeItemState(bodyId);
    }

    storeEmit('visibilityChanged', {
      bodyId: bodyId,
      visible: targetVisible,
      isolatedBodyId: storeGet('isolatedBodyId', null)
    });
    storeEmit('renderRequested', { reason: 'bodyVisibility' });
  }

  function showAllBodies() {
    var bodies = getBodies();
    storeSet('isolatedBodyId', null);
    hideIsolateBanner();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b) continue;
      b.isHidden = false;
      if (b.mesh) b.mesh.visible = true;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    storeEmit('visibilityChanged', { action: 'showAll', isolatedBodyId: null });
    storeEmit('renderRequested', { reason: 'showAllBodies' });
  }

  function hideOtherBodies(bodyId) {
    var target = findBodyById(bodyId);
    if (!target) return;
    var bodies = getBodies();
    storeSet('isolatedBodyId', null);
    hideIsolateBanner();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b) continue;
      var keep = (b.id === bodyId);
      b.isHidden = !keep;
      if (b.mesh) b.mesh.visible = keep;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    storeEmit('visibilityChanged', { action: 'hideOthers', bodyId: bodyId, isolatedBodyId: null });
    storeEmit('renderRequested', { reason: 'hideOtherBodies' });
  }

  function setBodyGhostMode(bodyId, enableGhost) {
    var b = findBodyById(bodyId);
    if (!b) return;
    b.isGhosted = (enableGhost !== undefined) ? Boolean(enableGhost) : !b.isGhosted;

    var mats = getBodyMaterials(b);
    for (var i = 0; i < mats.length; i++) {
      var mat = mats[i];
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

    if (b.mesh) {
      b.mesh.renderOrder = b.isGhosted ? 10 : 0;
    }
    if (b.edgeMesh && b.edgesMat) {
      b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
    }

    syncBodyMeshUserData(b);
    updateTreeItemState(bodyId);
    storeEmit('ghostChanged', { bodyId: bodyId, isGhosted: b.isGhosted });
    storeEmit('renderRequested', { reason: 'bodyGhost' });
  }

  function solidAllBodies() {
    var bodies = getBodies();
    for (var i = 0; i < bodies.length; i++) {
      if (bodies[i] && bodies[i].isGhosted) {
        setBodyGhostMode(bodies[i].id, false);
      }
    }
  }

  function isolateBody(bodyId) {
    var isolatedBodyId = storeGet('isolatedBodyId', null);
    if (isolatedBodyId === bodyId) {
      resetBodyIsolation();
      return;
    }
    storeSet('isolatedBodyId', bodyId);
    var bodies = getBodies();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b) continue;
      if (b.mesh) b.mesh.visible = (b.id === bodyId);
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    zoomToBody(bodyId);
    showIsolateBanner(bodyId);
    updateAllTreeNodes();
    storeEmit('visibilityChanged', { action: 'isolate', bodyId: bodyId, isolatedBodyId: bodyId });
    storeEmit('renderRequested', { reason: 'isolateBody' });
  }

  function resetBodyIsolation() {
    storeSet('isolatedBodyId', null);
    var bodies = getBodies();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b) continue;
      if (b.mesh) b.mesh.visible = !b.isHidden;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    hideIsolateBanner();
    updateAllTreeNodes();
    storeEmit('visibilityChanged', { action: 'resetIsolation', isolatedBodyId: null });
    storeEmit('renderRequested', { reason: 'resetIsolation' });
  }

  function zoomToBody(bodyId) {
    var b = findBodyById(bodyId);
    var camera = storeGet('camera', null);
    var controls = storeGet('controls', null);
    if (!b || !b.mesh || !camera || !controls || typeof THREE === 'undefined') return;

    var box = getBodyBoundingBox(b);
    if (!box || box.isEmpty()) return;
    var center = box.getCenter(new THREE.Vector3());
    var size = box.getSize(new THREE.Vector3());
    var maxDim = Math.max(size.x, size.y, size.z, 0.001);

    var dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.lengthSq() < 0.1) dir.set(1, 1, 1).normalize();

    var dist;
    var targetZoom = null;
    if (camera.isOrthographicCamera) {
      dist = Math.max(camera.position.distanceTo(controls.target), maxDim * 2, 10);
      var frustumW = Math.abs(camera.right - camera.left) || 1;
      var frustumH = Math.abs(camera.top - camera.bottom) || 1;
      targetZoom = Math.max(0.05, Math.min(Math.min(frustumW, frustumH) / (maxDim * 1.6), 100));
    } else {
      var vFovRad = THREE.MathUtils.degToRad(camera.fov);
      dist = (maxDim / 2) / Math.tan(vFovRad / 2);
      dist = Math.max(dist * 1.6, 5);
    }

    var newPos = center.clone().add(dir.multiplyScalar(dist));
    if (typeof window !== 'undefined' && typeof window.tweenCamera === 'function') {
      window.tweenCamera(newPos, center, camera.up, 350, targetZoom);
    }
  }

  function setEmissiveOnBody(b, hexColor) {
    if (!b || typeof THREE === 'undefined') return;
    var mats = getBodyMaterials(b);
    for (var i = 0; i < mats.length; i++) {
      if (mats[i] && mats[i].emissive) {
        mats[i].emissive.setHex(hexColor);
      }
    }
  }

  function previewBodyInScene(bodyId) {
    if (storeGet('selectedBodyId', null) === bodyId) return;
    clearBodyPreview();
    var b = findBodyById(bodyId);
    if (!b) return;
    storeSet('previewBodyId', bodyId);
    setEmissiveOnBody(b, 0x004466);
    if (b.edgesMat && b.edgesMat.color) {
      b.edgesMat.color.setHex(0x00f0ff);
      b.edgesMat.opacity = 1.0;
    }
    storeEmit('renderRequested', { reason: 'previewBody' });
  }

  function clearBodyPreview() {
    var previewBodyId = storeGet('previewBodyId', null);
    var selectedBodyId = storeGet('selectedBodyId', null);
    if (previewBodyId !== null) {
      var b = findBodyById(previewBodyId);
      if (b && selectedBodyId !== previewBodyId) {
        setEmissiveOnBody(b, 0x000000);
        if (b.edgesMat && b.edgesMat.color) {
          b.edgesMat.color.setHex(0x14171d);
          b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
        }
      }
      storeSet('previewBodyId', null);
      storeEmit('renderRequested', { reason: 'clearBodyPreview' });
    }
  }

  function selectAndFocusBody(bodyId) {
    clearBodyPreview();

    if (storeGet('selectedBodyId', null) === bodyId) {
      deselectBody();
      var prevB = findBodyById(bodyId);
      notifyToast('Deselected ' + (prevB ? prevB.name : 'Body'));
      return;
    }

    deselectFace();
    deselectBody();

    var b = findBodyById(bodyId);
    if (!b) return;

    if (b.isHidden || (b.mesh && !b.mesh.visible)) {
      setBodyVisibility(bodyId, true);
    }

    storeSet('selectedBodyId', bodyId);
    setEmissiveOnBody(b, 0x004d73);
    if (b.edgesMat && b.edgesMat.color) {
      b.edgesMat.color.setHex(0x00f0ff);
      b.edgesMat.opacity = 1.0;
    }

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach(function (el) { el.classList.remove('active-body'); });
      var node = document.getElementById('tree-node-' + bodyId);
      if (node) node.classList.add('active-body');
    }

    var volVal = (b.data && b.data.volumeMm3) || 0;
    var volCm3 = (volVal / 1000.0).toFixed(1);
    var facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    notifyToast('Selected Body: ' + b.name + ' | ' + volCm3 + ' cm³ (' + facesCount + ' Faces)');

    zoomToBody(bodyId);
    storeEmit('selectionChanged', { type: 'body', bodyId: bodyId, faceId: null });
    storeEmit('renderRequested', { reason: 'selectBody' });
  }

  function deselectBody() {
    var selectedBodyId = storeGet('selectedBodyId', null);
    if (selectedBodyId !== null) {
      var b = findBodyById(selectedBodyId);
      if (b) {
        setEmissiveOnBody(b, 0x000000);
        if (b.edgesMat && b.edgesMat.color) {
          b.edgesMat.color.setHex(0x14171d);
          b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
        }
      }
      storeSet('selectedBodyId', null);
      storeEmit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      storeEmit('renderRequested', { reason: 'deselectBody' });
    }
    clearBodyPreview();
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach(function (el) { el.classList.remove('active-body'); });
    }
  }

  function highlightBodyInScene(bodyId, enable) {
    if (enable) previewBodyInScene(bodyId);
    else clearBodyPreview();
  }

  /**
   * Dispose a highlight group safely, deduplicating shared geometries and materials
   * so shared `edgeGeom` instances are NEVER disposed twice.
   */
  function disposeHighlightGroup(group) {
    if (!group) return;
    var scene = storeGet('scene', null);
    if (scene && typeof scene.remove === 'function') {
      scene.remove(group);
    }
    var disposedGeoms = new Set();
    var disposedMats = new Set();
    if (typeof group.traverse === 'function') {
      group.traverse(function (child) {
        if (child.geometry && !disposedGeoms.has(child.geometry)) {
          disposedGeoms.add(child.geometry);
          if (typeof child.geometry.dispose === 'function') {
            child.geometry.dispose();
          }
        }
        if (child.material) {
          var mats = Array.isArray(child.material) ? child.material : [child.material];
          for (var i = 0; i < mats.length; i++) {
            if (mats[i] && !disposedMats.has(mats[i])) {
              disposedMats.add(mats[i]);
              if (typeof mats[i].dispose === 'function') {
                mats[i].dispose();
              }
            }
          }
        }
      });
    }
  }

  function forEachFaceTriangle(face, posAttr, idxAttr, callback) {
    var numTris = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
    if (face.triangles && face.triangles.length > 0) {
      for (var k = 0; k < face.triangles.length; k++) {
        var t = face.triangles[k];
        if (t < 0 || t >= numTris) continue;
        var i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
        var i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
        var i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
        callback(i0, i1, i2);
      }
    } else {
      for (var t2 = face.first; t2 <= face.last && t2 < numTris; t2++) {
        var j0 = idxAttr ? idxAttr.getX(t2 * 3) : t2 * 3;
        var j1 = idxAttr ? idxAttr.getX(t2 * 3 + 1) : t2 * 3 + 1;
        var j2 = idxAttr ? idxAttr.getX(t2 * 3 + 2) : t2 * 3 + 2;
        callback(j0, j1, j2);
      }
    }
  }

  function createFaceHighlightGroup(bodyId, face, isPersistent) {
    var b = findBodyById(bodyId);
    if (!b || !b.mesh || !b.mesh.geometry || typeof THREE === 'undefined') return null;

    var fullGeom = b.mesh.geometry;
    var posAttr = fullGeom.attributes && fullGeom.attributes.position;
    var idxAttr = fullGeom.index;
    if (!posAttr) return null;

    var subIdx = [];
    var edgeMap = new Map();

    function addFaceEdge(v0, v1) {
      var min = v0 < v1 ? v0 : v1;
      var max = v0 < v1 ? v1 : v0;
      var key = min + '_' + max;
      var entry = edgeMap.get(key);
      if (entry) {
        entry.count++;
      } else {
        edgeMap.set(key, { a: min, b: max, count: 1 });
      }
    }

    forEachFaceTriangle(face, posAttr, idxAttr, function (i0, i1, i2) {
      subIdx.push(i0, i1, i2);
      addFaceEdge(i0, i1);
      addFaceEdge(i1, i2);
      addFaceEdge(i2, i0);
    });
    if (subIdx.length === 0) return null;

    var group = new THREE.Group();
    group.name = isPersistent ? 'selected_face_highlight' : 'preview_face_highlight';

    var hGeom = new THREE.BufferGeometry();
    hGeom.setAttribute('position', posAttr);
    hGeom.setIndex(new THREE.BufferAttribute(new Uint32Array(subIdx), 1));

    var fillColor = isPersistent ? 0x00f0ff : 0x38bdf8;
    var fillMat = new THREE.MeshBasicMaterial({
      color: fillColor,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: isPersistent ? 0.65 : 0.45,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    var faceMesh = new THREE.Mesh(hGeom, fillMat);
    faceMesh.renderOrder = 998;
    group.add(faceMesh);

    var boundaryIndices = [];
    edgeMap.forEach(function (edge) {
      if (edge.count === 1) {
        boundaryIndices.push(edge.a, edge.b);
      }
    });

    if (boundaryIndices.length > 0) {
      var edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute('position', posAttr);
      edgeGeom.setIndex(new THREE.BufferAttribute(new Uint32Array(boundaryIndices), 1));

      var edgeMat = new THREE.LineBasicMaterial({
        color: 0x00ffff,
        linewidth: 2,
        transparent: true,
        opacity: 0.95,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4
      });
      var edgeLines = new THREE.LineSegments(edgeGeom, edgeMat);
      edgeLines.renderOrder = 999;
      group.add(edgeLines);

      var ghostMat = new THREE.LineBasicMaterial({
        color: 0x00ffff,
        transparent: true,
        opacity: 0.25,
        depthTest: false
      });
      var ghostLines = new THREE.LineSegments(edgeGeom, ghostMat);
      ghostLines.renderOrder = 997;
      group.add(ghostLines);
    }

    getBodyWorldMatrix(b, group.matrix);
    group.matrixAutoUpdate = false;

    return group;
  }

  function previewFaceInScene(bodyId, face) {
    var selectedFaceInfo = storeGet('selectedFaceInfo', null);
    if (selectedFaceInfo && selectedFaceInfo.bodyId === bodyId && selectedFaceInfo.faceId === face.id) {
      return;
    }
    clearFacePreview();
    var grp = createFaceHighlightGroup(bodyId, face, false);
    storeSet('previewFaceGroup', grp);
    var scene = storeGet('scene', null);
    if (grp && scene) {
      scene.add(grp);
      storeEmit('renderRequested', { reason: 'previewFace' });
    }
  }

  function clearFacePreview() {
    var previewFaceGroup = storeGet('previewFaceGroup', null);
    if (previewFaceGroup) {
      disposeHighlightGroup(previewFaceGroup);
      storeSet('previewFaceGroup', null);
      storeEmit('renderRequested', { reason: 'clearFacePreview' });
    }
  }

  function deselectFace() {
    var selectedFaceGroup = storeGet('selectedFaceGroup', null);
    var previewFaceGroup = storeGet('previewFaceGroup', null);
    var hadSelection = Boolean(storeGet('selectedFaceInfo', null) || selectedFaceGroup);

    if (selectedFaceGroup) {
      disposeHighlightGroup(selectedFaceGroup);
      storeSet('selectedFaceGroup', null);
    }
    if (previewFaceGroup) {
      disposeHighlightGroup(previewFaceGroup);
      storeSet('previewFaceGroup', null);
    }
    storeSet('selectedFaceInfo', null);

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach(function (el) { el.classList.remove('active'); });
    }
    if (hadSelection) {
      storeEmit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      storeEmit('renderRequested', { reason: 'deselectFace' });
    }
  }

  function selectAndFocusFace(bodyId, face, fItem) {
    clearFacePreview();
    deselectBody();

    var b = findBodyById(bodyId);
    if (b && (b.isHidden || (b.mesh && !b.mesh.visible))) {
      setBodyVisibility(bodyId, true);
    }

    var prevSelectedGroup = storeGet('selectedFaceGroup', null);
    if (prevSelectedGroup) {
      disposeHighlightGroup(prevSelectedGroup);
      storeSet('selectedFaceGroup', null);
    }

    storeSet('selectedFaceInfo', { bodyId: bodyId, faceId: face.id });
    var nextGroup = createFaceHighlightGroup(bodyId, face, true);
    storeSet('selectedFaceGroup', nextGroup);
    var scene = storeGet('scene', null);
    if (nextGroup && scene) {
      scene.add(nextGroup);
    }

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach(function (el) { el.classList.remove('active'); });
      if (fItem) {
        fItem.classList.add('active');
      } else {
        var target = document.querySelector('.tree-face-item[data-body-id="' + bodyId + '"][data-face-id="' + face.id + '"]');
        if (target) target.classList.add('active');
      }
    }

    var faceAreaStr = formatAreaSafe(face.areaMm2);
    notifyToast('Selected Face #' + face.id + ' | ' + faceAreaStr + ' (' + face.triangleCount + ' Tri)');

    focusOnFace(bodyId, face);
    storeEmit('selectionChanged', { type: 'face', bodyId: bodyId, faceId: face.id });
    storeEmit('renderRequested', { reason: 'selectFace' });
  }

  function highlightFaceInScene(bodyId, face) {
    selectAndFocusFace(bodyId, face, null);
  }

  /**
   * Focus camera onto a B-Rep face with ZERO per-triangle / per-vertex Vector3 clone churn.
   */
  function focusOnFace(bodyId, face) {
    var b = findBodyById(bodyId);
    var camera = storeGet('camera', null);
    var controls = storeGet('controls', null);
    if (!b || !b.mesh || !b.mesh.geometry || !camera || !controls || typeof THREE === 'undefined') return;

    var fullGeom = b.mesh.geometry;
    var posAttr = fullGeom.attributes && fullGeom.attributes.position;
    var idxAttr = fullGeom.index;
    if (!posAttr) return;

    var totalArea = 0;
    var vertCount = 0;
    var centroidSum = new THREE.Vector3();
    var fallbackSum = new THREE.Vector3();
    var normalSum = new THREE.Vector3();
    var vA = new THREE.Vector3();
    var vB = new THREE.Vector3();
    var vC = new THREE.Vector3();
    var edgeAB = new THREE.Vector3();
    var edgeAC = new THREE.Vector3();
    var triNormal = new THREE.Vector3();
    var triCenter = new THREE.Vector3();
    var firstTriNormal = new THREE.Vector3();
    var hasFirstTriNormal = false;

    // Pass 1: Area-weighted centroid and normal with zero allocations inside the loop
    forEachFaceTriangle(face, posAttr, idxAttr, function (i0, i1, i2) {
      vA.fromBufferAttribute(posAttr, i0);
      vB.fromBufferAttribute(posAttr, i1);
      vC.fromBufferAttribute(posAttr, i2);

      fallbackSum.add(vA).add(vB).add(vC);
      vertCount += 3;

      edgeAB.subVectors(vB, vA);
      edgeAC.subVectors(vC, vA);
      triNormal.crossVectors(edgeAB, edgeAC);
      var doubleArea = triNormal.length();

      if (doubleArea > 1e-10) {
        var area = doubleArea * 0.5;
        totalArea += area;
        normalSum.add(triNormal);
        triCenter.copy(vA).add(vB).add(vC).multiplyScalar(area / 3.0);
        centroidSum.add(triCenter);
        if (!hasFirstTriNormal) {
          firstTriNormal.copy(triNormal).divideScalar(doubleArea);
          hasFirstTriNormal = true;
        }
      }
    });

    if (vertCount === 0) return;

    var faceCenterLocal = new THREE.Vector3();
    if (totalArea > 1e-10) {
      faceCenterLocal.copy(centroidSum).multiplyScalar(1.0 / totalArea);
    } else {
      faceCenterLocal.copy(fallbackSum).multiplyScalar(1.0 / vertCount);
    }

    var faceNormalLocal = new THREE.Vector3(0, 1, 0);
    if (normalSum.lengthSq() > 1e-10) {
      faceNormalLocal.copy(normalSum).normalize();
    } else if (hasFirstTriNormal) {
      faceNormalLocal.copy(firstTriNormal);
    }

    var worldMat = getBodyWorldMatrix(b, new THREE.Matrix4());
    var worldCenter = faceCenterLocal.clone().applyMatrix4(worldMat);
    var worldNormal = faceNormalLocal.clone().transformDirection(worldMat).normalize();

    // Pass 2: Compute max bounding radius in world space reusing scratch vector (zero clone churn)
    var maxRadiusSq = 0;
    forEachFaceTriangle(face, posAttr, idxAttr, function (i0, i1, i2) {
      vA.fromBufferAttribute(posAttr, i0).applyMatrix4(worldMat);
      var d0 = vA.distanceToSquared(worldCenter);
      if (d0 > maxRadiusSq) maxRadiusSq = d0;

      vB.fromBufferAttribute(posAttr, i1).applyMatrix4(worldMat);
      var d1 = vB.distanceToSquared(worldCenter);
      if (d1 > maxRadiusSq) maxRadiusSq = d1;

      vC.fromBufferAttribute(posAttr, i2).applyMatrix4(worldMat);
      var d2 = vC.distanceToSquared(worldCenter);
      if (d2 > maxRadiusSq) maxRadiusSq = d2;
    });
    var maxRadius = Math.max(Math.sqrt(maxRadiusSq), 2.0);

    var currentModelDistance = (typeof window !== 'undefined' && typeof window.currentModelDistance === 'number')
      ? window.currentModelDistance
      : 0;

    var dist;
    var targetZoom = null;
    if (camera.isOrthographicCamera) {
      dist = Math.max(camera.position.distanceTo(controls.target), maxRadius * 3, 12.0);
      if (currentModelDistance > 0) {
        dist = Math.min(dist, currentModelDistance * 2.0);
      }
      var frustumW = Math.abs(camera.right - camera.left) || 1;
      var frustumH = Math.abs(camera.top - camera.bottom) || 1;
      targetZoom = Math.max(0.05, Math.min(Math.min(frustumW, frustumH) / (maxRadius * 2 * 1.4), 100));
    } else {
      var vFovRad = THREE.MathUtils.degToRad(camera.fov || 45);
      var aspect = camera.aspect || ((typeof window !== 'undefined' && window.innerHeight) ? (window.innerWidth / window.innerHeight) : 1.0);
      var tanHalfFov = Math.tan(vFovRad / 2);
      var effectiveTan = Math.min(tanHalfFov, tanHalfFov * aspect);
      dist = (maxRadius / effectiveTan) * 1.75;
      dist = Math.max(dist, 12.0);
      if (currentModelDistance > 0) {
        dist = Math.min(dist, currentModelDistance * 2.0);
      }
    }

    var targetPos;
    if (worldNormal.lengthSq() > 0.5) {
      targetPos = worldCenter.clone().addScaledVector(worldNormal, dist);
    } else {
      var dir = camera.position.clone().sub(controls.target).normalize();
      if (dir.lengthSq() < 0.1) dir.set(1, 1, 1).normalize();
      targetPos = worldCenter.clone().addScaledVector(dir, dist);
    }

    var targetUp = new THREE.Vector3(0, 1, 0);
    if (Math.abs(worldNormal.y) > 0.90) {
      targetUp.set(0, 0, worldNormal.y > 0 ? -1 : 1);
    } else {
      targetUp.addScaledVector(worldNormal, -worldNormal.dot(targetUp)).normalize();
      if (targetUp.lengthSq() < 0.1) {
        targetUp.set(0, 1, 0);
      }
    }

    if (typeof window !== 'undefined' && typeof window.tweenCamera === 'function') {
      window.tweenCamera(targetPos, worldCenter, targetUp, 450, targetZoom);
    }
  }

  function updateTreeItemState(bodyId) {
    if (typeof document === 'undefined') return;
    var b = findBodyById(bodyId);
    if (!b) return;
    var node = document.getElementById('tree-node-' + bodyId);
    if (!node) return;

    var isolatedBodyId = storeGet('isolatedBodyId', null);
    var isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;

    node.classList.toggle('hidden-body', !isEffectivelyVisible);
    node.classList.toggle('isolated', isolatedBodyId === b.id);

    var swatch = node.querySelector('.tree-color-swatch');
    if (swatch) {
      swatch.style.backgroundColor = getBodySwatchHex(b);
    }

    var btnVis = node.querySelector('.btn-tree-vis');
    if (btnVis) {
      btnVis.innerHTML = isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
      btnVis.classList.toggle('active', isEffectivelyVisible);
    }

    var btnGhost = node.querySelector('.btn-tree-ghost');
    if (btnGhost) {
      btnGhost.classList.toggle('active', Boolean(b.isGhosted));
    }

    var btnIso = node.querySelector('.btn-tree-isolate');
    if (btnIso) {
      btnIso.classList.toggle('active', isolatedBodyId === b.id);
    }
  }

  function updateAllTreeNodes() {
    var bodies = getBodies();
    for (var i = 0; i < bodies.length; i++) {
      if (bodies[i]) updateTreeItemState(bodies[i].id);
    }
  }

  function showIsolateBanner(bodyId) {
    if (typeof document === 'undefined') return;
    var banner = document.getElementById('isolate-banner');
    var nameEl = document.getElementById('isolate-body-name');
    var b = findBodyById(bodyId);
    if (banner && nameEl && b) {
      nameEl.innerText = b.name;
      banner.style.display = 'flex';
    }
  }

  function hideIsolateBanner() {
    if (typeof document === 'undefined') return;
    var banner = document.getElementById('isolate-banner');
    if (banner) banner.style.display = 'none';
  }

  var AssemblyTreeApi = {
    escapeHtml: escapeHtml,
    toggleTreePanel: toggleTreePanel,
    buildModelTree: buildModelTree,
    filterTreeNodes: filterTreeNodes,
    renderFacesSubList: renderFacesSubList,
    setBodyVisibility: setBodyVisibility,
    showAllBodies: showAllBodies,
    hideOtherBodies: hideOtherBodies,
    setBodyGhostMode: setBodyGhostMode,
    solidAllBodies: solidAllBodies,
    isolateBody: isolateBody,
    resetBodyIsolation: resetBodyIsolation,
    zoomToBody: zoomToBody,
    previewBodyInScene: previewBodyInScene,
    clearBodyPreview: clearBodyPreview,
    selectAndFocusBody: selectAndFocusBody,
    deselectBody: deselectBody,
    highlightBodyInScene: highlightBodyInScene,
    disposeHighlightGroup: disposeHighlightGroup,
    createFaceHighlightGroup: createFaceHighlightGroup,
    previewFaceInScene: previewFaceInScene,
    clearFacePreview: clearFacePreview,
    deselectFace: deselectFace,
    selectAndFocusFace: selectAndFocusFace,
    highlightFaceInScene: highlightFaceInScene,
    focusOnFace: focusOnFace,
    updateTreeItemState: updateTreeItemState,
    updateAllTreeNodes: updateAllTreeNodes,
    showIsolateBanner: showIsolateBanner,
    hideIsolateBanner: hideIsolateBanner
  };

  if (typeof window !== 'undefined') {
    window.AssemblyTree = AssemblyTreeApi;
    window.escapeHtml = escapeHtml;
    window.SecurityUtils = window.SecurityUtils || {};
    window.SecurityUtils.escapeHtml = escapeHtml;
    window.toggleTreePanel = toggleTreePanel;
    window.buildModelTree = buildModelTree;
    window.filterTreeNodes = filterTreeNodes;
    window.renderFacesSubList = renderFacesSubList;
    window.setBodyVisibility = setBodyVisibility;
    window.showAllBodies = showAllBodies;
    window.hideOtherBodies = hideOtherBodies;
    window.setBodyGhostMode = setBodyGhostMode;
    window.solidAllBodies = solidAllBodies;
    window.isolateBody = isolateBody;
    window.resetBodyIsolation = resetBodyIsolation;
    window.zoomToBody = zoomToBody;
    window.previewBodyInScene = previewBodyInScene;
    window.clearBodyPreview = clearBodyPreview;
    window.selectAndFocusBody = selectAndFocusBody;
    window.deselectBody = deselectBody;
    window.highlightBodyInScene = highlightBodyInScene;
    window.disposeHighlightGroup = disposeHighlightGroup;
    window.createFaceHighlightGroup = createFaceHighlightGroup;
    window.previewFaceInScene = previewFaceInScene;
    window.clearFacePreview = clearFacePreview;
    window.deselectFace = deselectFace;
    window.selectAndFocusFace = selectAndFocusFace;
    window.highlightFaceInScene = highlightFaceInScene;
    window.focusOnFace = focusOnFace;
    window.updateTreeItemState = updateTreeItemState;
    window.updateAllTreeNodes = updateAllTreeNodes;
    window.showIsolateBanner = showIsolateBanner;
    window.hideIsolateBanner = hideIsolateBanner;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AssemblyTreeApi;
  }
})(typeof self !== 'undefined' ? self : this);
