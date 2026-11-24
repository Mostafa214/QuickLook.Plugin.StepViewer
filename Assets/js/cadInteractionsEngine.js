/**
 * STP-Quicklook v3.1: 3D Viewport Interactions & Assembly BOM Engine
 * - 3D Viewport Right-Click Context Menu (<4px drag guard, Measure-mode non-interference, XSS-safe)
 * - Smart Ghost-on-Hover (Alt + Hover X-Ray with WeakMap material preservation)
 * - Assembly BOM Export (multi-unit envelope, RFC 4180 CSV + formula-injection neutralization, TSV clipboard)
 * - Clean init() / dispose() lifecycle
 */
(function (rootScope) {
  'use strict';

  var DRAG_THRESHOLD_PX = 4;
  var HOVER_GHOST_OPACITY = 0.18;
  var MENU_ID = 'cad-context-menu';
  var VIEWPORT_MARGIN_PX = 8;

  var FALLBACK_UNIT_FACTORS = {
    mm: { factor: 1, decimals: 2 },
    cm: { factor: 0.1, decimals: 2 },
    m: { factor: 0.001, decimals: 4 },
    in: { factor: 1 / 25.4, decimals: 3 },
    ft: { factor: 1 / 304.8, decimals: 4 }
  };

  // Crisp 1.5px stroke inline SVGs (zero emojis)
  var ICONS = {
    hide: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
    isolate: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>',
    ghost: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="12" height="12" rx="1.5" stroke-dasharray="3 2"/></svg>',
    focus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
    appearance: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="9.5" cy="9.5" r="1.2" fill="currentColor"/><circle cx="14.5" cy="9.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="14" r="1.2" fill="currentColor"/><path d="M14 14.5a2 2 0 0 0 2 2h2"/></svg>',
    showAll: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
  };

  // =========================================================================
  // Runtime & Store Helpers
  // =========================================================================

  function getWin() {
    if (typeof window !== 'undefined' && window !== null) return window;
    return rootScope || {};
  }

  function getDoc() {
    if (typeof document !== 'undefined' && document !== null) return document;
    var win = getWin();
    return win.document || null;
  }

  function getThree() {
    if (typeof THREE !== 'undefined' && THREE !== null) return THREE;
    var win = getWin();
    return win.THREE || null;
  }

  function getStore() {
    var win = getWin();
    return win.CadStore || null;
  }

  function storeGet(key, fallback) {
    var store = getStore();
    if (store && typeof store.get === 'function') {
      var val = store.get(key);
      if (val !== undefined) return val;
    }
    var win = getWin();
    if (win[key] !== undefined) return win[key];
    return fallback;
  }

  function isMeasureActiveNow() {
    var storeVal = storeGet('isMeasureActive', false);
    var win = getWin();
    return Boolean(storeVal || win.isMeasureActive);
  }

  function getModelBodies() {
    var list = storeGet('modelBodies', null);
    if (!Array.isArray(list)) {
      var win = getWin();
      list = win.modelBodies;
    }
    return Array.isArray(list) ? list : [];
  }

  function getCamera() {
    return storeGet('camera', null) || getWin().camera || null;
  }

  function getRenderer() {
    return storeGet('renderer', null) || getWin().renderer || null;
  }

  function getSectionClipState() {
    var win = getWin();
    var active = Boolean(storeGet('isSectionActive', false) || win.isSectionActive);
    var plane = storeGet('sectionPlane', null) || win.sectionPlane || null;
    return { active: active, plane: plane };
  }

  function requestViewportRender(frames) {
    var win = getWin();
    if (typeof win.requestRender === 'function') {
      win.requestRender(frames || 2);
      return;
    }
    var store = getStore();
    if (store && typeof store.emit === 'function') {
      store.emit('renderRequested', { reason: 'cadInteractions' });
    }
  }

  function showUserToast(msg) {
    var win = getWin();
    if (typeof win.showToast === 'function') {
      win.showToast(msg);
    }
  }

  function resolveApiFn(fnName, namespaceName) {
    var win = getWin();
    if (typeof win[fnName] === 'function') return win[fnName];
    if (namespaceName && win[namespaceName] && typeof win[namespaceName][fnName] === 'function') {
      return win[namespaceName][fnName];
    }
    return null;
  }

  function getBodyMaterials(body) {
    if (!body) return [];
    if (body.mesh && body.mesh.material) {
      return Array.isArray(body.mesh.material) ? body.mesh.material : [body.mesh.material];
    }
    if (body.material) {
      return Array.isArray(body.material) ? body.material : [body.material];
    }
    return [];
  }

  function isBodyHidden(body) {
    if (!body || !body.mesh) return true;
    if (body.isHidden === true) return true;
    if (body.mesh.visible === false) return true;
    return false;
  }

  function hasAnyHiddenOrIsolatedBody() {
    var isolatedBodyId = storeGet('isolatedBodyId', null);
    if (isolatedBodyId !== null && isolatedBodyId !== undefined) return true;
    var bodies = getModelBodies();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b || !b.mesh) continue;
      if (b.isHidden === true || b.mesh.visible === false) return true;
    }
    return false;
  }

  // =========================================================================
  // Internal Module State
  // =========================================================================

  var isInitialized = false;
  var targetContainer = null;
  var unsubscribers = [];
  var menuElement = null;
  var isMenuOpen = false;
  var activeContextBody = null;

  var isAltHeld = false;
  var isPointerDragging = false;
  var activeHoverGhostedBody = null;
  var originalMaterialState = new WeakMap();
  var cachedRaycaster = null;

  var rightDown = {
    active: false,
    hasDown: false,
    moved: false,
    x: 0,
    y: 0
  };

  // =========================================================================
  // Raycasting Helper (Respects Visibility & Active Section Clipping Plane)
  // =========================================================================

  function raycastVisibleBody(clientX, clientY, containerEl) {
    var THREE_REF = getThree();
    var camera = getCamera();
    var el = containerEl || targetContainer;
    if (!THREE_REF || !camera || !el || typeof el.getBoundingClientRect !== 'function') {
      return null;
    }

    var rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;

    var bodies = getModelBodies();
    if (bodies.length === 0) return null;

    var pickableMeshes = [];
    var meshSet = new Set();
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      if (!b || !b.mesh || isBodyHidden(b)) continue;
      if (!meshSet.has(b.mesh)) {
        meshSet.add(b.mesh);
        pickableMeshes.push(b.mesh);
      }
    }
    if (pickableMeshes.length === 0) return null;

    if (!cachedRaycaster || !(cachedRaycaster instanceof THREE_REF.Raycaster)) {
      cachedRaycaster = new THREE_REF.Raycaster();
    }

    var ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    var ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    cachedRaycaster.setFromCamera(new THREE_REF.Vector2(ndcX, ndcY), camera);

    var hits = cachedRaycaster.intersectObjects(pickableMeshes, false);
    if (!hits || hits.length === 0) return null;

    var clip = getSectionClipState();
    for (var h = 0; h < hits.length; h++) {
      var hit = hits[h];
      if (!hit || !hit.object) continue;

      // Respect active section clipping plane (Three.js clips points with distanceToPoint < 0)
      if (clip.active && clip.plane && hit.point && typeof clip.plane.distanceToPoint === 'function') {
        if (clip.plane.distanceToPoint(hit.point) < -1e-4) {
          continue;
        }
      }

      var matchedBody = null;
      for (var j = 0; j < bodies.length; j++) {
        var cand = bodies[j];
        if (!cand || cand.mesh !== hit.object || isBodyHidden(cand)) continue;
        if (hit.object.isInstancedMesh && typeof hit.instanceId === 'number') {
          if (cand.instanceId === hit.instanceId) {
            matchedBody = cand;
            break;
          }
        } else {
          matchedBody = cand;
          break;
        }
      }

      if (matchedBody) {
        return { body: matchedBody, hit: hit };
      }
    }

    return null;
  }

  // =========================================================================
  // 1. 3D Viewport Right-Click Context Menu
  // =========================================================================

  function ensureMenuElement() {
    var doc = getDoc();
    if (!doc) return null;

    if (menuElement && menuElement.parentNode) {
      return menuElement;
    }

    var existing = typeof doc.getElementById === 'function' ? doc.getElementById(MENU_ID) : null;
    if (existing) {
      menuElement = existing;
      return menuElement;
    }

    var el = doc.createElement('div');
    el.id = MENU_ID;
    el.setAttribute('role', 'menu');
    el.setAttribute('tabindex', '-1');
    el.style.cssText = [
      'position:fixed',
      'display:none',
      'z-index:9500',
      'min-width:212px',
      'max-width:280px',
      'padding:4px 0',
      'background:var(--token-bg-panel-elevated, #1C2028)',
      'color:var(--token-text-primary, #F8FAFC)',
      'border:1px solid var(--token-border-medium, #323846)',
      'border-radius:var(--token-radius-md, 5px)',
      'box-shadow:var(--token-shadow-popover, 0 12px 32px rgba(0, 0, 0, 0.65))',
      'font-family:var(--token-font-sans, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
      'font-size:12px',
      'line-height:1.4',
      'user-select:none'
    ].join(';');

    if (doc.body && typeof doc.body.appendChild === 'function') {
      doc.body.appendChild(el);
    }
    menuElement = el;
    return menuElement;
  }

  function createMenuItemElement(doc, actionId, label, iconSvg, onActivate) {
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('data-action', actionId);
    btn.className = 'cad-ctx-item';
    btn.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:8px',
      'width:100%',
      'padding:6px 12px',
      'border:0',
      'background:transparent',
      'color:inherit',
      'font:inherit',
      'text-align:left',
      'cursor:pointer'
    ].join(';');

    var iconWrap = doc.createElement('span');
    iconWrap.className = 'cad-ctx-icon';
    iconWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--token-icon-stroke, #94A3B8);flex-shrink:0;';
    iconWrap.innerHTML = iconSvg;

    var textSpan = doc.createElement('span');
    textSpan.className = 'cad-ctx-label';
    textSpan.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    textSpan.textContent = label;

    btn.appendChild(iconWrap);
    btn.appendChild(textSpan);

    btn.addEventListener('mouseenter', function () {
      btn.style.background = 'var(--token-bg-item-hover, #232833)';
      iconWrap.style.color = 'var(--token-icon-stroke-hover, #F8FAFC)';
    });
    btn.addEventListener('mouseleave', function () {
      btn.style.background = 'transparent';
      iconWrap.style.color = 'var(--token-icon-stroke, #94A3B8)';
    });
    btn.addEventListener('click', function (evt) {
      if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
      onActivate(evt);
      closeContextMenu();
    });

    return btn;
  }

  function createMenuSeparator(doc) {
    var sep = doc.createElement('div');
    sep.setAttribute('role', 'separator');
    sep.className = 'cad-ctx-sep';
    sep.style.cssText = 'height:1px;margin:4px 0;background:var(--token-divider, #262B35);';
    return sep;
  }

  function invokeBodyAction(actionId, body, clickEvent, menuPos) {
    if (!body) return;
    var win = getWin();

    if (actionId === 'hide') {
      if (activeHoverGhostedBody === body) {
        restoreHoverGhost();
      }
      var hideFn = resolveApiFn('setBodyVisibility', 'AssemblyTree');
      if (hideFn) hideFn(body.id, false);
      return;
    }

    if (actionId === 'isolate') {
      var isoFn = resolveApiFn('isolateBody', 'AssemblyTree');
      if (isoFn) isoFn(body.id);
      return;
    }

    if (actionId === 'ghost') {
      // Restore temporary Alt+Hover ghost before toggling permanent ghost mode
      if (activeHoverGhostedBody === body) {
        restoreHoverGhost();
      }
      var ghostFn = resolveApiFn('setBodyGhostMode', 'AssemblyTree');
      if (ghostFn) ghostFn(body.id, !body.isGhosted);
      return;
    }

    if (actionId === 'focus') {
      var focusFn = resolveApiFn('focusOnBody', 'AssemblyTree') ||
        resolveApiFn('zoomToBody', 'AssemblyTree') ||
        resolveApiFn('selectAndFocusBody', 'AssemblyTree');
      if (focusFn) focusFn(body.id);
      return;
    }

    if (actionId === 'appearance') {
      var openColorFn = resolveApiFn('openColorPickerPopover', 'AppearancePopover');
      if (openColorFn) {
        var anchor = (clickEvent && clickEvent.currentTarget && typeof clickEvent.currentTarget.getBoundingClientRect === 'function')
          ? clickEvent.currentTarget
          : {
              clientX: menuPos ? menuPos.x : 0,
              clientY: menuPos ? menuPos.y : 0,
              getBoundingClientRect: function () {
                var px = menuPos ? menuPos.x : 0;
                var py = menuPos ? menuPos.y : 0;
                return { left: px, top: py, right: px, bottom: py, width: 0, height: 0 };
              }
            };
        openColorFn(body.id, anchor);
      }
      return;
    }

    if (actionId === 'show-all') {
      var showAllFn = resolveApiFn('showAllBodies', 'AssemblyTree');
      if (showAllFn) {
        showAllFn();
      } else {
        var resetIsoFn = resolveApiFn('resetBodyIsolation', 'AssemblyTree');
        if (resetIsoFn) resetIsoFn();
      }
      return;
    }
  }

  function clampMenuPosition(x, y, menuEl) {
    var win = getWin();
    var vw = (typeof win.innerWidth === 'number' && win.innerWidth > 0) ? win.innerWidth : 1280;
    var vh = (typeof win.innerHeight === 'number' && win.innerHeight > 0) ? win.innerHeight : 720;
    var rect = (menuEl && typeof menuEl.getBoundingClientRect === 'function') ? menuEl.getBoundingClientRect() : null;
    var menuW = (menuEl && menuEl.offsetWidth) || (rect && rect.width) || 224;
    var menuH = (menuEl && menuEl.offsetHeight) || (rect && rect.height) || 230;

    var maxLeft = Math.max(VIEWPORT_MARGIN_PX, vw - menuW - VIEWPORT_MARGIN_PX);
    var maxTop = Math.max(VIEWPORT_MARGIN_PX, vh - menuH - VIEWPORT_MARGIN_PX);

    var clampedX = Math.max(VIEWPORT_MARGIN_PX, Math.min(Number(x) || 0, maxLeft));
    var clampedY = Math.max(VIEWPORT_MARGIN_PX, Math.min(Number(y) || 0, maxTop));
    return { x: Math.round(clampedX), y: Math.round(clampedY) };
  }

  function openContextMenu(body, clientX, clientY) {
    var doc = getDoc();
    if (!doc || !body) return null;

    var menu = ensureMenuElement();
    if (!menu) return null;

    // Clear prior children safely
    while (menu.firstChild) {
      menu.removeChild(menu.firstChild);
    }

    // Header (strictly textContent — zero XSS)
    var header = doc.createElement('div');
    header.className = 'cad-ctx-header';
    header.style.cssText = [
      'padding:6px 12px 5px 12px',
      'font-size:11px',
      'font-weight:600',
      'letter-spacing:0.02em',
      'color:var(--token-text-muted, #94A3B8)',
      'overflow:hidden',
      'text-overflow:ellipsis',
      'white-space:nowrap'
    ].join(';');
    header.textContent = (body.name !== undefined && body.name !== null && String(body.name).length > 0)
      ? String(body.name)
      : 'Unnamed Part';
    menu.appendChild(header);
    menu.appendChild(createMenuSeparator(doc));

    var menuPos = { x: clientX, y: clientY };
    var actions = [
      { id: 'hide', label: 'Hide Part', icon: ICONS.hide },
      { id: 'isolate', label: 'Isolate Part', icon: ICONS.isolate },
      { id: 'ghost', label: 'Toggle Transparent', icon: ICONS.ghost },
      { id: 'focus', label: 'Zoom to Part', icon: ICONS.focus },
      { id: 'appearance', label: 'Change Appearance...', icon: ICONS.appearance }
    ];

    for (var i = 0; i < actions.length; i++) {
      (function (act) {
        var item = createMenuItemElement(doc, act.id, act.label, act.icon, function (evt) {
          invokeBodyAction(act.id, body, evt, menuPos);
        });
        menu.appendChild(item);
      })(actions[i]);
    }

    if (hasAnyHiddenOrIsolatedBody()) {
      menu.appendChild(createMenuSeparator(doc));
      var showAllItem = createMenuItemElement(doc, 'show-all', 'Show All Parts', ICONS.showAll, function (evt) {
        invokeBodyAction('show-all', body, evt, menuPos);
      });
      menu.appendChild(showAllItem);
    }

    menu.style.display = 'block';
    var clamped = clampMenuPosition(clientX, clientY, menu);
    menu.style.left = clamped.x + 'px';
    menu.style.top = clamped.y + 'px';

    activeContextBody = body;
    isMenuOpen = true;
    return menu;
  }

  function closeContextMenu() {
    if (menuElement) {
      menuElement.style.display = 'none';
    }
    activeContextBody = null;
    isMenuOpen = false;
  }

  // =========================================================================
  // 2. Smart Ghost-on-Hover (Alt + Hover X-Ray)
  // =========================================================================

  function applyHoverGhost(body) {
    if (!body || body.isGhosted === true || isBodyHidden(body)) return false;
    var mats = getBodyMaterials(body);
    if (mats.length === 0) return false;

    for (var i = 0; i < mats.length; i++) {
      var mat = mats[i];
      if (!mat) continue;
      if (!originalMaterialState.has(mat)) {
        originalMaterialState.set(mat, {
          transparent: Boolean(mat.transparent),
          opacity: (mat.opacity !== undefined) ? mat.opacity : 1.0,
          depthWrite: (mat.depthWrite !== undefined) ? Boolean(mat.depthWrite) : true
        });
      }
      mat.transparent = true;
      mat.opacity = HOVER_GHOST_OPACITY;
      mat.depthWrite = false;
      mat.needsUpdate = true;
    }

    activeHoverGhostedBody = body;
    requestViewportRender(2);
    return true;
  }

  function restoreHoverGhost() {
    if (!activeHoverGhostedBody) return false;
    var body = activeHoverGhostedBody;
    activeHoverGhostedBody = null;

    // Never clobber a body that has been permanently ghosted
    if (!body.isGhosted) {
      var mats = getBodyMaterials(body);
      for (var i = 0; i < mats.length; i++) {
        var mat = mats[i];
        if (!mat) continue;
        var saved = originalMaterialState.get(mat);
        if (saved) {
          mat.transparent = saved.transparent;
          mat.opacity = saved.opacity;
          mat.depthWrite = saved.depthWrite;
          mat.needsUpdate = true;
          originalMaterialState.delete(mat);
        }
      }
    } else {
      // Clear cached snapshot without touching permanent ghost material
      var permanentMats = getBodyMaterials(body);
      for (var j = 0; j < permanentMats.length; j++) {
        if (permanentMats[j]) originalMaterialState.delete(permanentMats[j]);
      }
    }

    requestViewportRender(2);
    return true;
  }

  function handleHoverGhostMove(e) {
    if (typeof e.altKey === 'boolean') {
      isAltHeld = e.altKey;
    }

    if (!isAltHeld || isPointerDragging || rightDown.active || isMeasureActiveNow() || getModelBodies().length <= 1) {
      if (activeHoverGhostedBody) {
        restoreHoverGhost();
      }
      return;
    }

    var hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
    if (!hitResult || !hitResult.body || hitResult.body.isGhosted === true || isBodyHidden(hitResult.body)) {
      if (activeHoverGhostedBody) {
        restoreHoverGhost();
      }
      return;
    }

    if (hitResult.body === activeHoverGhostedBody) {
      return;
    }

    restoreHoverGhost();
    applyHoverGhost(hitResult.body);
  }

  // =========================================================================
  // 3. Assembly BOM Export (Rows, RFC 4180 CSV, Clipboard TSV)
  // =========================================================================

  function convertMmToUnit(mm, unit) {
    var store = getStore();
    if (store && typeof store.convertFromMm === 'function') {
      return store.convertFromMm(mm, unit);
    }
    var win = getWin();
    if (typeof win.convertFromMm === 'function') {
      return win.convertFromMm(mm, unit);
    }
    var u = String(unit || 'mm').trim().toLowerCase();
    var meta = FALLBACK_UNIT_FACTORS[u] || FALLBACK_UNIT_FACTORS.mm;
    var n = Number(mm);
    return isFinite(n) ? (n * meta.factor) : 0;
  }

  function getUnitDecimals(unit) {
    var store = getStore();
    if (store && typeof store.getUnitMeta === 'function') {
      var meta = store.getUnitMeta(unit);
      if (meta && typeof meta.decimals === 'number') return meta.decimals;
    }
    var u = String(unit || 'mm').trim().toLowerCase();
    return (FALLBACK_UNIT_FACTORS[u] && FALLBACK_UNIT_FACTORS[u].decimals) || 2;
  }

  function roundTo(num, decimals) {
    var n = Number(num);
    if (!isFinite(n)) return 0;
    var factor = Math.pow(10, decimals);
    return Math.round(n * factor) / factor;
  }

  function computeBodyEnvelopeMm(body) {
    if (!body) return { length: 0, width: 0, height: 0 };

    // Explicit precomputed bounding box dimensions
    var bboxSrc = (body.data && body.data.bbox) || body.bbox || null;
    if (bboxSrc) {
      if (bboxSrc.size && isFinite(bboxSrc.size.x) && isFinite(bboxSrc.size.y) && isFinite(bboxSrc.size.z)) {
        return {
          length: Math.abs(Number(bboxSrc.size.x)),
          width: Math.abs(Number(bboxSrc.size.y)),
          height: Math.abs(Number(bboxSrc.size.z))
        };
      }
      if (bboxSrc.min && bboxSrc.max) {
        return {
          length: Math.abs(Number(bboxSrc.max.x) - Number(bboxSrc.min.x)) || 0,
          width: Math.abs(Number(bboxSrc.max.y) - Number(bboxSrc.min.y)) || 0,
          height: Math.abs(Number(bboxSrc.max.z) - Number(bboxSrc.min.z)) || 0
        };
      }
      if (isFinite(bboxSrc.length) && isFinite(bboxSrc.width) && isFinite(bboxSrc.height)) {
        return {
          length: Math.abs(Number(bboxSrc.length)),
          width: Math.abs(Number(bboxSrc.width)),
          height: Math.abs(Number(bboxSrc.height))
        };
      }
    }

    var THREE_REF = getThree();
    if (!THREE_REF || !body.mesh) return { length: 0, width: 0, height: 0 };

    try {
      var box = null;
      if (body.mesh.isInstancedMesh && typeof body.instanceId === 'number' && body.mesh.geometry) {
        if (!body.mesh.geometry.boundingBox && typeof body.mesh.geometry.computeBoundingBox === 'function') {
          body.mesh.geometry.computeBoundingBox();
        }
        if (body.mesh.geometry.boundingBox) {
          if (typeof body.mesh.updateWorldMatrix === 'function') {
            body.mesh.updateWorldMatrix(true, false);
          }
          var worldMat = new THREE_REF.Matrix4().copy(body.mesh.matrixWorld);
          if (typeof body.mesh.getMatrixAt === 'function') {
            var instMat = new THREE_REF.Matrix4();
            body.mesh.getMatrixAt(body.instanceId, instMat);
            worldMat.multiply(instMat);
          }
          box = body.mesh.geometry.boundingBox.clone().applyMatrix4(worldMat);
        }
      } else {
        box = new THREE_REF.Box3().setFromObject(body.mesh);
      }

      if (box && !box.isEmpty()) {
        var size = new THREE_REF.Vector3();
        box.getSize(size);
        return {
          length: isFinite(size.x) ? Math.abs(size.x) : 0,
          width: isFinite(size.y) ? Math.abs(size.y) : 0,
          height: isFinite(size.z) ? Math.abs(size.z) : 0
        };
      }
    } catch (_) {
      // Fallback to zero envelope if mesh geometry is malformed
    }

    return { length: 0, width: 0, height: 0 };
  }

  function computeBodyUnitMassG(body) {
    if (!body) return 0;
    if (typeof body.massG === 'number' && isFinite(body.massG) && body.massG >= 0) {
      return body.massG;
    }
    if (body.data && typeof body.data.massG === 'number' && isFinite(body.data.massG) && body.data.massG >= 0) {
      return body.data.massG;
    }
    var volMm3 = (body.data && Number(body.data.volumeMm3)) || Number(body.volumeMm3) || 0;
    var density = Number(body.materialDensity) || (body.data && Number(body.data.materialDensity)) || 0;
    if (isFinite(volMm3) && volMm3 !== 0 && isFinite(density) && density > 0) {
      return (Math.abs(volMm3) / 1000.0) * density;
    }
    return 0;
  }

  function getBodyMaterialLabel(body) {
    if (!body) return 'CAD Native';
    if (body.materialPreset && String(body.materialPreset).trim()) {
      return String(body.materialPreset).trim();
    }
    if (body.data && body.data.material && String(body.data.material).trim()) {
      return String(body.data.material).trim();
    }
    return 'CAD Native';
  }

  function buildBomRows(options) {
    var opts = options || {};
    var bodies = Array.isArray(opts.bodies) ? opts.bodies : getModelBodies();
    var activeUnit = String(opts.unit || storeGet('currentUnit', 'mm') || 'mm').trim().toLowerCase();
    var decimals = getUnitDecimals(activeUnit);

    var groupMap = new Map();
    var groupOrder = [];

    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      // Skip null/invalid entries and null meshes
      if (!b || !b.mesh) continue;

      var name = (b.name !== undefined && b.name !== null && String(b.name).trim().length > 0)
        ? String(b.name).trim()
        : ('Body ' + (i + 1));
      var material = getBodyMaterialLabel(b);
      var visible = !isBodyHidden(b);
      var envMm = computeBodyEnvelopeMm(b);
      var unitMassG = computeBodyUnitMassG(b);

      var groupKey = name + '\u0000' + material + '\u0000' + (visible ? '1' : '0');
      var entry = groupMap.get(groupKey);
      if (!entry) {
        entry = {
          name: name,
          count: 1,
          length: roundTo(convertMmToUnit(envMm.length, activeUnit), decimals),
          width: roundTo(convertMmToUnit(envMm.width, activeUnit), decimals),
          height: roundTo(convertMmToUnit(envMm.height, activeUnit), decimals),
          unit: activeUnit,
          material: material,
          unitMassG: roundTo(unitMassG, 2),
          rawTotalMassG: unitMassG,
          visible: visible
        };
        groupMap.set(groupKey, entry);
        groupOrder.push(entry);
      } else {
        entry.count += 1;
        entry.rawTotalMassG += unitMassG;
      }
    }

    var rows = [];
    var totalVisibleParts = 0;
    var totalVisibleMassG = 0;

    for (var r = 0; r < groupOrder.length; r++) {
      var g = groupOrder[r];
      var rowTotalMass = roundTo(g.rawTotalMassG, 2);
      rows.push({
        index: r + 1,
        name: g.name,
        count: g.count,
        length: g.length,
        width: g.width,
        height: g.height,
        unit: g.unit,
        material: g.material,
        unitMassG: g.unitMassG,
        totalMassG: rowTotalMass,
        visible: g.visible
      });
      if (g.visible) {
        totalVisibleParts += g.count;
        totalVisibleMassG += g.rawTotalMassG;
      }
    }

    // Append TOTAL summary row (across visible parts)
    rows.push({
      index: 'TOTAL',
      name: 'TOTAL',
      count: totalVisibleParts,
      length: '',
      width: '',
      height: '',
      unit: activeUnit,
      material: '',
      unitMassG: '',
      totalMassG: roundTo(totalVisibleMassG, 2),
      visible: true,
      isTotal: true
    });

    return rows;
  }

  function sanitizeFormulaCell(str) {
    // Neutralize CSV/spreadsheet formula injection (=, +, -, @, or leading tab/CR + formula trigger)
    if (/^[=+\-@]/.test(str) || /^[\t\r]+[=+\-@]/.test(str)) {
      return "'" + str;
    }
    return str;
  }

  function escapeCsvCell(value) {
    if (value === null || value === undefined) return '';
    var str = String(value);
    if (typeof value !== 'number') {
      str = sanitizeFormulaCell(str);
    }
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function buildBomCsv(rows) {
    var list = Array.isArray(rows) ? rows : buildBomRows();
    var header = [
      'Index',
      'Name',
      'Count',
      'Length',
      'Width',
      'Height',
      'Unit',
      'Material',
      'Unit Mass (g)',
      'Total Mass (g)',
      'Visible'
    ];

    var lines = [header.map(escapeCsvCell).join(',')];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row) continue;
      var cells = [
        row.index,
        row.name,
        row.count,
        row.length,
        row.width,
        row.height,
        row.unit,
        row.material,
        row.unitMassG,
        row.totalMassG,
        row.isTotal ? '' : (row.visible ? 'Yes' : 'No')
      ];
      lines.push(cells.map(escapeCsvCell).join(','));
    }

    return lines.join('\r\n');
  }

  function sanitizeTsvCell(value) {
    if (value === null || value === undefined) return '';
    var str = String(value).replace(/[\t\r\n]+/g, ' ');
    if (typeof value !== 'number') {
      str = sanitizeFormulaCell(str);
    }
    return str;
  }

  function buildBomTsv(rows) {
    var list = Array.isArray(rows) ? rows : buildBomRows();
    var header = [
      'Index',
      'Name',
      'Count',
      'Length',
      'Width',
      'Height',
      'Unit',
      'Material',
      'Unit Mass (g)',
      'Total Mass (g)',
      'Visible'
    ];

    var lines = [header.join('\t')];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row) continue;
      var cells = [
        row.index,
        row.name,
        row.count,
        row.length,
        row.width,
        row.height,
        row.unit,
        row.material,
        row.unitMassG,
        row.totalMassG,
        row.isTotal ? '' : (row.visible ? 'Yes' : 'No')
      ];
      lines.push(cells.map(sanitizeTsvCell).join('\t'));
    }

    return lines.join('\n');
  }

  function getBomFileName(explicitModelName) {
    var win = getWin();
    var raw = explicitModelName || win.currentLoadedModelName || win.pendingFileName || 'CAD_Model';
    var base = String(raw).replace(/\.[^/.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
    if (!base) base = 'CAD_Model';
    return base + '_BOM.csv';
  }

  function exportBomCsv(options) {
    var opts = options || {};
    var rows = Array.isArray(opts.rows) ? opts.rows : buildBomRows(opts);
    var csv = buildBomCsv(rows);
    var filename = getBomFileName(opts.modelName);
    var win = getWin();
    var doc = getDoc();

    if (win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage({
        type: 'SAVE_FILE',
        action: 'SAVE_FILE',
        format: 'csv',
        mimeType: 'text/csv;charset=utf-8',
        data: csv,
        defaultName: filename
      });
      showUserToast('BOM exported (' + filename + ')');
      return { filename: filename, csv: csv, rows: rows, method: 'webview' };
    }

    if (doc && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = doc.createElement('a');
      a.href = url;
      a.download = filename;
      if (doc.body && typeof doc.body.appendChild === 'function') {
        doc.body.appendChild(a);
        if (typeof a.click === 'function') a.click();
        doc.body.removeChild(a);
      } else if (typeof a.click === 'function') {
        a.click();
      }
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
      showUserToast('BOM exported (' + filename + ')');
      return { filename: filename, csv: csv, rows: rows, method: 'download' };
    }

    return { filename: filename, csv: csv, rows: rows, method: 'memory' };
  }

  function copyBomTable(options) {
    var opts = options || {};
    var rows = Array.isArray(opts.rows) ? opts.rows : buildBomRows(opts);
    var tsv = buildBomTsv(rows);
    var win = getWin();

    function postCopyFallback() {
      if (win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
        win.chrome.webview.postMessage({
          type: 'COPY_TEXT',
          action: 'COPY_TEXT',
          text: tsv
        });
        showUserToast('BOM table copied to clipboard');
        return { tsv: tsv, rows: rows, method: 'webview' };
      }
      return { tsv: tsv, rows: rows, method: 'none' };
    }

    var nav = (typeof navigator !== 'undefined' ? navigator : win.navigator) || null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        var res = nav.clipboard.writeText(tsv);
        if (res && typeof res.then === 'function') {
          return res.then(function () {
            showUserToast('BOM table copied to clipboard');
            return { tsv: tsv, rows: rows, method: 'clipboard' };
          }).catch(function () {
            return postCopyFallback();
          });
        }
        showUserToast('BOM table copied to clipboard');
        return Promise.resolve({ tsv: tsv, rows: rows, method: 'clipboard' });
      } catch (_) {
        return Promise.resolve(postCopyFallback());
      }
    }

    return Promise.resolve(postCopyFallback());
  }

  // =========================================================================
  // 4. Lifecycle: init() & dispose()
  // =========================================================================

  function addTrackedListener(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    unsubscribers.push(function () {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler, options);
      }
    });
  }

  function resolveContainer(explicitContainer) {
    if (explicitContainer) return explicitContainer;
    var doc = getDoc();
    if (doc && typeof doc.getElementById === 'function') {
      var container = doc.getElementById('canvas-container');
      if (container) return container;
    }
    var renderer = getRenderer();
    if (renderer && renderer.domElement) return renderer.domElement;
    return null;
  }

  function init(options) {
    if (isInitialized) {
      dispose();
    }

    var opts = options || {};
    targetContainer = resolveContainer(opts.container || null);
    var win = getWin();
    var doc = getDoc();

    if (targetContainer) {
      addTrackedListener(targetContainer, 'pointerdown', function (e) {
        if (!e) return;
        if (e.button === 2) {
          rightDown.active = true;
          rightDown.hasDown = true;
          rightDown.moved = false;
          rightDown.x = e.clientX;
          rightDown.y = e.clientY;
        } else {
          isPointerDragging = true;
          closeContextMenu();
          if (activeHoverGhostedBody) {
            restoreHoverGhost();
          }
        }
      });

      addTrackedListener(targetContainer, 'pointermove', function (e) {
        if (!e) return;
        if (rightDown.active) {
          var dist = Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y);
          if (dist >= DRAG_THRESHOLD_PX) {
            rightDown.moved = true;
            closeContextMenu();
          }
        }
        handleHoverGhostMove(e);
      });

      addTrackedListener(targetContainer, 'pointerup', function (e) {
        if (!e) return;
        if (e.button === 2) {
          if (rightDown.active) {
            var dist = Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y);
            if (dist >= DRAG_THRESHOLD_PX) {
              rightDown.moved = true;
            }
            rightDown.active = false;
          }
        } else {
          isPointerDragging = false;
        }
      });

      addTrackedListener(targetContainer, 'pointerleave', function () {
        isPointerDragging = false;
        restoreHoverGhost();
      });

      addTrackedListener(targetContainer, 'mouseout', function (e) {
        if (!e || !e.relatedTarget || (targetContainer && typeof targetContainer.contains === 'function' && !targetContainer.contains(e.relatedTarget))) {
          restoreHoverGhost();
        }
      });

      addTrackedListener(targetContainer, 'contextmenu', function (e) {
        if (!e) return;

        // Strict Measure-Mode Non-Interference: do not open context menu when measuring
        if (isMeasureActiveNow()) {
          closeContextMenu();
          rightDown.active = false;
          rightDown.hasDown = false;
          rightDown.moved = false;
          return;
        }

        if (typeof e.preventDefault === 'function') {
          e.preventDefault();
        }

        var wasDragged = false;
        if (rightDown.hasDown) {
          var dist = Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y);
          wasDragged = rightDown.moved || dist >= DRAG_THRESHOLD_PX;
        }
        rightDown.active = false;
        rightDown.hasDown = false;
        rightDown.moved = false;

        if (wasDragged) {
          closeContextMenu();
          return;
        }

        var hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
        if (!hitResult || !hitResult.body) {
          closeContextMenu();
          return;
        }

        openContextMenu(hitResult.body, e.clientX, e.clientY);
      });
    }

    // Global Alt key & Escape / outside-click listeners
    addTrackedListener(win, 'keydown', function (e) {
      if (!e) return;
      if (e.key === 'Alt' || e.altKey) {
        isAltHeld = true;
      }
      if (e.key === 'Escape' && isMenuOpen) {
        closeContextMenu();
      }
    });

    addTrackedListener(win, 'keyup', function (e) {
      if (!e) return;
      if (e.key === 'Alt' || !e.altKey) {
        isAltHeld = false;
        restoreHoverGhost();
      }
    });

    addTrackedListener(win, 'blur', function () {
      isAltHeld = false;
      isPointerDragging = false;
      rightDown.active = false;
      rightDown.hasDown = false;
      rightDown.moved = false;
      restoreHoverGhost();
      closeContextMenu();
    });

    addTrackedListener(win, 'resize', function () {
      if (isMenuOpen) closeContextMenu();
    });

    addTrackedListener(win, 'pointerup', function (e) {
      if (!e || e.button !== 2) {
        isPointerDragging = false;
      }
    });

    if (doc) {
      var handleOutsidePointer = function (e) {
        if (!isMenuOpen || !menuElement) return;
        if (e && e.target && typeof menuElement.contains === 'function' && menuElement.contains(e.target)) {
          return;
        }
        if (e && e.button === 2 && targetContainer && typeof targetContainer.contains === 'function' && targetContainer.contains(e.target)) {
          return;
        }
        closeContextMenu();
      };
      addTrackedListener(doc, 'pointerdown', handleOutsidePointer);
      addTrackedListener(doc, 'mousedown', handleOutsidePointer);

      addTrackedListener(doc, 'keydown', function (e) {
        if (e && e.key === 'Escape' && isMenuOpen) {
          closeContextMenu();
        }
      });
    }

    isInitialized = true;
    return true;
  }

  function dispose() {
    while (unsubscribers.length > 0) {
      var unsub = unsubscribers.pop();
      try {
        unsub();
      } catch (_) {
        // Ignore teardown errors
      }
    }

    restoreHoverGhost();
    closeContextMenu();

    if (menuElement && menuElement.parentNode && typeof menuElement.parentNode.removeChild === 'function') {
      menuElement.parentNode.removeChild(menuElement);
    }
    menuElement = null;
    targetContainer = null;
    cachedRaycaster = null;

    isAltHeld = false;
    isPointerDragging = false;
    rightDown.active = false;
    rightDown.hasDown = false;
    rightDown.moved = false;
    isInitialized = false;
  }

  // =========================================================================
  // Public API Export
  // =========================================================================

  var CadInteractionsApi = {
    DRAG_THRESHOLD_PX: DRAG_THRESHOLD_PX,
    HOVER_GHOST_OPACITY: HOVER_GHOST_OPACITY,
    init: init,
    dispose: dispose,
    openContextMenu: openContextMenu,
    closeContextMenu: closeContextMenu,
    isContextMenuOpen: function () { return isMenuOpen; },
    getActiveContextBody: function () { return activeContextBody; },
    getActiveHoverGhostedBody: function () { return activeHoverGhostedBody; },
    restoreHoverGhost: restoreHoverGhost,
    raycastVisibleBody: raycastVisibleBody,
    buildBomRows: buildBomRows,
    buildBomCsv: buildBomCsv,
    buildBomTsv: buildBomTsv,
    escapeCsvCell: escapeCsvCell,
    exportBomCsv: exportBomCsv,
    copyBomTable: copyBomTable
  };

  if (typeof window !== 'undefined' && window !== null) {
    window.CadInteractions = CadInteractionsApi;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CadInteractionsApi;
  } else if (rootScope && rootScope !== (typeof window !== 'undefined' ? window : null)) {
    rootScope.CadInteractions = CadInteractionsApi;
  }
})(typeof self !== 'undefined' ? self : this);
