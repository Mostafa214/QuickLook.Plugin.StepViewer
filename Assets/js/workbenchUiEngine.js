/**
 * QuickLook CAD Studio - Unified Workbench UI, Theme, Command Palette & Host IPC Engine (v3.0)
 * Manages:
 * - CSP-compliant early theme bootstrap (Industrial Dark default + Studio Light)
 * - Reactive CadStore subscriptions (unitChanged, themeChanged, displayModeChanged, modelLoaded, explodeChanged)
 * - Unified Right Inspector Drawer & 6 Display Modes (Shaded+Edges, Shaded, Wireframe, HLR, Matcap, Zebra)
 * - Ctrl+K Command Palette & LazyModuleLoader
 * - Typed C# Host IPC message handling (APP_VERSION, HOST_TOAST, UPDATE_PROGRESS, UPDATE_READY, UPDATE_ERROR, INPUT_FOCUS_STATE)
 */
(function (rootScope) {
  'use strict';

  const PREFS_KEY = 'quicklook_cad_prefs_v1';
  const LEGACY_THEME_KEY = 'quicklook_stp_theme';

  let activeTheme = 'dark'; // 'dark' | 'light'
  let activeDisplayMode = 'shaded_edges'; // 'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra'
  let isDrawerOpen = false;
  let activeTab = 'tree';
  let isBoundingBoxActive = false;
  let bboxHelperGroup = null;
  let isApplyingSavedPrefs = false;
  let isCmdPaletteOpen = false;
  let cmdPaletteSelectedIndex = 0;
  let filteredCommands = [];
  let zebraTexture = null;

  // =========================================================================
  // 1. Lazy Module Loader (Deduplicated On-Demand Script Loader)
  // =========================================================================
  const loadedModulePromises = new Map();

  function isScriptAlreadyPresent(src) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
    const normalized = String(src || '').trim();
    if (!normalized) return false;
    const scripts = document.querySelectorAll('script[src]');
    if (!scripts || typeof scripts.forEach !== 'function') return false;
    let found = false;
    scripts.forEach((el) => {
      const attr = el.getAttribute ? el.getAttribute('src') : el.src;
      if (attr && (attr === normalized || attr.endsWith('/' + normalized))) {
        found = true;
      }
    });
    return found;
  }

  function loadModule(src) {
    const cleanSrc = String(src || '').trim();
    if (!cleanSrc) return Promise.reject(new Error('Invalid module src'));
    if (loadedModulePromises.has(cleanSrc)) {
      return loadedModulePromises.get(cleanSrc);
    }
    if (isScriptAlreadyPresent(cleanSrc)) {
      const resolved = Promise.resolve(cleanSrc);
      loadedModulePromises.set(cleanSrc, resolved);
      return resolved;
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return Promise.resolve(cleanSrc);
    }

    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = cleanSrc;
      script.async = true;
      script.onload = () => resolve(cleanSrc);
      script.onerror = () => {
        loadedModulePromises.delete(cleanSrc);
        reject(new Error(`Failed to load module: ${cleanSrc}`));
      };
      const target = document.head || document.body || document.documentElement;
      if (target && typeof target.appendChild === 'function') {
        target.appendChild(script);
      } else {
        resolve(cleanSrc);
      }
    });

    loadedModulePromises.set(cleanSrc, promise);
    return promise;
  }

  const LazyModuleLoader = {
    load: loadModule,
    isLoaded: (src) => loadedModulePromises.has(src) || isScriptAlreadyPresent(src)
  };

  // =========================================================================
  // 2. Unified Preferences & Early Theme Bootstrap (CSP-Compliant)
  // =========================================================================
  function loadPreferences() {
    if (typeof window !== 'undefined' && window.CadPrefs && typeof window.CadPrefs.load === 'function') {
      return window.CadPrefs.load();
    }
    try {
      const storage = (typeof localStorage !== 'undefined' && localStorage) ? localStorage : null;
      const raw = storage ? storage.getItem(PREFS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : {};
      let fallbackTheme = 'dark';
      if (storage) {
        const legacyTheme = storage.getItem(LEGACY_THEME_KEY);
        if (legacyTheme === 'light' || legacyTheme === 'dark') {
          fallbackTheme = legacyTheme;
        }
      }
      return {
        defaultUnit: ['mm', 'cm', 'm', 'in', 'ft'].includes(parsed.defaultUnit) ? parsed.defaultUnit : 'mm',
        showHlrEdges: typeof parsed.showHlrEdges === 'boolean' ? parsed.showHlrEdges : true,
        defaultCameraMode: parsed.defaultCameraMode === 'persp' ? 'persp' : 'ortho',
        theme: (parsed.theme === 'light' || parsed.theme === 'dark') ? parsed.theme : fallbackTheme
      };
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[WorkbenchUI] Preference load fallback:', err && err.message ? err.message : err);
      }
      return { defaultUnit: 'mm', showHlrEdges: true, defaultCameraMode: 'ortho', theme: 'dark' };
    }
  }

  function savePreferences(partial) {
    if (isApplyingSavedPrefs) return loadPreferences();
    if (typeof window !== 'undefined' && window.CadPrefs && typeof window.CadPrefs.save === 'function') {
      return window.CadPrefs.save(partial);
    }
    const current = loadPreferences();
    const next = Object.assign({}, current, partial || {});
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
        if (next.theme === 'light' || next.theme === 'dark') {
          localStorage.setItem(LEGACY_THEME_KEY, next.theme);
        }
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[WorkbenchUI] Preference save skipped:', err && err.message ? err.message : err);
      }
    }
    return next;
  }

  function applyDomThemeAttributes(theme) {
    const isLight = (theme === 'light');
    if (typeof document === 'undefined') return;
    if (document.documentElement) {
      if (document.documentElement.classList && typeof document.documentElement.classList.toggle === 'function') {
        document.documentElement.classList.toggle('theme-light', isLight);
      }
      if (typeof document.documentElement.setAttribute === 'function') {
        document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
      }
    }
    if (document.body) {
      if (document.body.classList && typeof document.body.classList.toggle === 'function') {
        document.body.classList.toggle('theme-light', isLight);
      }
      if (typeof document.body.setAttribute === 'function') {
        document.body.setAttribute('data-theme', isLight ? 'light' : 'dark');
      }
    }
  }

  // Execute immediate CSP-safe theme bootstrap on script evaluation
  (function bootstrapThemeImmediately() {
    const initialPrefs = loadPreferences();
    activeTheme = initialPrefs.theme === 'light' ? 'light' : 'dark';
    applyDomThemeAttributes(activeTheme);
  })();

  // =========================================================================
  // 3. Multi-Unit Formatting & CadStore Reactive Subscriptions
  // =========================================================================
  function syncUnitUi(unit) {
    if (typeof document === 'undefined') return;
    const meta = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.getUnitMeta === 'function')
      ? window.CadState.getUnitMeta(unit)
      : { id: unit || 'mm', label: unit || 'mm', badge: String(unit || 'mm').toUpperCase(), fullName: String(unit || 'mm').toUpperCase(), color: '#EA580C' };

    const btn = document.getElementById('btn-units');
    if (btn) {
      const span = document.getElementById('unit-indicator') || (typeof btn.querySelector === 'function' ? btn.querySelector('span') : null);
      if (span) {
        span.innerText = meta.badge;
        if (span.style) span.style.color = meta.color;
      }
      btn.title = `Units: ${meta.fullName} — Cycle (mm / cm / m / in / ft) [U]`;
    }

    const secUnitEl = document.getElementById('sec-offset-unit');
    if (secUnitEl) {
      secUnitEl.innerText = meta.label;
    }

    const unitItems = document.querySelectorAll ? document.querySelectorAll('.unit-menu-item[data-unit]') : [];
    if (unitItems && typeof unitItems.forEach === 'function') {
      unitItems.forEach((item) => {
        const itemUnit = item.dataset ? item.dataset.unit : (typeof item.getAttribute === 'function' ? item.getAttribute('data-unit') : '');
        const isActive = itemUnit === meta.id;
        if (item.classList && typeof item.classList.toggle === 'function') {
          item.classList.toggle('active', isActive);
        }
        if (typeof item.setAttribute === 'function') {
          item.setAttribute('aria-checked', isActive ? 'true' : 'false');
        }
      });
    }

    if (typeof window !== 'undefined') {
      if (typeof window.updateBoundingBoxBadge === 'function') {
        window.updateBoundingBoxBadge();
      }
      if (typeof window.updatePhysicalPropertiesCard === 'function') {
        window.updatePhysicalPropertiesCard();
      }
      if (Array.isArray(window.selectedCadEntities) && window.selectedCadEntities.length > 0 &&
          typeof window.clearMeasurement === 'function' && typeof window.handleUnifiedClick === 'function') {
        const ents = [...window.selectedCadEntities];
        window.clearMeasurement(false);
        ents.forEach(e => window.handleUnifiedClick(e));
      }
      if (window.isSectionActive && typeof window.updateSectionPlane === 'function') {
        window.updateSectionPlane();
      }
      if (window.CadAnalysis && typeof window.CadAnalysis.isComActive === 'function' && window.CadAnalysis.isComActive()) {
        window.CadAnalysis.refreshCoM();
      }
    }
  }

  function installMultiUnitFormatters() {
    if (typeof window === 'undefined' || !window.CadState) return;
    window.formatDim = (mmVal) => window.CadState.formatLength(mmVal);
    window.formatCoord = (mmVal) => {
      const meta = window.CadState.getUnitMeta();
      const n = Number(mmVal);
      return (isFinite(n) ? (n * meta.factor) : 0).toFixed(meta.decimals);
    };
    window.formatCircleDim = (diameter, radius) => {
      const meta = window.CadState.getUnitMeta();
      const d = (typeof diameter === 'number' && !isNaN(diameter)) ? diameter : 0;
      const r = (typeof radius === 'number' && !isNaN(radius)) ? radius : (d / 2);
      return `Ø ${(d * meta.factor).toFixed(meta.decimals)} ${meta.label} (R ${(r * meta.factor).toFixed(meta.decimals)})`;
    };
    window.formatArea = (areaMm2) => window.CadState.formatArea(areaMm2);
  }

  function cycleUnitsMulti() {
    const next = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.cycleCurrentUnit === 'function')
      ? window.CadState.cycleCurrentUnit()
      : 'mm';
    syncUnitUi(next);
    savePreferences({ defaultUnit: next });
    return next;
  }

  let cadStoreSubscriptionsBound = false;
  function setupCadStoreSubscriptions() {
    if (cadStoreSubscriptionsBound) return;
    const store = (typeof window !== 'undefined' && window.CadStore) ? window.CadStore : null;
    if (!store || typeof store.on !== 'function') return;
    cadStoreSubscriptionsBound = true;

    store.on('unitChanged', (payload) => {
      const unit = (payload && payload.value) ? payload.value : store.get('currentUnit');
      syncUnitUi(unit);
      savePreferences({ defaultUnit: unit });
    });

    store.on('themeChanged', (payload) => {
      const nextTheme = (payload && payload.value) ? payload.value : store.get('theme');
      if ((nextTheme === 'light' || nextTheme === 'dark') && nextTheme !== activeTheme) {
        toggleTheme(nextTheme, { silent: true });
      }
    });

    store.on('displayModeChanged', (payload) => {
      const nextMode = (payload && payload.value) ? payload.value : store.get('displayMode');
      if (nextMode && nextMode !== activeDisplayMode) {
        setDisplayMode(nextMode, { fromStore: true });
      }
    });

    store.on('modelLoaded', (payload) => {
      const count = (payload && typeof payload.bodyCount === 'number')
        ? payload.bodyCount
        : (Array.isArray(window.modelBodies) ? window.modelBodies.length : 0);
      updateExplodeToolState(undefined, count);
      applyDefaultDrawerForModel(count);
      if (isBoundingBoxActive) {
        toggleBoundingBox(true);
      }
    });

    store.on('ssaoChanged', (payload) => {
      if (payload && typeof payload.enabled === 'boolean') {
        syncSsaoUi(payload.enabled);
      }
    });

    store.on('realViewSceneChanged', (payload) => {
      const sceneId = (payload && (payload.scene || payload.id || payload.value)) || null;
      if (sceneId) syncRealViewSceneUi(sceneId);
    });

    store.on('sectionChanged', (payload) => {
      syncSectionV31Ui(payload);
    });

    store.on('explodeChanged', (payload) => {
      const pct = (payload && typeof payload.value === 'number') ? payload.value : store.get('currentExplodePercent');
      if (typeof document !== 'undefined') {
        const lbl = document.getElementById('explode-percent-label');
        if (lbl && typeof pct === 'number') lbl.innerText = `${Math.round(pct)}%`;
      }
      updateExplodeToolState();
    });
  }

  function setupPreferencePersistence() {
    installMultiUnitFormatters();
    setupCadStoreSubscriptions();

    // If MaterialsEngine loaded its legacy 2-unit toggleUnits (or none is defined), install 5-unit cycler.
    // If an isolated unit test injected a custom mock window.toggleUnits (without MaterialsEngine),
    // preserve the mock and rely on CadStore 'unitChanged' event subscription.
    if (typeof window.toggleUnits !== 'function' || window.MaterialsEngine) {
      window.toggleUnits = cycleUnitsMulti;
    }

    const setUnitPopoverOpen = (isOpen) => {
      const popover = document.getElementById('unit-menu-popover');
      const btn = document.getElementById('btn-units');
      if (!popover) return false;
      const open = !!isOpen;
      if (popover.classList && typeof popover.classList.toggle === 'function') {
        popover.classList.toggle('open', open);
      }
      if (typeof popover.setAttribute === 'function') {
        popover.setAttribute('aria-hidden', open ? 'false' : 'true');
      }
      if (btn && typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
      return open;
    };

    const applyUnitSelection = (unit) => {
      const next = (window.CadState && typeof window.CadState.setCurrentUnit === 'function')
        ? window.CadState.setCurrentUnit(unit)
        : (window.currentUnit = unit);
      syncUnitUi(next);
      savePreferences({ defaultUnit: next });
      return next;
    };

    const btnUnits = document.getElementById('btn-units');
    const unitPopover = document.getElementById('unit-menu-popover');
    if (btnUnits && !btnUnits._isPrefsBound) {
      btnUnits._isPrefsBound = true;
      btnUnits.addEventListener('click', (e) => {
        const pop = document.getElementById('unit-menu-popover');
        if (pop) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          const isOpen = pop.classList ? pop.classList.contains('open') : false;
          setUnitPopoverOpen(!isOpen);
          return;
        }
        if (typeof window.updatePhysicalPropertiesCard !== 'function' && typeof window.toggleUnits === 'function') {
          window.toggleUnits();
        } else {
          const unit = (typeof window.currentUnit === 'string') ? window.currentUnit : 'mm';
          syncUnitUi(unit);
          savePreferences({ defaultUnit: unit });
        }
      });
    }

    if (unitPopover && !unitPopover._isUnitMenuBound) {
      unitPopover._isUnitMenuBound = true;
      const unitItems = document.querySelectorAll ? document.querySelectorAll('.unit-menu-item[data-unit]') : [];
      if (unitItems && typeof unitItems.forEach === 'function') {
        unitItems.forEach((item) => {
          item.addEventListener('click', (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            const selectedUnit = item.dataset ? item.dataset.unit : (typeof item.getAttribute === 'function' ? item.getAttribute('data-unit') : 'mm');
            applyUnitSelection(selectedUnit);
            setUnitPopoverOpen(false);
          });
        });
      }
      if (!document._isUnitPopoverGlobalBound && typeof document.addEventListener === 'function') {
        document._isUnitPopoverGlobalBound = true;
        document.addEventListener('click', (e) => {
          const pop = document.getElementById('unit-menu-popover');
          if (!pop || !pop.classList || !pop.classList.contains('open')) return;
          const wrap = document.getElementById('unit-selector-wrap');
          const target = e ? e.target : null;
          if (wrap && typeof wrap.contains === 'function' && target && wrap.contains(target)) return;
          if (target && (target === btnUnits || target === pop || (typeof pop.contains === 'function' && pop.contains(target)))) return;
          setUnitPopoverOpen(false);
        });
        document.addEventListener('keydown', (e) => {
          if (!e || e.key !== 'Escape') return;
          const pop = document.getElementById('unit-menu-popover');
          if (!pop || !pop.classList || !pop.classList.contains('open')) return;
          setUnitPopoverOpen(false);
          if (btnUnits && typeof btnUnits.focus === 'function') btnUnits.focus();
        });
      }
    }

    const btnEdges = document.getElementById('btn-edges');
    if (btnEdges && !btnEdges._isPrefsBound) {
      btnEdges._isPrefsBound = true;
      btnEdges.addEventListener('click', () => {
        const active = btnEdges.classList.contains('active');
        savePreferences({ showHlrEdges: active });
        if (window.CadStore && typeof window.CadStore.set === 'function') {
          window.CadStore.set('displayMode', active ? 'shaded_edges' : 'shaded', { silent: true });
        }
      });
    }

    const syncRealViewBtn = (active) => {
      const btn = document.getElementById('btn-realview');
      if (!btn) return;
      const isOn = !!active;
      if (btn.classList && typeof btn.classList.toggle === 'function') {
        btn.classList.toggle('active', isOn);
      }
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      }
    };

    const btnRealView = document.getElementById('btn-realview');
    if (btnRealView) {
      syncRealViewBtn(!!window.isRealViewActive);
      if (!btnRealView._isRealViewBound) {
        btnRealView._isRealViewBound = true;
        btnRealView.addEventListener('click', () => {
          if (typeof window.toggleRealViewMode === 'function') {
            const active = window.toggleRealViewMode();
            syncRealViewBtn(active);
            if (typeof window.showToast === 'function') {
              window.showToast(active ? 'RealView Studio: ON (PBR Reflections & Shadows)' : 'RealView Studio: OFF');
            }
          }
        });
      }
    }

    if (typeof window.switchCamera === 'function' && !window.switchCamera._isPrefsHooked) {
      const origSwitchCamera = window.switchCamera;
      const hookedSwitchCamera = function () {
        const ret = origSwitchCamera.apply(this, arguments);
        const isOrtho = window.camera ? !!window.camera.isOrthographicCamera : true;
        savePreferences({ defaultCameraMode: isOrtho ? 'ortho' : 'persp' });
        return ret;
      };
      hookedSwitchCamera._isPrefsHooked = true;
      window.switchCamera = hookedSwitchCamera;
    }

    const btnPersp = document.getElementById('vc-btn-persp');
    if (btnPersp && !btnPersp._isPrefsBound) {
      btnPersp._isPrefsBound = true;
      btnPersp.addEventListener('click', () => {
        const isOrtho = window.camera ? !!window.camera.isOrthographicCamera : !btnPersp.classList.contains('active');
        savePreferences({ defaultCameraMode: isOrtho ? 'ortho' : 'persp' });
      });
    }
  }

  function restoreSavedPreferences() {
    const prefs = loadPreferences();
    isApplyingSavedPrefs = true;
    try {
      if (prefs.theme === 'light' || prefs.theme === 'dark') {
        activeTheme = prefs.theme;
        applyDomThemeAttributes(activeTheme);
        if (prefs.theme === 'light') {
          toggleTheme('light', { silent: true });
        }
      }

      const curUnit = (typeof window.currentUnit === 'string') ? window.currentUnit : 'mm';
      if (prefs.defaultUnit && prefs.defaultUnit !== curUnit) {
        if (window.CadState && typeof window.CadState.setCurrentUnit === 'function') {
          window.CadState.setCurrentUnit(prefs.defaultUnit);
        } else {
          window.currentUnit = prefs.defaultUnit;
        }
      }
      syncUnitUi(prefs.defaultUnit || curUnit);

      const btnEdges = document.getElementById('btn-edges');
      if (btnEdges && prefs.showHlrEdges === false && btnEdges.classList.contains('active')) {
        btnEdges.click();
      }

      if (prefs.defaultCameraMode === 'persp' && typeof window.switchCamera === 'function') {
        window.switchCamera('persp', true);
      }
    } finally {
      isApplyingSavedPrefs = false;
    }
  }

  // =========================================================================
  // 4. Display Modes (Shaded+Edges, Shaded, Wireframe, HLR, Matcap, Zebra)
  // =========================================================================
  function getZebraStripeTexture() {
    if (zebraTexture) return zebraTexture;
    const ThreeLib = (typeof window !== 'undefined' && window.THREE) ? window.THREE : (typeof THREE !== 'undefined' ? THREE : null);
    if (!ThreeLib || typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const stripes = 16;
    const stripeH = canvas.height / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = (i % 2 === 0) ? '#F8FAFC' : '#111317';
      ctx.fillRect(0, i * stripeH, canvas.width, stripeH);
    }
    const tex = new ThreeLib.CanvasTexture(canvas);
    tex.mapping = ThreeLib.EquirectangularReflectionMapping;
    tex.needsUpdate = true;
    zebraTexture = tex;
    return tex;
  }

  function setDisplayMode(mode, options) {
    const normalized = String(mode || 'shaded_edges').toLowerCase();
    const validModes = ['shaded_edges', 'shaded', 'wireframe', 'hlr', 'matcap', 'zebra'];
    if (!validModes.includes(normalized)) return activeDisplayMode;
    activeDisplayMode = normalized;

    if (!(options && options.fromStore) && typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.set === 'function') {
      window.CadStore.set('displayMode', activeDisplayMode, { silent: true });
    }

    const bodies = (typeof window !== 'undefined' && Array.isArray(window.modelBodies)) ? window.modelBodies : [];
    const isLight = (activeTheme === 'light');
    const ThreeLib = (typeof window !== 'undefined' && window.THREE) ? window.THREE : (typeof THREE !== 'undefined' ? THREE : null);

    bodies.forEach((b) => {
      if (!b || !b.mesh || !b.material) return;
      const mat = b.material;
      const edges = b.edgeMesh || b.mesh.userData?.edgeLines;

      // Restore base color if leaving HLR/Matcap/Zebra
      const baseCol = b.customColor || b.originalColor || (ThreeLib ? new ThreeLib.Color(0xb8c0cc) : null);

      if (normalized === 'shaded_edges') {
        mat.wireframe = false;
        if (baseCol && mat.color && typeof mat.color.copy === 'function') {
          mat.color.copy(b.mesh.userData?.hasOriginalFaceColors && !b.customColor ? new ThreeLib.Color(0xffffff) : baseCol);
        }
        mat.vertexColors = Boolean(b.mesh.userData?.hasOriginalFaceColors && !b.customColor);
        mat.metalness = 0.35;
        mat.roughness = 0.34;
        mat.envMap = null;
        if (edges) edges.visible = true;
      } else if (normalized === 'shaded') {
        mat.wireframe = false;
        if (baseCol && mat.color && typeof mat.color.copy === 'function') {
          mat.color.copy(b.mesh.userData?.hasOriginalFaceColors && !b.customColor ? new ThreeLib.Color(0xffffff) : baseCol);
        }
        mat.vertexColors = Boolean(b.mesh.userData?.hasOriginalFaceColors && !b.customColor);
        mat.metalness = 0.35;
        mat.roughness = 0.34;
        mat.envMap = null;
        if (edges) edges.visible = false;
      } else if (normalized === 'wireframe') {
        mat.wireframe = true;
        mat.envMap = null;
        if (edges) edges.visible = false;
      } else if (normalized === 'hlr') {
        mat.wireframe = false;
        mat.vertexColors = false;
        if (ThreeLib && mat.color) {
          mat.color.setHex(isLight ? 0xFFFFFF : 0x15181E);
        }
        mat.metalness = 0.0;
        mat.roughness = 1.0;
        mat.envMap = null;
        if (edges) {
          edges.visible = true;
          if (b.edgesMat && b.edgesMat.color && ThreeLib) {
            b.edgesMat.color.setHex(isLight ? 0x0F172A : 0xF8FAFC);
          }
        }
      } else if (normalized === 'matcap') {
        mat.wireframe = false;
        mat.vertexColors = false;
        if (ThreeLib && mat.color) {
          mat.color.setHex(0xD6D3D1);
        }
        mat.metalness = 0.12;
        mat.roughness = 0.42;
        mat.envMap = null;
        if (edges) edges.visible = false;
      } else if (normalized === 'zebra') {
        mat.wireframe = false;
        mat.vertexColors = false;
        if (ThreeLib && mat.color) {
          mat.color.setHex(0xFFFFFF);
        }
        mat.metalness = 1.0;
        mat.roughness = 0.02;
        const zTex = getZebraStripeTexture();
        if (zTex) mat.envMap = zTex;
        if (edges) edges.visible = false;
      }
      mat.needsUpdate = true;
    });

    if (typeof document !== 'undefined') {
      const btnEdges = document.getElementById('btn-edges');
      const btnWire = document.getElementById('btn-wireframe');
      if (btnEdges && btnEdges.classList) {
        btnEdges.classList.toggle('active', normalized === 'shaded_edges' || normalized === 'hlr');
      }
      if (btnWire && btnWire.classList) {
        btnWire.classList.toggle('active', normalized === 'wireframe');
      }
    }

    if (!(options && options.silent) && typeof window !== 'undefined' && typeof window.showToast === 'function') {
      const labels = {
        shaded_edges: 'Shaded + B-Rep Edges',
        shaded: 'Shaded (No Edges)',
        wireframe: 'Wireframe Mesh',
        hlr: 'Hidden Line Removed (HLR)',
        matcap: 'Matcap Studio Clay',
        zebra: 'Zebra Continuity Stripes'
      };
      window.showToast(`Display Mode: ${labels[normalized] || normalized}`);
    }

    return activeDisplayMode;
  }

  // =========================================================================
  // 5. Ctrl+K Command Palette
  // =========================================================================
  function getCommandDefinitions() {
    return [
      { id: 'mode-shaded-edges', category: 'Display Modes', label: 'Display: Shaded with Edges', shortcut: 'E', action: () => setDisplayMode('shaded_edges') },
      { id: 'mode-shaded', category: 'Display Modes', label: 'Display: Shaded (No Edges)', shortcut: '', action: () => setDisplayMode('shaded') },
      { id: 'mode-wireframe', category: 'Display Modes', label: 'Display: Wireframe Mesh', shortcut: 'W', action: () => setDisplayMode('wireframe') },
      { id: 'mode-hlr', category: 'Display Modes', label: 'Display: Hidden Line Removed (HLR)', shortcut: '', action: () => setDisplayMode('hlr') },
      { id: 'mode-matcap', category: 'Display Modes', label: 'Display: Matcap Studio Clay', shortcut: '', action: () => setDisplayMode('matcap') },
      { id: 'mode-zebra', category: 'Display Modes', label: 'Display: Zebra Continuity Stripes', shortcut: '', action: () => setDisplayMode('zebra') },
      { id: 'mode-realview', category: 'Display Modes', label: 'Toggle RealView Studio PBR Reflections', shortcut: '', action: () => document.getElementById('btn-realview')?.click() },
      { id: 'rv-scene-light', category: 'Display Modes', label: 'RealView Scene: 3-Point Light Studio', shortcut: '', action: () => selectRealViewScene('sw_studio_light') },
      { id: 'rv-scene-dark', category: 'Display Modes', label: 'RealView Scene: Dark Studio', shortcut: '', action: () => selectRealViewScene('industrial_dark') },
      { id: 'rv-scene-showroom', category: 'Display Modes', label: 'RealView Scene: Showroom Reflections', shortcut: '', action: () => selectRealViewScene('showroom') },
      { id: 'rv-ssao-toggle', category: 'Display Modes', label: 'Toggle SSAO Ambient Occlusion', shortcut: '', action: () => toggleSsaoControl() },

      { id: 'tool-tree', category: 'Workbench Tools', label: 'Open Model & Assembly Tree', shortcut: 'T', action: () => openDrawer('tree') },
      { id: 'tool-measure', category: 'Workbench Tools', label: 'Open Smart Measure Caliper', shortcut: 'M', action: () => openDrawer('measure') },
      { id: 'tool-section', category: 'Workbench Tools', label: 'Open Cross-Section Plane Cut', shortcut: 'S', action: () => openDrawer('section') },
      { id: 'tool-section-dual', category: 'Workbench Tools', label: 'Section: Toggle Dual-Plane Quarter Cut', shortcut: '', action: () => { openDrawer('section'); invokeDualSectionToggle(); } },
      { id: 'tool-section-tilt-reset', category: 'Workbench Tools', label: 'Section: Reset Tilt Angle (0°)', shortcut: '', action: () => invokeSectionTilt(0) },
      { id: 'tool-mass', category: 'Workbench Tools', label: 'Open Physical Properties & Mass', shortcut: 'P', action: () => openDrawer('mass') },
      { id: 'tool-analysis', category: 'Workbench Tools', label: 'Open Engineering CAD Analysis', shortcut: 'A', action: () => openDrawer('analysis') },
      { id: 'tool-capture', category: 'Workbench Tools', label: 'Open 3-Mode Capture Studio', shortcut: 'K', action: () => openDrawer('export') },
      { id: 'tool-blueprint', category: 'Workbench Tools', label: 'Open 2D Engineering Blueprint Studio', shortcut: '', action: () => window.BlueprintEngine?.openBlueprintPreview?.() },
      { id: 'tool-bom-csv', category: 'Workbench Tools', label: 'Export Assembly BOM (CSV)', shortcut: '', action: () => window.CadInteractions?.exportBomCsv?.() },
      { id: 'tool-bom-copy', category: 'Workbench Tools', label: 'Copy Assembly BOM Table', shortcut: '', action: () => window.CadInteractions?.copyBomTable?.() },
      { id: 'tool-explode', category: 'Workbench Tools', label: 'Toggle Exploded Assembly View', shortcut: 'X', action: () => window.toggleExplode?.() },
      { id: 'tool-bbox', category: 'Workbench Tools', label: 'Toggle Bounding Box Envelope', shortcut: 'B', action: () => toggleBoundingBox() },

      { id: 'cap-quick-copy', category: 'Capture Studio', label: 'Quick Copy 2× Studio Render to Clipboard', shortcut: 'Ctrl+Shift+C', action: () => window.SnapshotEngine?.quickCopyStudioRender?.() },
      { id: 'cap-mode-studio', category: 'Capture Studio', label: 'Capture Studio: Mode 1 — Studio Render', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-none')?.click(); } },
      { id: 'cap-mode-review', category: 'Capture Studio', label: 'Capture Studio: Mode 2 — Engineering Review Shot', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-review')?.click(); } },
      { id: 'cap-mode-iso', category: 'Capture Studio', label: 'Capture Studio: Mode 3 — ISO 7200 Spec Sheet', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-full')?.click(); } },

      { id: 'view-fit', category: 'Camera & Navigation', label: 'Zoom to Fit All', shortcut: 'F', action: () => window.autoFitCamera?.() },
      { id: 'view-iso', category: 'Camera & Navigation', label: 'Camera: Isometric View', shortcut: '1', action: () => document.getElementById('btn-view-iso')?.click() },
      { id: 'view-top', category: 'Camera & Navigation', label: 'Camera: Top Plan View', shortcut: '2', action: () => document.getElementById('btn-view-top')?.click() },
      { id: 'view-front', category: 'Camera & Navigation', label: 'Camera: Front Elevation View', shortcut: '3', action: () => document.getElementById('btn-view-front')?.click() },
      { id: 'view-right', category: 'Camera & Navigation', label: 'Camera: Right Profile View', shortcut: '4', action: () => document.getElementById('btn-view-right')?.click() },
      { id: 'view-ortho', category: 'Camera & Navigation', label: 'Toggle Orthographic / Perspective Camera', shortcut: 'O', action: () => window.toggleOrthoPersp?.() },

      { id: 'pref-theme', category: 'Preferences', label: 'Toggle Theme (Industrial Dark / Studio Light)', shortcut: '', action: () => toggleTheme() },
      { id: 'pref-units', category: 'Preferences', label: 'Cycle Display Units (mm / cm / m / in / ft)', shortcut: 'U', action: () => cycleUnitsMulti() }
    ];
  }

  function renderCommandPaletteList(query = '') {
    if (typeof document === 'undefined') return;
    const listEl = document.getElementById('cmd-palette-list');
    if (!listEl) return;

    const q = String(query || '').trim().toLowerCase();
    const allCmds = getCommandDefinitions();
    filteredCommands = q
      ? allCmds.filter(c => c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q) || c.shortcut.toLowerCase().includes(q))
      : allCmds;

    if (cmdPaletteSelectedIndex >= filteredCommands.length) {
      cmdPaletteSelectedIndex = 0;
    }

    listEl.innerHTML = '';
    let lastCategory = null;

    filteredCommands.forEach((cmd, idx) => {
      if (cmd.category !== lastCategory) {
        lastCategory = cmd.category;
        const catEl = document.createElement('div');
        catEl.className = 'cmd-palette-category';
        catEl.textContent = cmd.category;
        listEl.appendChild(catEl);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-palette-item' + (idx === cmdPaletteSelectedIndex ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-cmd-id', cmd.id);

      const labelSpan = document.createElement('span');
      labelSpan.textContent = cmd.label;
      btn.appendChild(labelSpan);

      if (cmd.shortcut) {
        const kbd = document.createElement('span');
        kbd.className = 'cmd-palette-kbd';
        kbd.textContent = cmd.shortcut;
        btn.appendChild(kbd);
      }

      btn.addEventListener('click', () => {
        closeCommandPalette();
        cmd.action();
      });

      listEl.appendChild(btn);
    });
  }

  function openCommandPalette() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('command-palette-modal');
    if (!modal) return;
    isCmdPaletteOpen = true;
    cmdPaletteSelectedIndex = 0;
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    const input = document.getElementById('cmd-palette-input');
    if (input) {
      input.value = '';
      renderCommandPaletteList('');
      if (typeof input.focus === 'function') input.focus();
    } else {
      renderCommandPaletteList('');
    }
  }

  function closeCommandPalette() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('command-palette-modal');
    if (!modal) return;
    isCmdPaletteOpen = false;
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
  }

  function toggleCommandPalette() {
    if (isCmdPaletteOpen) closeCommandPalette();
    else openCommandPalette();
  }

  function setupCommandPalette() {
    if (typeof document === 'undefined') return;
    const btnCmd = document.getElementById('btn-cmd-palette');
    btnCmd?.addEventListener('click', () => toggleCommandPalette());

    const modal = document.getElementById('command-palette-modal');
    modal?.addEventListener('click', (e) => {
      if (e && e.target === modal) closeCommandPalette();
    });

    const input = document.getElementById('cmd-palette-input');
    input?.addEventListener('input', () => {
      cmdPaletteSelectedIndex = 0;
      renderCommandPaletteList(input.value);
    });

    input?.addEventListener('keydown', (e) => {
      if (!isCmdPaletteOpen) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filteredCommands.length > 0) {
          cmdPaletteSelectedIndex = (cmdPaletteSelectedIndex + 1) % filteredCommands.length;
          renderCommandPaletteList(input.value);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filteredCommands.length > 0) {
          cmdPaletteSelectedIndex = (cmdPaletteSelectedIndex - 1 + filteredCommands.length) % filteredCommands.length;
          renderCommandPaletteList(input.value);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selected = filteredCommands[cmdPaletteSelectedIndex];
        if (selected) {
          closeCommandPalette();
          selected.action();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCommandPalette();
      }
    });
  }

  // =========================================================================
  // 6. C# Host Typed IPC Message Handling & Input Focus State Reporting
  // =========================================================================
  function handleHostMessage(rawMsg) {
    if (!rawMsg) return false;
    let msg = rawMsg;
    if (typeof rawMsg === 'string') {
      try {
        msg = JSON.parse(rawMsg);
      } catch (err) {
        return false;
      }
    }
    if (!msg || typeof msg !== 'object') return false;

    const msgType = String(msg.type || msg.action || '').toUpperCase();
    const payload = (msg.payload && typeof msg.payload === 'object') ? msg.payload : msg;

    switch (msgType) {
      case 'APP_VERSION': {
        const version = payload.version || msg.version;
        if (typeof version === 'string' && version.trim()) {
          const normalized = version.trim().startsWith('v') ? version.trim() : ('v' + version.trim());
          if (typeof window !== 'undefined') {
            window.APP_CURRENT_VERSION = normalized;
            if (window.CadStore) window.CadStore.version = normalized;
            if (window.AutoUpdater && typeof window.AutoUpdater.setCurrentVersion === 'function') {
              window.AutoUpdater.setCurrentVersion(normalized);
            }
          }
          if (typeof document !== 'undefined') {
            const verEl = document.getElementById('hint-version-text');
            if (verEl) verEl.innerText = normalized;
          }
        }
        return true;
      }

      case 'HOST_TOAST': {
        const text = payload.message || msg.message;
        if (text && typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(String(text));
        }
        return true;
      }

      case 'UPDATE_PROGRESS': {
        if (typeof window !== 'undefined' && typeof window.onUpdateDownloadProgress === 'function') {
          window.onUpdateDownloadProgress(payload.percent, payload.receivedBytes, payload.totalBytes);
        }
        return true;
      }

      case 'UPDATE_READY': {
        if (typeof window !== 'undefined' && typeof window.onUpdateDownloadCompleted === 'function') {
          window.onUpdateDownloadCompleted(payload.version);
        }
        return true;
      }

      case 'UPDATE_ERROR': {
        const errText = payload.error || payload.message || msg.error || 'Update error';
        if (typeof window !== 'undefined' && typeof window.onUpdateError === 'function') {
          window.onUpdateError(errText);
        }
        return true;
      }

      case 'RESET_SCENE': {
        if (isCmdPaletteOpen) closeCommandPalette();
        if (typeof window !== 'undefined' && typeof window.clearModel === 'function') {
          window.clearModel();
        }
        return true;
      }

      default:
        return false;
    }
  }

  let hostListenersBound = false;
  function setupHostMessageListeners() {
    if (hostListenersBound || typeof window === 'undefined') return;
    hostListenersBound = true;

    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.addEventListener === 'function') {
      window.chrome.webview.addEventListener('message', (e) => {
        if (e && e.data) handleHostMessage(e.data);
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const reportFocus = (isFocused) => {
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
          window.chrome.webview.postMessage({
            type: 'INPUT_FOCUS_STATE',
            action: 'INPUT_FOCUS_STATE',
            isFocused: Boolean(isFocused)
          });
        }
      };

      const isEditable = (el) => {
        if (!el) return false;
        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
      };

      document.addEventListener('focusin', (e) => {
        if (isEditable(e && e.target)) reportFocus(true);
      });
      document.addEventListener('focusout', (e) => {
        if (isEditable(e && e.target)) reportFocus(false);
      });
    }
  }

  // =========================================================================
  // 7. Drawer, Measure v2, Analysis, Theme & Bounding Box Controllers
  // =========================================================================
  function setupMeasureV2Listeners() {
    const btnPinMeasure = document.getElementById('btn-pin-measure');
    btnPinMeasure?.addEventListener('click', () => {
      const pinned = window.MeasureEngine?.pinMeasurement?.();
      if (!pinned && typeof window.showToast === 'function') {
        window.showToast('Measure an edge, hole, or two points first to pin it.');
      }
    });

    const btnClearPins = document.getElementById('btn-clear-pins');
    btnClearPins?.addEventListener('click', () => {
      window.MeasureEngine?.clearPinnedMeasurements?.();
    });

    const btnWall = document.getElementById('btn-measure-wall');
    const btnClearance = document.getElementById('btn-measure-clearance');

    btnWall?.addEventListener('click', () => {
      const active = window.MeasureEngine?.toggleWallThicknessMode?.();
      const isNowActive = (typeof active === 'boolean') ? active : !btnWall.classList.contains('active');
      btnWall.classList.toggle('active', isNowActive);
      if (isNowActive && btnClearance) {
        btnClearance.classList.remove('active');
      }
    });

    btnClearance?.addEventListener('click', () => {
      const active = window.MeasureEngine?.toggleClearanceMode?.();
      const isNowActive = (typeof active === 'boolean') ? active : !btnClearance.classList.contains('active');
      btnClearance.classList.toggle('active', isNowActive);
      if (isNowActive && btnWall) {
        btnWall.classList.remove('active');
      }
    });
  }

  // =========================================================================
  // 7a. v3.1 RealView Studio, SSAO, Dual-Section, Tilt & BOM Controls
  // =========================================================================
  const REALVIEW_SCENE_LABELS = {
    sw_studio_light: '3-Point Light',
    industrial_dark: 'Dark Studio',
    showroom: 'Showroom'
  };

  let isSectionTiltSnap15 = false;

  function getDrawerWidthPx() {
    if (typeof document !== 'undefined') {
      const drawer = document.getElementById('inspector-drawer');
      if (drawer && typeof drawer.offsetWidth === 'number' && drawer.offsetWidth > 0) {
        return drawer.offsetWidth;
      }
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && document.documentElement) {
        const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--token-drawer-width');
        const parsed = parseFloat(raw);
        if (isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    return 360;
  }

  function notifyViewportInset(openState, immediate) {
    if (typeof window !== 'undefined' && typeof window.setActiveViewportInset === 'function') {
      const insetPx = openState ? getDrawerWidthPx() : 0;
      window.setActiveViewportInset(insetPx, Boolean(immediate));
    }
  }

  function applyDefaultDrawerForModel(bodyCount) {
    const count = (typeof bodyCount === 'number' && isFinite(bodyCount))
      ? bodyCount
      : (typeof window !== 'undefined' && Array.isArray(window.modelBodies) ? window.modelBodies.length : 0);
    if (count > 1) {
      openDrawer('tree');
      notifyViewportInset(true, true);
    } else {
      if (isDrawerOpen) {
        closeDrawer();
      }
      notifyViewportInset(false, true);
    }
  }

  function syncRealViewSceneUi(sceneId) {
    if (typeof document === 'undefined') return;
    const normalized = String(sceneId || 'industrial_dark').toLowerCase();
    const btns = document.querySelectorAll ? document.querySelectorAll('.realview-scene-btn[data-realview-scene]') : [];
    if (btns && typeof btns.forEach === 'function') {
      btns.forEach((b) => {
        const id = b.dataset ? b.dataset.realviewScene : (typeof b.getAttribute === 'function' ? b.getAttribute('data-realview-scene') : '');
        if (b.classList) b.classList.toggle('active', id === normalized);
      });
    }
    const badge = document.getElementById('realview-scene-badge');
    if (badge) {
      badge.innerText = REALVIEW_SCENE_LABELS[normalized] || normalized;
    }
  }

  function selectRealViewScene(sceneId) {
    const normalized = String(sceneId || 'industrial_dark').trim().toLowerCase();
    if (typeof window !== 'undefined' && typeof window.setRealViewScene === 'function') {
      window.setRealViewScene(normalized, { enableRealView: true });
    }
    syncRealViewSceneUi(normalized);
    const btnRv = typeof document !== 'undefined' ? document.getElementById('btn-realview') : null;
    if (btnRv && btnRv.classList) {
      btnRv.classList.add('active');
    }
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(`RealView Studio: ${REALVIEW_SCENE_LABELS[normalized] || normalized}`);
    }
  }

  function syncSsaoUi(enabled) {
    if (typeof document === 'undefined') return;
    const isOn = Boolean(enabled);
    const chk = document.getElementById('chk-ssao-toggle');
    if (chk) chk.checked = isOn;
    const btn = document.getElementById('btn-ssao-toggle');
    if (btn) {
      if (btn.classList) btn.classList.toggle('active', isOn);
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      btn.innerText = isOn ? 'ON' : 'OFF';
    }
  }

  function toggleSsaoControl(forceState) {
    const current = (typeof window !== 'undefined' && typeof window.isSsaoEnabled === 'function')
      ? Boolean(window.isSsaoEnabled())
      : Boolean(typeof document !== 'undefined' && document.getElementById('chk-ssao-toggle')?.checked);
    const next = (typeof forceState === 'boolean') ? forceState : !current;
    if (typeof window !== 'undefined' && typeof window.setSsaoEnabled === 'function') {
      window.setSsaoEnabled(next);
    }
    syncSsaoUi(next);
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(`SSAO Ambient Occlusion: ${next ? 'ON' : 'OFF'}`);
    }
    return next;
  }

  function setupRealViewV2Controls() {
    if (typeof document === 'undefined') return;
    const popover = document.getElementById('realview-studio-popover');
    const btnMenu = document.getElementById('btn-realview-menu');

    const setPopoverOpen = (open) => {
      if (!popover) return;
      const next = Boolean(open);
      if (popover.classList) popover.classList.toggle('open', next);
      if (typeof popover.setAttribute === 'function') popover.setAttribute('aria-hidden', next ? 'false' : 'true');
      if (btnMenu && typeof btnMenu.setAttribute === 'function') btnMenu.setAttribute('aria-expanded', next ? 'true' : 'false');
      if (btnMenu && btnMenu.classList) btnMenu.classList.toggle('active', next);
    };

    if (btnMenu && !btnMenu._rvMenuBound) {
      btnMenu._rvMenuBound = true;
      btnMenu.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        const isOpen = popover && popover.classList ? popover.classList.contains('open') : false;
        setPopoverOpen(!isOpen);
      });
    }

    const sceneBtns = document.querySelectorAll ? document.querySelectorAll('.realview-scene-btn[data-realview-scene]') : [];
    if (sceneBtns && typeof sceneBtns.forEach === 'function') {
      sceneBtns.forEach((btn) => {
        if (btn._rvSceneBound) return;
        btn._rvSceneBound = true;
        btn.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          const sceneId = btn.dataset ? btn.dataset.realviewScene : (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-realview-scene') : 'industrial_dark');
          selectRealViewScene(sceneId);
        });
      });
    }

    const chkSsao = document.getElementById('chk-ssao-toggle');
    if (chkSsao && !chkSsao._ssaoBound) {
      chkSsao._ssaoBound = true;
      chkSsao.addEventListener('change', () => {
        toggleSsaoControl(Boolean(chkSsao.checked));
      });
    }

    const btnSsao = document.getElementById('btn-ssao-toggle');
    if (btnSsao && !btnSsao._ssaoBound) {
      btnSsao._ssaoBound = true;
      btnSsao.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        toggleSsaoControl();
      });
    }

    if (popover && !document._rvPopoverGlobalBound && typeof document.addEventListener === 'function') {
      document._rvPopoverGlobalBound = true;
      document.addEventListener('click', (e) => {
        const pop = document.getElementById('realview-studio-popover');
        if (!pop || !pop.classList || !pop.classList.contains('open')) return;
        const target = e ? e.target : null;
        if (target && (target === pop || target === btnMenu || (typeof pop.contains === 'function' && pop.contains(target)) || (btnMenu && typeof btnMenu.contains === 'function' && btnMenu.contains(target)))) {
          return;
        }
        setPopoverOpen(false);
      });
      document.addEventListener('keydown', (e) => {
        if (!e || e.key !== 'Escape') return;
        const pop = document.getElementById('realview-studio-popover');
        if (!pop || !pop.classList || !pop.classList.contains('open')) return;
        setPopoverOpen(false);
      });
    }

    if (typeof window !== 'undefined' && typeof window.getRealViewScene === 'function') {
      syncRealViewSceneUi(window.getRealViewScene());
    }
    if (typeof window !== 'undefined' && typeof window.isSsaoEnabled === 'function') {
      syncSsaoUi(window.isSsaoEnabled());
    }
  }

  function invokeDualSectionToggle(enable, secondaryAxis) {
    const fn = (typeof window !== 'undefined' && window.SectionEngine && typeof window.SectionEngine.toggleDualSectionPlane === 'function')
      ? window.SectionEngine.toggleDualSectionPlane
      : ((typeof window !== 'undefined' && typeof window.toggleDualSectionPlane === 'function') ? window.toggleDualSectionPlane : null);
    if (!fn) return null;
    const res = fn(enable, secondaryAxis);
    if (res && typeof res === 'object') {
      syncSectionV31Ui({ dual: res.active, secondaryAxis: res.secondaryAxis });
    }
    return res;
  }

  function invokeSectionTilt(degrees, options) {
    const fn = (typeof window !== 'undefined' && window.SectionEngine && typeof window.SectionEngine.setSectionTilt === 'function')
      ? window.SectionEngine.setSectionTilt
      : ((typeof window !== 'undefined' && typeof window.setSectionTilt === 'function') ? window.setSectionTilt : null);
    if (!fn) return degrees;
    const res = fn(degrees, options);
    syncSectionV31Ui({ tiltDeg: typeof res === 'number' ? res : degrees });
    return res;
  }

  function syncSectionV31Ui(state) {
    if (typeof document === 'undefined' || !state) return;
    if (typeof state.dual === 'boolean') {
      const btnDual = document.getElementById('btn-sec-dual');
      if (btnDual && btnDual.classList) btnDual.classList.toggle('active', state.dual);
    }
    if (state.secondaryAxis) {
      const axis = String(state.secondaryAxis).toLowerCase();
      const axisBtns = document.querySelectorAll ? document.querySelectorAll('.sec-dual-axis-btn[data-dual-axis]') : [];
      if (axisBtns && typeof axisBtns.forEach === 'function') {
        axisBtns.forEach((b) => {
          const id = b.dataset ? b.dataset.dualAxis : (typeof b.getAttribute === 'function' ? b.getAttribute('data-dual-axis') : '');
          if (b.classList) b.classList.toggle('active', id === axis);
        });
      }
    }
    if (typeof state.tiltDeg === 'number' && isFinite(state.tiltDeg)) {
      const slider = document.getElementById('sec-tilt-slider');
      if (slider) slider.value = String(state.tiltDeg);
      const valEl = document.getElementById('sec-tilt-val');
      if (valEl) valEl.innerText = `${state.tiltDeg > 0 ? '+' : ''}${state.tiltDeg.toFixed(0)}°`;
    }
  }

  function setupSectionV31Controls() {
    if (typeof document === 'undefined') return;

    // Bind fallback listeners only if sectionEngine.js setupSectionListeners is not present
    const hasNativeSectionListeners = (typeof window !== 'undefined' && typeof window.setupSectionListeners === 'function');
    if (!hasNativeSectionListeners) {
      const btnDual = document.getElementById('btn-sec-dual');
      if (btnDual && !btnDual._v31DualBound) {
        btnDual._v31DualBound = true;
        btnDual.addEventListener('click', () => invokeDualSectionToggle());
      }
      const tiltSlider = document.getElementById('sec-tilt-slider');
      if (tiltSlider && !tiltSlider._v31TiltBound) {
        tiltSlider._v31TiltBound = true;
        tiltSlider.addEventListener('input', (e) => {
          const raw = parseFloat(tiltSlider.value);
          invokeSectionTilt(raw, { snap: Boolean(isSectionTiltSnap15 || (e && e.shiftKey)), step: 15 });
        });
      }
    }

    const dualAxisBtns = document.querySelectorAll ? document.querySelectorAll('.sec-dual-axis-btn[data-dual-axis]') : [];
    if (dualAxisBtns && typeof dualAxisBtns.forEach === 'function') {
      dualAxisBtns.forEach((btn) => {
        if (btn._v31DualAxisBound) return;
        btn._v31DualAxisBound = true;
        btn.addEventListener('click', () => {
          const axis = btn.dataset ? btn.dataset.dualAxis : (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-dual-axis') : 'y');
          invokeDualSectionToggle(true, axis);
        });
      });
    }

    const btnTiltSnap = document.getElementById('btn-sec-tilt-snap');
    if (btnTiltSnap && !btnTiltSnap._v31SnapBound) {
      btnTiltSnap._v31SnapBound = true;
      btnTiltSnap.addEventListener('click', () => {
        isSectionTiltSnap15 = !isSectionTiltSnap15;
        if (btnTiltSnap.classList) btnTiltSnap.classList.toggle('active', isSectionTiltSnap15);
        const slider = document.getElementById('sec-tilt-slider');
        if (slider) {
          slider.step = isSectionTiltSnap15 ? '15' : '1';
          if (isSectionTiltSnap15) {
            invokeSectionTilt(parseFloat(slider.value) || 0, { snap: true, step: 15 });
          }
        }
      });
    }

    const btnTiltReset = document.getElementById('btn-sec-tilt-reset');
    if (btnTiltReset && !btnTiltReset._v31ResetBound) {
      btnTiltReset._v31ResetBound = true;
      btnTiltReset.addEventListener('click', () => {
        invokeSectionTilt(0);
      });
    }
  }

  function setupBomExportControls() {
    if (typeof document === 'undefined') return;
    const btnCsv = document.getElementById('btn-export-bom-csv');
    if (btnCsv && !btnCsv._bomBound) {
      btnCsv._bomBound = true;
      btnCsv.addEventListener('click', () => {
        window.CadInteractions?.exportBomCsv?.();
      });
    }
    const btnCopy = document.getElementById('btn-copy-bom');
    if (btnCopy && !btnCopy._bomBound) {
      btnCopy._bomBound = true;
      btnCopy.addEventListener('click', () => {
        window.CadInteractions?.copyBomTable?.();
      });
    }
  }

  function initWorkbenchUI() {
    createDrawerStructure();
    setupThemeSwitcher();
    setupBoundingBoxEngine();
    setupDrawerKeyboardEtiquette();
    setupCommandPalette();
    setupAnalysisListeners();
    setupMeasureV2Listeners();
    setupRealViewV2Controls();
    setupSectionV31Controls();
    setupBomExportControls();
    setupExplodeKeyboardGuard();
    hookExplodeLifecycle();
    updateExplodeToolState();
    setupPreferencePersistence();
    restoreSavedPreferences();
    setupHostMessageListeners();
    if (typeof window !== 'undefined' && window.CadInteractions && typeof window.CadInteractions.init === 'function') {
      window.CadInteractions.init();
    }
    if (typeof window !== 'undefined' && window.AutoUpdater && typeof window.AutoUpdater.bindDomListeners === 'function') {
      window.AutoUpdater.bindDomListeners();
    }
  }

  const mapToolToTab = {
    'btn-tree': 'tree',
    'btn-measure': 'measure',
    'btn-section': 'section',
    'btn-props': 'mass',
    'btn-analysis': 'analysis',
    'btn-snapshot': 'export'
  };

  const mapTabToTool = {
    'tree': 'btn-tree',
    'measure': 'btn-measure',
    'section': 'btn-section',
    'mass': 'btn-props',
    'analysis': 'btn-analysis',
    'export': 'btn-snapshot'
  };

  function createDrawerStructure() {
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll('.drawer-tab').forEach(tabBtn => {
      tabBtn.addEventListener('click', () => {
        const tab = tabBtn.dataset.tab;
        switchDrawerTab(tab);
      });
    });

    ['btn-close-drawer', 'btn-close-tree', 'btn-close-props', 'btn-close-snapshot'].forEach(btnId => {
      document.getElementById(btnId)?.addEventListener('click', (e) => {
        e?.stopPropagation?.();
        closeDrawer();
      });
    });

    Object.entries(mapToolToTab).forEach(([btnId, tabName]) => {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.addEventListener('click', (e) => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          toggleDrawer(tabName);
        });
      }
    });
  }

  function toggleDrawer(tabName = 'tree') {
    if (isDrawerOpen && activeTab === tabName) {
      closeDrawer();
    } else {
      openDrawer(tabName);
    }
  }

  function openDrawer(tabName = 'tree') {
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;
    isDrawerOpen = true;
    drawer.classList.add('open');
    if (document.body) document.body.classList.add('drawer-open');
    notifyViewportInset(true, false);
    switchDrawerTab(tabName);
  }

  function closeDrawer() {
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;
    const closingTab = activeTab;
    isDrawerOpen = false;
    drawer.classList.remove('open');
    if (document.body) document.body.classList.remove('drawer-open');
    notifyViewportInset(false, false);

    Object.keys(mapToolToTab).forEach(btnId => {
      document.getElementById(btnId)?.classList.remove('active');
    });

    drawer.querySelectorAll('.drawer-tab').forEach(t => t.classList.remove('active'));

    if (closingTab === 'measure' && typeof window.toggleMeasureMode === 'function' && window.isMeasureActive) {
      window.toggleMeasureMode(false);
    }
    if (closingTab === 'section' && typeof window.toggleSectionView === 'function' && window.isSectionActive) {
      window.toggleSectionView(false);
    }
    if (closingTab === 'export' && window.SnapshotEngine && typeof window.SnapshotEngine.onCaptureStudioVisibilityChanged === 'function') {
      window.SnapshotEngine.onCaptureStudioVisibilityChanged(false);
    }
    if (window.CadAnalysis && typeof window.CadAnalysis.isPickingFace === 'function' && window.CadAnalysis.isPickingFace()) {
      window.CadAnalysis.stopFacePicking();
    }
    if (window.CadAnalysis && typeof window.CadAnalysis.hideDraftLegend === 'function') {
      window.CadAnalysis.hideDraftLegend();
    }
    if (window.CadAnalysis && typeof window.CadAnalysis.toggleDraftAngle === 'function') {
      const isDraftOn = typeof window.CadAnalysis.isDraftActive === 'function'
        ? window.CadAnalysis.isDraftActive()
        : (typeof window.CadAnalysis.isDraftAngleActive === 'function' && window.CadAnalysis.isDraftAngleActive());
      if (isDraftOn) {
        window.CadAnalysis.toggleDraftAngle(false);
      }
    }
  }

  function switchDrawerTab(tabName) {
    const previousTab = activeTab;
    activeTab = tabName;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll('.drawer-tab').forEach(t => {
      const isNowActive = (t.dataset.tab === tabName);
      t.classList.toggle('active', isNowActive);
      if (isNowActive && typeof t.scrollIntoView === 'function') {
        t.scrollIntoView({ inline: 'nearest', behavior: 'smooth' });
      }
    });

    drawer.querySelectorAll('.drawer-tab-content, .drawer-tab-pane').forEach(c => {
      const isActive = c.dataset.tab === tabName;
      c.style.display = isActive ? 'flex' : 'none';
      c.classList.toggle('active', isActive);
    });

    const innerPanels = {
      tree: 'tree-panel',
      measure: 'measure-card',
      section: 'section-panel',
      mass: 'props-card',
      analysis: 'analysis-panel',
      export: 'snapshot-panel'
    };
    const currentInner = innerPanels[tabName];
    if (currentInner) {
      const el = document.getElementById(currentInner);
      if (el) el.style.display = 'flex';
    }

    const targetToolId = mapTabToTool[tabName] || null;
    Object.keys(mapToolToTab).forEach(btnId => {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.classList.toggle('active', isDrawerOpen && btnId === targetToolId);
      }
    });

    if (previousTab !== tabName) {
      if (previousTab === 'measure' && typeof window.toggleMeasureMode === 'function' && window.isMeasureActive) {
        window.toggleMeasureMode(false);
      }
      if (previousTab === 'section' && typeof window.toggleSectionView === 'function' && window.isSectionActive) {
        window.toggleSectionView(false);
      }
      if (previousTab === 'export' && window.SnapshotEngine && typeof window.SnapshotEngine.onCaptureStudioVisibilityChanged === 'function') {
        window.SnapshotEngine.onCaptureStudioVisibilityChanged(false);
      }
      if (window.CadAnalysis && typeof window.CadAnalysis.isPickingFace === 'function' && window.CadAnalysis.isPickingFace()) {
        window.CadAnalysis.stopFacePicking();
      }
      if (previousTab === 'analysis') {
        if (window.CadAnalysis && typeof window.CadAnalysis.hideDraftLegend === 'function') {
          window.CadAnalysis.hideDraftLegend();
        }
        if (window.CadAnalysis && typeof window.CadAnalysis.toggleDraftAngle === 'function') {
          const isDraftOn = typeof window.CadAnalysis.isDraftActive === 'function'
            ? window.CadAnalysis.isDraftActive()
            : (typeof window.CadAnalysis.isDraftAngleActive === 'function' && window.CadAnalysis.isDraftAngleActive());
          if (isDraftOn) {
            window.CadAnalysis.toggleDraftAngle(false);
          }
        }
      }
    }

    if (tabName === 'measure') {
      if (typeof window.toggleMeasureMode === 'function' && !window.isMeasureActive) {
        window.toggleMeasureMode(true);
      }
    } else if (tabName === 'section') {
      if (typeof window.toggleSectionView === 'function' && !window.isSectionActive) {
        window.toggleSectionView(true);
      }
    } else if (tabName === 'mass') {
      if (typeof window.updatePhysicalPropertiesCard === 'function') {
        window.updatePhysicalPropertiesCard();
      }
    } else if (tabName === 'export') {
      if (typeof window.initSnapshotSystem === 'function') {
        window.initSnapshotSystem();
      }
      if (window.SnapshotEngine && typeof window.SnapshotEngine.onCaptureStudioVisibilityChanged === 'function') {
        window.SnapshotEngine.onCaptureStudioVisibilityChanged(isDrawerOpen);
      }
    }
  }

  function setupAnalysisListeners() {
    document.getElementById('btn-run-collision')?.addEventListener('click', () => {
      if (window.CadAnalysis?.checkCollisions) window.CadAnalysis.checkCollisions();
    });
    document.getElementById('btn-toggle-com')?.addEventListener('click', () => {
      if (window.CadAnalysis?.toggleCenterOfMass) window.CadAnalysis.toggleCenterOfMass();
    });
    document.getElementById('btn-toggle-draft')?.addEventListener('click', () => {
      if (window.CadAnalysis?.toggleDraftAngle) window.CadAnalysis.toggleDraftAngle();
    });
    document.getElementById('btn-preview-blueprint')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.openBlueprintPreview) window.BlueprintEngine.openBlueprintPreview();
    });
    document.getElementById('btn-generate-blueprint')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadPng) window.BlueprintEngine.downloadPng();
      else if (window.BlueprintSvg?.generateAndDownload) window.BlueprintSvg.generateAndDownload();
    });
    document.getElementById('btn-blueprint-pdf')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadPdf) window.BlueprintEngine.downloadPdf();
    });
    document.getElementById('btn-blueprint-svg')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadSvg) window.BlueprintEngine.downloadSvg();
    });

    document.getElementById('btn-close-blueprint-modal')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.closeBlueprintPreview) window.BlueprintEngine.closeBlueprintPreview();
    });
    document.getElementById('blueprint-preview-modal')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'blueprint-preview-modal') {
        if (window.BlueprintEngine?.closeBlueprintPreview) window.BlueprintEngine.closeBlueprintPreview();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const modal = document.getElementById('blueprint-preview-modal');
        if (modal && modal.style.display !== 'none' && window.BlueprintEngine?.closeBlueprintPreview) {
          window.BlueprintEngine.closeBlueprintPreview();
        }
      }
    });

    document.getElementById('btn-bp-proj-first')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.refreshBlueprintPreview) {
        window.BlueprintEngine.refreshBlueprintPreview({ projection: 'first' });
      }
    });
    document.getElementById('btn-bp-proj-third')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.refreshBlueprintPreview) {
        window.BlueprintEngine.refreshBlueprintPreview({ projection: 'third' });
      }
    });
    document.getElementById('btn-bp-hlr-dashed')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.refreshBlueprintPreview) {
        window.BlueprintEngine.refreshBlueprintPreview({ showHiddenLines: true });
      }
    });
    document.getElementById('btn-bp-hlr-clean')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.refreshBlueprintPreview) {
        window.BlueprintEngine.refreshBlueprintPreview({ showHiddenLines: false });
      }
    });

    document.getElementById('btn-bp-export-png')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadPng) window.BlueprintEngine.downloadPng();
    });
    document.getElementById('btn-bp-export-pdf')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadPdf) window.BlueprintEngine.downloadPdf();
    });

    const exportBtns = document.querySelectorAll ? document.querySelectorAll('.model-export-btn[data-export-format]') : [];
    if (exportBtns && typeof exportBtns.forEach === 'function') {
      exportBtns.forEach((btn) => {
        btn.addEventListener('click', async () => {
          const format = btn.getAttribute('data-export-format');
          const exporter = window.ModelExportEngine;
          const group = (typeof cadGroup !== 'undefined' ? cadGroup : null) || window.cadGroup;
          if (!exporter || typeof exporter.exportCurrentModel !== 'function') {
            if (typeof window.showToast === 'function') window.showToast('Model exporter is not ready.');
            return;
          }
          btn.disabled = true;
          try {
            await exporter.exportCurrentModel(format, window.currentLoadedModelName || 'CAD_Model', group);
          } catch (err) {
            if (typeof window.showToast === 'function') {
              window.showToast(`Export error: ${(err && err.message) || 'Failed to export 3D model'}`);
            }
          } finally {
            btn.disabled = false;
          }
        });
      });
    }

    document.getElementById('btn-bp-export-svg')?.addEventListener('click', () => {
      if (window.BlueprintEngine?.downloadSvg) window.BlueprintEngine.downloadSvg();
    });

    document.getElementById('btn-draft-plane-xy')?.addEventListener('click', () => {
      if (window.CadAnalysis?.setPullPlane) window.CadAnalysis.setPullPlane('XY');
    });
    document.getElementById('btn-draft-plane-yz')?.addEventListener('click', () => {
      if (window.CadAnalysis?.setPullPlane) window.CadAnalysis.setPullPlane('YZ');
    });
    document.getElementById('btn-draft-plane-zx')?.addEventListener('click', () => {
      if (window.CadAnalysis?.setPullPlane) window.CadAnalysis.setPullPlane('ZX');
    });
    document.getElementById('btn-draft-flip')?.addEventListener('click', () => {
      if (window.CadAnalysis?.flipPullDirection) window.CadAnalysis.flipPullDirection();
    });
    document.getElementById('btn-flip-draft-pull')?.addEventListener('click', () => {
      if (window.CadAnalysis?.flipPullDirection) window.CadAnalysis.flipPullDirection();
    });

    const btnPickFace = document.getElementById('btn-draft-pick-face') || document.getElementById('btn-pick-draft-face');
    btnPickFace?.addEventListener('click', () => {
      if (window.CadAnalysis?.isPickingFace && window.CadAnalysis.isPickingFace()) {
        window.CadAnalysis.stopFacePicking();
      } else if (window.CadAnalysis?.startFacePicking) {
        window.CadAnalysis.startFacePicking();
      }
    });

    document.getElementById('draft-plane-select')?.addEventListener('change', (e) => {
      if (window.CadAnalysis?.setPullPlane) window.CadAnalysis.setPullPlane(e.target.value);
    });

    const angleSlider = document.getElementById('draft-angle-slider') || document.getElementById('draft-threshold-input');
    const handleAngleInput = (e) => {
      const targetVal = e && e.target ? e.target.value : e;
      const val = parseFloat(targetVal);
      if (!isNaN(val) && window.CadAnalysis?.setDraftThreshold) {
        window.CadAnalysis.setDraftThreshold(val);
      }
    };
    angleSlider?.addEventListener('input', handleAngleInput);
    angleSlider?.addEventListener('change', handleAngleInput);

    const btnOverhang = document.getElementById('btn-toggle-overhang');
    btnOverhang?.addEventListener('click', () => {
      const active = window.CadAnalysis?.toggleOverhangHeatmap?.();
      if (typeof active === 'boolean') {
        btnOverhang.classList.toggle('active', active);
      } else {
        btnOverhang.classList.toggle('active');
      }
    });

    const overhangSlider = document.getElementById('overhang-angle-slider');
    const handleOverhangAngle = (e) => {
      const val = parseFloat(e?.target ? e.target.value : e);
      if (!isNaN(val)) {
        const valBadge = document.getElementById('overhang-angle-val');
        if (valBadge) valBadge.innerText = `${val}°`;
        window.CadAnalysis?.setOverhangThreshold?.(val);
      }
    };
    overhangSlider?.addEventListener('input', handleOverhangAngle);
    overhangSlider?.addEventListener('change', handleOverhangAngle);

    document.getElementById('overhang-axis-select')?.addEventListener('change', (e) => {
      window.CadAnalysis?.setOverhangAxis?.(e.target.value);
    });

    const btnManifold = document.getElementById('btn-toggle-manifold');
    btnManifold?.addEventListener('click', () => {
      const active = window.CadAnalysis?.toggleManifoldEdges?.();
      if (typeof active === 'boolean') {
        btnManifold.classList.toggle('active', active);
      } else {
        btnManifold.classList.toggle('active');
      }
    });
  }

  function setupThemeSwitcher() {
    const themeBtn = document.getElementById('btn-theme-switch');
    if (themeBtn && !themeBtn._themeBound) {
      themeBtn._themeBound = true;
      themeBtn.addEventListener('click', () => toggleTheme());
    }
  }

  function toggleTheme(targetTheme, options) {
    activeTheme = targetTheme || (activeTheme === 'dark' ? 'light' : 'dark');
    const isLight = (activeTheme === 'light');

    applyDomThemeAttributes(activeTheme);

    if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.set === 'function') {
      window.CadStore.set('theme', activeTheme, { silent: true });
    }

    if (typeof window.updateThemeLighting === 'function') {
      window.updateThemeLighting(isLight);
    }

    const ThreeLib = window.THREE || (typeof THREE !== 'undefined' ? THREE : null);
    if (window.scene && ThreeLib) {
      const bgHex = isLight ? 0xF1F4F9 : 0x111317;
      window.scene.background = new ThreeLib.Color(bgHex);
    }

    if (window.gridHelper && window.gridHelper.material && ThreeLib) {
      const gridColor = isLight ? new ThreeLib.Color(0xCBD5E1) : new ThreeLib.Color(0x262B35);
      const centerColor = new ThreeLib.Color(0xEA580C);
      const setMatColor = (mat, col) => {
        if (!mat || !mat.color) return;
        if (typeof mat.color.copy === 'function') {
          mat.color.copy(col);
        } else if (typeof mat.color.setHex === 'function') {
          mat.color.setHex(col.getHex ? col.getHex() : col);
        } else {
          mat.color = col;
        }
      };
      if (Array.isArray(window.gridHelper.material)) {
        if (window.gridHelper.material[0]) setMatColor(window.gridHelper.material[0], centerColor);
        if (window.gridHelper.material[1]) setMatColor(window.gridHelper.material[1], gridColor);
      } else {
        setMatColor(window.gridHelper.material, gridColor);
      }
    }

    const sunIcon = document.getElementById('theme-icon-sun');
    const moonIcon = document.getElementById('theme-icon-moon');
    const themeBtn = document.getElementById('btn-theme-switch');
    const label = document.getElementById('theme-btn-label');
    if (sunIcon && moonIcon) {
      sunIcon.style.display = isLight ? 'none' : 'block';
      moonIcon.style.display = isLight ? 'block' : 'none';
    }
    if (themeBtn) {
      themeBtn.title = isLight ? 'Switch to Industrial Dark Workbench' : 'Switch to Studio Light Workbench';
    }
    if (label) {
      label.innerText = isLight ? 'Light' : 'Dark';
    }

    if (isBoundingBoxActive && bboxHelperGroup && typeof bboxHelperGroup.traverse === 'function') {
      const bboxColorHex = isLight ? 0xEA580C : 0xF97316;
      bboxHelperGroup.traverse((child) => {
        if (child && child.isLineSegments && child.material && child.material.color) {
          if (typeof child.material.color.setHex === 'function') {
            child.material.color.setHex(bboxColorHex);
          } else {
            child.material.color = bboxColorHex;
          }
        }
      });
    }

    savePreferences({ theme: activeTheme });
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(LEGACY_THEME_KEY, activeTheme);
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[WorkbenchUI] Legacy theme sync skipped:', err && err.message ? err.message : err);
      }
    }

    if (!(options && options.silent) && typeof window.showToast === 'function') {
      window.showToast(`Theme: ${isLight ? 'Studio Light Workbench' : 'Industrial Dark Workbench'}`);
    }
  }

  function setupBoundingBoxEngine() {
    const ThreeLib = window.THREE || (typeof THREE !== 'undefined' ? THREE : null);
    if (!ThreeLib) return;
    bboxHelperGroup = new ThreeLib.Group();
    bboxHelperGroup.name = 'bboxCalloutGroup';
    if (window.scene) window.scene.add(bboxHelperGroup);

    const bboxBtn = document.getElementById('btn-bbox-hud');
    if (bboxBtn && !bboxBtn._bboxBound) {
      bboxBtn._bboxBound = true;
      bboxBtn.addEventListener('click', () => toggleBoundingBox());
    }
  }

  function toggleBoundingBox(enable) {
    isBoundingBoxActive = (enable !== undefined) ? enable : !isBoundingBoxActive;
    const btn = document.getElementById('btn-bbox-hud');
    if (btn) btn.classList.toggle('active', isBoundingBoxActive);

    const ThreeLib = window.THREE || (typeof THREE !== 'undefined' ? THREE : null);
    if (!ThreeLib) return;

    if (!bboxHelperGroup && window.scene) {
      bboxHelperGroup = new ThreeLib.Group();
      window.scene.add(bboxHelperGroup);
    }
    if (!bboxHelperGroup) return;

    bboxHelperGroup.clear();

    if (!isBoundingBoxActive || !window.modelGroup) return;

    const box = new ThreeLib.Box3().setFromObject(window.modelGroup);
    if (box.isEmpty()) return;

    const isLight = (activeTheme === 'light');
    const bboxColorHex = isLight ? 0xEA580C : 0xF97316;
    const size = box.getSize(new ThreeLib.Vector3());
    const center = box.getCenter(new ThreeLib.Vector3());

    const boxGeom = new ThreeLib.BoxGeometry(size.x, size.y, size.z);
    const boxEdges = new ThreeLib.EdgesGeometry(boxGeom);
    const boxMat = new ThreeLib.LineBasicMaterial({
      color: bboxColorHex,
      linewidth: 2,
      transparent: true,
      opacity: 0.90
    });
    const boxLine = new ThreeLib.LineSegments(boxEdges, boxMat);
    boxLine.position.copy(center);
    bboxHelperGroup.add(boxLine);

    const dimX = (typeof window.formatDim === 'function') ? window.formatDim(size.x) : `${size.x.toFixed(1)} mm`;
    const dimY = (typeof window.formatDim === 'function') ? window.formatDim(size.y) : `${size.y.toFixed(1)} mm`;
    const dimZ = (typeof window.formatDim === 'function') ? window.formatDim(size.z) : `${size.z.toFixed(1)} mm`;

    if (typeof window.createTextSprite === 'function') {
      const sX = window.createTextSprite(`X: ${dimX}`);
      sX.position.set(center.x, box.min.y - 4, box.max.z + 4);
      bboxHelperGroup.add(sX);

      const sY = window.createTextSprite(`Y: ${dimY}`);
      sY.position.set(box.max.x + 4, center.y, box.max.z + 4);
      bboxHelperGroup.add(sY);

      const sZ = window.createTextSprite(`Z: ${dimZ}`);
      sZ.position.set(box.max.x + 4, box.min.y - 4, center.z);
      bboxHelperGroup.add(sZ);
    }
  }

  function setupDrawerKeyboardEtiquette() {
    if (typeof window.addEventListener !== 'function') return;
    window.addEventListener('keydown', (e) => {
      if (!e) return;

      // Ctrl+K / Cmd+K: Toggle Command Palette
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        toggleCommandPalette();
        return;
      }

      // Ctrl+Shift+C: Instant 2x Studio Render Quick Copy
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.key === 'c' || e.key === 'C')) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (window.SnapshotEngine && typeof window.SnapshotEngine.quickCopyStudioRender === 'function') {
          window.SnapshotEngine.quickCopyStudioRender();
        }
        return;
      }

      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.altKey && !e.metaKey) {
        toggleBoundingBox();
      }
    });
  }

  // =========================================================================
  // 8. Exploded View Tool Adaptation & Shortcut 'X' Interception
  // =========================================================================
  function isSingleBodyStlModel(format, meshCount) {
    const curFormat = format || (typeof window.activeCadFormat !== 'undefined' ? window.activeCadFormat : 'STEP');
    let count;
    if (meshCount !== undefined) {
      count = meshCount;
    } else if (window.modelBodies && Array.isArray(window.modelBodies)) {
      count = window.modelBodies.length;
    } else {
      count = 1;
    }
    return curFormat === 'STL' && count <= 1;
  }

  function updateExplodeToolState(format, meshCount) {
    hookExplodeLifecycle();
    if (typeof document === 'undefined') return;
    const btnExplode = document.getElementById('btn-explode');
    if (!btnExplode) return;

    const curFormat = format || (typeof window.activeCadFormat !== 'undefined' ? window.activeCadFormat : 'STEP');
    let count;
    if (meshCount !== undefined) {
      count = meshCount;
    } else if (window.modelBodies && Array.isArray(window.modelBodies)) {
      count = window.modelBodies.length;
    } else {
      count = 1;
    }

    const isSingleStl = (curFormat === 'STL' && count <= 1);

    if (isSingleStl) {
      btnExplode.disabled = true;
      btnExplode.setAttribute('disabled', 'true');
      btnExplode.classList.add('disabled');
      btnExplode.style.opacity = '0.4';
      btnExplode.style.pointerEvents = 'none';
      btnExplode.style.cursor = 'not-allowed';
      btnExplode.title = 'Exploded view requires a multi-body assembly';
    } else if (count > 1) {
      btnExplode.disabled = false;
      btnExplode.removeAttribute('disabled');
      btnExplode.classList.remove('disabled');
      btnExplode.style.opacity = '1';
      btnExplode.style.pointerEvents = 'auto';
      btnExplode.style.cursor = 'pointer';
      btnExplode.title = 'Exploded Assembly View [X]';
    } else {
      btnExplode.disabled = false;
      btnExplode.removeAttribute('disabled');
      btnExplode.classList.remove('disabled');
      btnExplode.style.opacity = '0.45';
      btnExplode.style.pointerEvents = 'auto';
      btnExplode.style.cursor = 'pointer';
      btnExplode.title = 'Exploded View (Requires Assembly with 2+ parts)';
    }
  }

  let activeExplodeKeyGuardListener = null;
  function setupExplodeKeyboardGuard() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    if (activeExplodeKeyGuardListener && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', activeExplodeKeyGuardListener, true);
      activeExplodeKeyGuardListener = null;
    }

    const onKeyDown = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key ? e.key.toLowerCase() : '';
      if (key === 'x') {
        if (isSingleBodyStlModel()) {
          e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          if (typeof window.showToast === 'function') {
            window.showToast('Exploded view requires a multi-body assembly with multiple parts');
          }
        }
      }
    };

    activeExplodeKeyGuardListener = onKeyDown;
    window.addEventListener('keydown', onKeyDown, true);
  }

  function hookExplodeLifecycle() {
    if (typeof window === 'undefined') return;
    if (typeof window.buildModelTree === 'function' && !window.buildModelTree._isExplodeHooked) {
      const origBuildModelTree = window.buildModelTree;
      const hookedBuildModelTree = function (meshes) {
        const ret = origBuildModelTree.apply(this, arguments);
        const count = window.modelBodies ? window.modelBodies.length : (meshes ? meshes.length : 1);
        updateExplodeToolState(window.activeCadFormat, count);
        applyDefaultDrawerForModel(count);
        return ret;
      };
      hookedBuildModelTree._isExplodeHooked = true;
      window.buildModelTree = hookedBuildModelTree;
    }

    if (typeof window.initExplodeVectors === 'function' && !window.initExplodeVectors._isExplodeHooked) {
      const origInitExplodeVectors = window.initExplodeVectors;
      const hookedInitExplodeVectors = function () {
        const ret = origInitExplodeVectors.apply(this, arguments);
        updateExplodeToolState();
        return ret;
      };
      hookedInitExplodeVectors._isExplodeHooked = true;
      window.initExplodeVectors = hookedInitExplodeVectors;
    }

    if (typeof window.resetExplodedView === 'function' && !window.resetExplodedView._isExplodeHooked) {
      const origResetExplodedView = window.resetExplodedView;
      const hookedResetExplodedView = function () {
        const ret = origResetExplodedView.apply(this, arguments);
        updateExplodeToolState();
        return ret;
      };
      hookedResetExplodedView._isExplodeHooked = true;
      window.resetExplodedView = hookedResetExplodedView;
    }

    if (typeof window.toggleExplode === 'function' && !window.toggleExplode._isExplodeHooked) {
      const origToggleExplode = window.toggleExplode;
      const hookedToggleExplode = function () {
        if (isSingleBodyStlModel()) {
          if (typeof window.showToast === 'function') {
            window.showToast('Exploded view requires a multi-body assembly with multiple parts');
          }
          return;
        }
        return origToggleExplode.apply(this, arguments);
      };
      hookedToggleExplode._isExplodeHooked = true;
      window.toggleExplode = hookedToggleExplode;
    }
  }

  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      setupExplodeKeyboardGuard();
      hookExplodeLifecycle();
      updateExplodeToolState();
    });
  } else if (typeof window !== 'undefined') {
    setupExplodeKeyboardGuard();
    hookExplodeLifecycle();
  }

  const WorkbenchUI = {
    init: initWorkbenchUI,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    switchDrawerTab,
    isDrawerOpen: () => isDrawerOpen,
    getActiveTab: () => activeTab,
    getActiveTheme: () => activeTheme,
    getActiveDisplayMode: () => activeDisplayMode,
    setDisplayMode,
    toggleTheme,
    toggleBoundingBox,
    updateExplodeToolState,
    isSingleBodyStlModel,
    setupExplodeKeyboardGuard,
    hookExplodeLifecycle,
    openCommandPalette,
    closeCommandPalette,
    toggleCommandPalette,
    isCommandPaletteOpen: () => isCmdPaletteOpen,
    handleHostMessage,
    loadModule,
    selectRealViewScene,
    toggleSsaoControl,
    applyDefaultDrawerForModel,
    getDrawerWidthPx
  };

  if (typeof window !== 'undefined') {
    window.WorkbenchUI = WorkbenchUI;
    window.LazyModuleLoader = LazyModuleLoader;
    window.initWorkbenchUI = initWorkbenchUI;
    window.openDrawer = openDrawer;
    window.closeDrawer = closeDrawer;
    window.toggleDrawer = toggleDrawer;
    window.switchDrawerTab = switchDrawerTab;
    window.toggleTheme = toggleTheme;
    window.toggleBoundingBox = toggleBoundingBox;
    window.updateExplodeToolState = updateExplodeToolState;
    window.isSingleBodyStlModel = isSingleBodyStlModel;
    window.setDisplayMode = setDisplayMode;
  } else if (rootScope) {
    rootScope.WorkbenchUI = WorkbenchUI;
    rootScope.LazyModuleLoader = LazyModuleLoader;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      WorkbenchUI,
      LazyModuleLoader
    };
  }
})(typeof self !== 'undefined' ? self : this);
