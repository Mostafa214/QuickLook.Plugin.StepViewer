/**
 * SolidWorks-Grade Cross-Section View, Precision Frame Manipulator & Dual-Plane Stencil Capping Engine (v3.1)
 * GPU stencil buffer capping (single & dual-plane Quarter Cut), tilt angle with 15° snap,
 * Engineering Orange precision frame manipulator with edge-mounted CNC slider handle & live HUD offset pill.
 */
    // Phase 2 / v3.1: Cross-Section View Functions
    // =============================================================
    const _SECTION_UNIT_FALLBACK = {
      mm: { id: 'mm', label: 'mm', factor: 1, decimals: 2, step: '0.5' },
      cm: { id: 'cm', label: 'cm', factor: 0.1, decimals: 2, step: '0.1' },
      m: { id: 'm', label: 'm', factor: 0.001, decimals: 4, step: '0.001' },
      in: { id: 'in', label: 'in', factor: 1 / 25.4, decimals: 3, step: '0.01' },
      ft: { id: 'ft', label: 'ft', factor: 1 / 304.8, decimals: 4, step: '0.005' }
    };

    const SECTION_COLOR_ORANGE = 0xF97316;
    const SECTION_COLOR_ORANGE_HOT = 0xEA580C;
    const SECTION_COLOR_GLASS_IDLE = 0xF8FAFC;
    const SECTION_COLOR_FRAME_IDLE = 0x94A3B8;
    const SECTION_COLOR_GRAPHITE = 0x334155;
    const SECTION_COLOR_CHEVRON_IDLE = 0xCBD5E1;

    // Dual-Plane (Quarter Cut) & Tilt Angle State
    let isDualSectionActive = false;
    let secondarySectionAxis = 'y';
    let secondarySectionFlipped = false;
    let secondarySectionRatio = 0.5;
    let secondarySectionPlane = (typeof THREE !== 'undefined' && typeof THREE.Plane === 'function')
      ? new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)
      : null;
    let secondarySectionCapMesh = null;
    let secondarySectionPlaneHelperMesh = null;
    let sectionTiltDeg = 0;

    // Precision Section Frame & Handle Material References (disposed cleanly in disposeSectionGroup)
    let sectionGlassMatIdle = null;
    let sectionGlassMatHover = null;
    let sectionBorderMatIdle = null;
    let sectionBorderMatHover = null;
    let sectionBracketMatNormal = null;
    let sectionBracketMatHover = null;
    let sectionChevronMatNormal = null;
    let sectionChevronMatHover = null;
    let _sectionCurrentFrameDims = { width: 100, height: 100, handleOffsetY: 56 };
    let _sectionDragHudEl = null;

    function getActiveSectionUnit() {
      const raw = (typeof currentUnit !== 'undefined' && typeof currentUnit === 'string')
        ? currentUnit
        : ((typeof window !== 'undefined' && typeof window.currentUnit === 'string') ? window.currentUnit : 'mm');
      const norm = raw.trim().toLowerCase();
      return _SECTION_UNIT_FALLBACK[norm] ? norm : 'mm';
    }

    function getSectionUnitMeta(unit) {
      const u = unit || getActiveSectionUnit();
      if (typeof window !== 'undefined' && window.CadState && typeof window.CadState.getUnitMeta === 'function') {
        return window.CadState.getUnitMeta(u);
      }
      return _SECTION_UNIT_FALLBACK[u] || _SECTION_UNIT_FALLBACK.mm;
    }

    function getOrthogonalSecondaryAxis(primaryAxis, preferredAxis) {
      const valid = ['x', 'y', 'z'];
      const p = valid.includes(primaryAxis) ? primaryAxis : 'x';
      if (preferredAxis && valid.includes(preferredAxis) && preferredAxis !== p) {
        return preferredAxis;
      }
      if (p === 'x') return 'y';
      if (p === 'y') return 'z';
      return 'x';
    }

    function getTiltTangentAxis(axis) {
      if (axis === 'x') return new THREE.Vector3(0, 0, 1);
      if (axis === 'y') return new THREE.Vector3(1, 0, 0);
      return new THREE.Vector3(0, 1, 0);
    }

    // Pure Rodrigues vector rotation (compatible with both full Three.js and minimal test Vector3 stubs)
    function rotateVectorAroundAxis(vec, axisUnit, angleRad) {
      if (!angleRad || Math.abs(angleRad) < 1e-9) {
        return vec.clone();
      }
      const c = Math.cos(angleRad);
      const s = Math.sin(angleRad);
      const kx = axisUnit.x, ky = axisUnit.y, kz = axisUnit.z;
      const vx = vec.x, vy = vec.y, vz = vec.z;
      const dot = kx * vx + ky * vy + kz * vz;
      const cx = ky * vz - kz * vy;
      const cy = kz * vx - kx * vz;
      const cz = kx * vy - ky * vx;
      const oneMinusC = 1 - c;
      const rx = vx * c + cx * s + kx * dot * oneMinusC;
      const ry = vy * c + cy * s + ky * dot * oneMinusC;
      const rz = vz * c + cz * s + kz * dot * oneMinusC;
      const res = new THREE.Vector3(rx, ry, rz);
      res.normalize();
      return res;
    }

    function clampSectionTilt(degrees) {
      const n = Number(degrees);
      if (!isFinite(n)) return 0;
      return Math.max(-45, Math.min(45, n));
    }

    function snapSectionTilt(degrees, step = 15) {
      const clamped = clampSectionTilt(degrees);
      const s = (typeof step === 'number' && step > 0) ? step : 15;
      return clampSectionTilt(Math.round(clamped / s) * s);
    }

    function getSectionTilt() {
      return sectionTiltDeg;
    }

    function getActiveSectionPlanes() {
      if (!isSectionActive || !sectionPlane) return [];
      if (isDualSectionActive && secondarySectionPlane) {
        return [sectionPlane, secondarySectionPlane];
      }
      return [sectionPlane];
    }

    function applySectionClippingPlanes() {
      const activePlanes = getActiveSectionPlanes();

      if (typeof renderer !== 'undefined' && renderer) {
        renderer.clippingPlanes = activePlanes.slice();
      }

      if (modelGroup && typeof modelGroup.traverse === 'function') {
        modelGroup.traverse((child) => {
          if (!isSectionActive && child.isMesh && !child.userData?.isGhosted) {
            child.renderOrder = 0;
          }
          if (!isSectionActive && child.name === 'solidworks_edges') {
            child.renderOrder = 1;
          }
          if (child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach(m => {
              if (!m) return;
              m.clippingPlanes = activePlanes.slice();
              m.needsUpdate = true;
            });
          }
        });
      }
    }

    function updateSecondarySectionPlane() {
      if (!secondarySectionPlane || !sectionBox || sectionBox.isEmpty()) return;
      secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);

      const min = sectionBox.min;
      const max = sectionBox.max;
      const clamped = isFinite(secondarySectionRatio) ? Math.max(0, Math.min(1, secondarySectionRatio)) : 0.5;
      const range = max[secondarySectionAxis] - min[secondarySectionAxis];
      const pos = min[secondarySectionAxis] + range * clamped;
      const normal = new THREE.Vector3();

      if (secondarySectionAxis === 'x') {
        normal.set(secondarySectionFlipped ? 1 : -1, 0, 0);
      } else if (secondarySectionAxis === 'y') {
        normal.set(0, secondarySectionFlipped ? 1 : -1, 0);
      } else {
        normal.set(0, 0, secondarySectionFlipped ? 1 : -1);
      }
      secondarySectionPlane.normal.copy(normal);
      secondarySectionPlane.constant = secondarySectionFlipped ? -pos : pos;
    }

    function syncCapCrossClipUniforms() {
      if (sectionCapMesh && sectionCapMesh.material && sectionCapMesh.material.uniforms && sectionCapMesh.material.uniforms.uUseOtherClip) {
        if (isDualSectionActive && secondarySectionPlane) {
          sectionCapMesh.material.uniforms.uUseOtherClip.value = 1.0;
          sectionCapMesh.material.uniforms.uOtherClipPlane.value.set(
            secondarySectionPlane.normal.x,
            secondarySectionPlane.normal.y,
            secondarySectionPlane.normal.z,
            secondarySectionPlane.constant
          );
        } else {
          sectionCapMesh.material.uniforms.uUseOtherClip.value = 0.0;
        }
      }

      if (secondarySectionCapMesh && secondarySectionCapMesh.material && secondarySectionCapMesh.material.uniforms && secondarySectionCapMesh.material.uniforms.uUseOtherClip) {
        if (isDualSectionActive && sectionPlane) {
          secondarySectionCapMesh.material.uniforms.uUseOtherClip.value = 1.0;
          secondarySectionCapMesh.material.uniforms.uOtherClipPlane.value.set(
            sectionPlane.normal.x,
            sectionPlane.normal.y,
            sectionPlane.normal.z,
            sectionPlane.constant
          );
        } else {
          secondarySectionCapMesh.material.uniforms.uUseOtherClip.value = 0.0;
        }
      }

      if (sectionStencilGroup && Array.isArray(sectionStencilGroup.children)) {
        for (let i = 0; i < sectionStencilGroup.children.length; i++) {
          const c = sectionStencilGroup.children[i];
          if (c && c.userData && c.userData.stencilPlaneIndex !== undefined && c.material && c.material.uniforms && c.material.uniforms.uClipPlane) {
            const p = c.userData.stencilPlaneIndex === 1 ? secondarySectionPlane : sectionPlane;
            if (p) {
              c.material.uniforms.uClipPlane.value.set(p.normal.x, p.normal.y, p.normal.z, p.constant);
            }
          }
        }
      }
    }

    function computeFrameDimensions(boxSize, axis) {
      let w = 100, h = 100;
      if (axis === 'x') {
        w = Math.max(boxSize.z * 1.28, 24);
        h = Math.max(boxSize.y * 1.28, 24);
      } else if (axis === 'y') {
        w = Math.max(boxSize.x * 1.28, 24);
        h = Math.max(boxSize.z * 1.28, 24);
      } else {
        w = Math.max(boxSize.x * 1.28, 24);
        h = Math.max(boxSize.y * 1.28, 24);
      }
      return { width: w, height: h };
    }

    function createUnclippedSolidMaterial(colorHex, opacity = 1.0, transparent = false) {
      if (typeof THREE !== 'undefined' && typeof THREE.ShaderMaterial === 'function') {
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: new THREE.Color(colorHex) },
            uOpacity: { value: opacity }
          },
          vertexShader: [
            'varying vec3 vNormalView;',
            'void main() {',
            '  vNormalView = normalize(normalMatrix * normal);',
            '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform vec3 uColor;',
            'uniform float uOpacity;',
            'varying vec3 vNormalView;',
            'void main() {',
            '  float ndl = abs(dot(normalize(vNormalView), normalize(vec3(0.35, 0.75, 0.55))));',
            '  vec3 lit = uColor * (0.72 + 0.36 * ndl);',
            '  gl_FragColor = vec4(lit, uOpacity);',
            '}'
          ].join('\n'),
          transparent: transparent,
          side: THREE.DoubleSide,
          depthTest: false,
          depthWrite: false,
          clipping: false
        });
        mat.color = new THREE.Color(colorHex);
        mat.opacity = opacity;
        // Keep isShaderMaterial false on helper/gizmo materials so stencil cap queries target the hatch ShaderMaterial cleanly
        mat.isShaderMaterial = false;
        mat.isUnclippedManipulatorMaterial = true;
        return mat;
      }
      return new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.25,
        metalness: 0.75,
        transparent: transparent,
        opacity: opacity,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false
      });
    }

    function createUnclippedGlassMaterial(colorHex, opacity) {
      if (typeof THREE !== 'undefined' && typeof THREE.ShaderMaterial === 'function') {
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: new THREE.Color(colorHex) },
            uOpacity: { value: opacity }
          },
          vertexShader: [
            'void main() {',
            '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform vec3 uColor;',
            'uniform float uOpacity;',
            'void main() {',
            '  gl_FragColor = vec4(uColor, uOpacity);',
            '}'
          ].join('\n'),
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
          clipping: false
        });
        mat.color = new THREE.Color(colorHex);
        mat.opacity = opacity;
        mat.isShaderMaterial = false;
        mat.isSectionGlassMaterial = true;
        return mat;
      }
      return new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: opacity,
        side: THREE.DoubleSide,
        depthWrite: false
      });
    }

    function getOrCreateSectionDragHudPill() {
      if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
        return null;
      }
      if (_sectionDragHudEl && document.getElementById('sec-drag-hud-pill') === _sectionDragHudEl) {
        return _sectionDragHudEl;
      }
      let existing = typeof document.getElementById === 'function' ? document.getElementById('sec-drag-hud-pill') : null;
      if (existing) {
        _sectionDragHudEl = existing;
        return _sectionDragHudEl;
      }
      const el = document.createElement('div');
      el.id = 'sec-drag-hud-pill';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      if (el.style) {
        el.style.position = 'fixed';
        el.style.zIndex = '1200';
        el.style.pointerEvents = 'none';
        el.style.display = 'none';
        el.style.padding = '4px 10px';
        el.style.borderRadius = '6px';
        el.style.background = 'rgba(17, 19, 23, 0.92)';
        el.style.border = '1px solid #F97316';
        el.style.color = '#F8FAFC';
        el.style.fontFamily = "'JetBrains Mono', 'Cascadia Mono', monospace";
        el.style.fontSize = '11px';
        el.style.fontWeight = '600';
        el.style.fontVariantNumeric = 'tabular-nums';
        el.style.letterSpacing = '0.02em';
        el.style.boxShadow = '0 4px 14px rgba(0, 0, 0, 0.45)';
        el.style.whiteSpace = 'nowrap';
        el.style.transform = 'translate(12px, -50%)';
      }
      if (typeof document.body.appendChild === 'function') {
        document.body.appendChild(el);
      }
      _sectionDragHudEl = el;
      return _sectionDragHudEl;
    }

    function hideSectionDragHudPill() {
      if (_sectionDragHudEl && _sectionDragHudEl.style) {
        _sectionDragHudEl.style.display = 'none';
      }
    }

    function removeSectionDragHudPill() {
      if (_sectionDragHudEl) {
        if (_sectionDragHudEl.parentNode && typeof _sectionDragHudEl.parentNode.removeChild === 'function') {
          _sectionDragHudEl.parentNode.removeChild(_sectionDragHudEl);
        } else if (typeof _sectionDragHudEl.remove === 'function') {
          _sectionDragHudEl.remove();
        }
        _sectionDragHudEl = null;
      }
    }

    function updateSectionDragHudPill(textLabel) {
      if (!isDraggingSectionGizmo || !isSectionActive) {
        hideSectionDragHudPill();
        return;
      }
      const el = getOrCreateSectionDragHudPill();
      if (!el) return;

      const labelText = textLabel || (typeof document !== 'undefined' && document.getElementById('sec-offset-val')
        ? document.getElementById('sec-offset-val').innerText
        : '');
      el.textContent = labelText;

      let screenX = 120;
      let screenY = 120;
      if (sectionGizmoMesh && typeof camera !== 'undefined' && camera && typeof THREE !== 'undefined') {
        const handleLocal = new THREE.Vector3(0, _sectionCurrentFrameDims.handleOffsetY || 56, 0);
        let worldPt = sectionGizmoMesh.position.clone();
        if (typeof sectionGizmoMesh.localToWorld === 'function') {
          if (typeof sectionGizmoMesh.updateMatrixWorld === 'function') {
            sectionGizmoMesh.updateMatrixWorld(true);
          }
          worldPt = sectionGizmoMesh.localToWorld(handleLocal.clone());
        } else {
          worldPt.add(handleLocal);
        }

        if (typeof worldPt.project === 'function') {
          const projected = worldPt.clone().project(camera);
          const containerEl = (typeof renderer !== 'undefined' && renderer && renderer.domElement)
            || (typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById('canvas-container') : null);
          const rect = (containerEl && typeof containerEl.getBoundingClientRect === 'function')
            ? containerEl.getBoundingClientRect()
            : { left: 0, top: 0, width: (typeof window !== 'undefined' && window.innerWidth) || 1280, height: (typeof window !== 'undefined' && window.innerHeight) || 800 };
          screenX = rect.left + (projected.x * 0.5 + 0.5) * (rect.width || 1280);
          screenY = rect.top + (-projected.y * 0.5 + 0.5) * (rect.height || 800);
          screenX = Math.max(12, Math.min((rect.left + (rect.width || 1280)) - 140, screenX));
          screenY = Math.max(24, Math.min((rect.top + (rect.height || 800)) - 24, screenY));
        }
      }

      if (el.style) {
        el.style.left = `${Math.round(screenX)}px`;
        el.style.top = `${Math.round(screenY)}px`;
        el.style.display = 'block';
      }
    }

    function updateSectionPlane(options) {
      if (sectionBox.isEmpty()) return;
      const opts = (options && typeof options === 'object') ? options : {};
      const min = sectionBox.min;
      const max = sectionBox.max;
      const center = sectionBox.getCenter(new THREE.Vector3());
      const slider = document.getElementById('sec-slider');
      const val = slider ? (parseFloat(slider.value) / 100) : 0.5;
      const clampedVal = isFinite(val) ? Math.max(0, Math.min(1, val)) : 0.5;

      const baseNormal = new THREE.Vector3();
      const pivotPoint = center.clone();
      let pos = 0;
      let centerCoord = 0;
      let rangeCoord = 0;

      if (sectionAxis === 'x') {
        rangeCoord = max.x - min.x;
        pos = min.x + rangeCoord * clampedVal;
        centerCoord = center.x;
        pivotPoint.x = pos;
        baseNormal.set(sectionFlipped ? 1 : -1, 0, 0);
      } else if (sectionAxis === 'y') {
        rangeCoord = max.y - min.y;
        pos = min.y + rangeCoord * clampedVal;
        centerCoord = center.y;
        pivotPoint.y = pos;
        baseNormal.set(0, sectionFlipped ? 1 : -1, 0);
      } else {
        rangeCoord = max.z - min.z;
        pos = min.z + rangeCoord * clampedVal;
        centerCoord = center.z;
        pivotPoint.z = pos;
        baseNormal.set(0, 0, sectionFlipped ? 1 : -1);
      }

      const tiltRad = (sectionTiltDeg * Math.PI) / 180;
      const tiltAxis = getTiltTangentAxis(sectionAxis);
      const finalNormal = rotateVectorAroundAxis(baseNormal, tiltAxis, tiltRad);

      sectionPlane.normal.copy(finalNormal);
      if (Math.abs(sectionTiltDeg) < 1e-6) {
        sectionPlane.constant = sectionFlipped ? -pos : pos;
      } else {
        sectionPlane.constant = -finalNormal.dot(pivotPoint);
      }

      if (isDualSectionActive) {
        updateSecondarySectionPlane();
      }

      // Live Physical Offset Badge & Numeric Offset Input Sync (relative to model center)
      const offsetMm = pos - centerCoord;
      const unit = getActiveSectionUnit();
      const meta = getSectionUnitMeta(unit);
      const decimals = meta.decimals;
      const offsetUnit = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.convertFromMm === 'function')
        ? window.CadState.convertFromMm(offsetMm, unit)
        : (offsetMm * meta.factor);
      const halfRangeUnit = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.convertFromMm === 'function')
        ? window.CadState.convertFromMm(rangeCoord / 2, unit)
        : ((rangeCoord / 2) * meta.factor);

      const sign = offsetMm > 0.005 ? '+' : '';
      const formatted = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.formatLength === 'function')
        ? window.CadState.formatLength(offsetMm, unit)
        : ((typeof formatDim === 'function') ? formatDim(offsetMm) : `${offsetUnit.toFixed(decimals)} ${meta.label}`);
      const tiltSuffix = Math.abs(sectionTiltDeg) >= 0.05 ? ` ∠${sectionTiltDeg > 0 ? '+' : ''}${sectionTiltDeg.toFixed(0)}°` : '';
      const badgeLabel = `${sectionAxis.toUpperCase()}: ${sign}${formatted}${tiltSuffix}`;

      const badge = document.getElementById('sec-offset-val');
      if (badge) {
        badge.innerText = badgeLabel;
      }

      const unitEl = document.getElementById('sec-offset-unit');
      if (unitEl) {
        unitEl.innerText = meta.label;
      }

      const offsetInput = document.getElementById('sec-offset-input');
      if (offsetInput) {
        offsetInput.min = (-halfRangeUnit).toFixed(decimals);
        offsetInput.max = halfRangeUnit.toFixed(decimals);
        offsetInput.step = meta.step || '0.5';
        if (!opts.fromOffsetInput) {
          offsetInput.value = offsetUnit.toFixed(decimals);
        }
      }

      const tiltValEl = document.getElementById('sec-tilt-val');
      if (tiltValEl) {
        tiltValEl.innerText = `${sectionTiltDeg > 0 ? '+' : ''}${sectionTiltDeg.toFixed(0)}°`;
      }

      syncCapCrossClipUniforms();

      // Fast update of cap and helper transforms (60 FPS hardware accelerated)
      updateSectionGizmos();
      if (isDraggingSectionGizmo) {
        updateSectionDragHudPill(badgeLabel);
      }
      if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
        window.requestRender();
      }
    }

    function applySectionOffsetInput(rawVal, commit) {
      if (sectionBox.isEmpty()) return false;
      const offsetInput = document.getElementById('sec-offset-input');
      const valueStr = (rawVal !== undefined) ? rawVal : (offsetInput ? offsetInput.value : '');
      const parsed = parseFloat(valueStr);
      if (isNaN(parsed) || !isFinite(parsed)) return false;

      const unit = getActiveSectionUnit();
      const meta = getSectionUnitMeta(unit);
      const offsetMm = (typeof window !== 'undefined' && window.CadState && typeof window.CadState.convertToMm === 'function')
        ? window.CadState.convertToMm(parsed, unit)
        : (parsed / meta.factor);
      const min = sectionBox.min;
      const max = sectionBox.max;
      const center = sectionBox.getCenter(new THREE.Vector3());

      const minCoord = min[sectionAxis];
      const maxCoord = max[sectionAxis];
      const centerCoord = center[sectionAxis];
      const range = maxCoord - minCoord;
      if (range <= 1e-6) return false;

      const norm = Math.max(0, Math.min(1, (centerCoord + offsetMm - minCoord) / range));
      const slider = document.getElementById('sec-slider');
      if (slider) {
        slider.value = (norm * 100).toFixed(2);
      }
      updateSectionPlane({ fromOffsetInput: !commit });
      return true;
    }

    function setSectionTilt(degrees, options) {
      const snap = options === true || Boolean(options && options.snap);
      const step = (options && typeof options.step === 'number' && options.step > 0) ? options.step : 15;
      sectionTiltDeg = snap ? snapSectionTilt(degrees, step) : clampSectionTilt(degrees);

      const tiltSlider = document.getElementById('sec-tilt-slider');
      if (tiltSlider) {
        tiltSlider.value = String(sectionTiltDeg);
      }
      const tiltValEl = document.getElementById('sec-tilt-val');
      if (tiltValEl) {
        tiltValEl.innerText = `${sectionTiltDeg > 0 ? '+' : ''}${sectionTiltDeg.toFixed(0)}°`;
      }

      if (sectionBox && !sectionBox.isEmpty()) {
        updateSectionPlane();
      }
      if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.emit === 'function') {
        window.CadStore.emit('sectionChanged', {
          tiltDeg: sectionTiltDeg,
          dual: isDualSectionActive,
          axis: sectionAxis
        });
      }
      return sectionTiltDeg;
    }

    function setSecondarySectionOffset(ratio) {
      const n = Number(ratio);
      if (!isFinite(n)) return secondarySectionRatio;
      secondarySectionRatio = Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
      if (isDualSectionActive) {
        updateSecondarySectionPlane();
        syncCapCrossClipUniforms();
        updateSectionGizmos();
        if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
          renderer.shadowMap.needsUpdate = true;
        }
        if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
          window.requestRender();
        }
      }
      return secondarySectionRatio;
    }

    function toggleDualSectionPlane(enable, secondaryAxis) {
      const nextState = (typeof enable === 'boolean') ? enable : !isDualSectionActive;
      isDualSectionActive = nextState;

      if (secondaryAxis && ['x', 'y', 'z'].includes(String(secondaryAxis).toLowerCase())) {
        secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, String(secondaryAxis).toLowerCase());
      } else {
        secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
      }

      if (isDualSectionActive && !isSectionActive) {
        toggleSectionView(true);
        return { active: isDualSectionActive, primaryAxis: sectionAxis, secondaryAxis: secondarySectionAxis };
      }

      const btnDual = document.getElementById('btn-sec-dual');
      if (btnDual) {
        btnDual.classList.toggle('active', isDualSectionActive);
      }

      if (isSectionActive) {
        updateSectionPlane();
        rebuildSectionStencilMeshes();
        applySectionClippingPlanes();
      } else {
        applySectionClippingPlanes();
      }

      if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.emit === 'function') {
        window.CadStore.emit('sectionChanged', {
          dual: isDualSectionActive,
          primaryAxis: sectionAxis,
          secondaryAxis: secondarySectionAxis,
          tiltDeg: sectionTiltDeg
        });
      }

      return {
        active: isDualSectionActive,
        primaryAxis: sectionAxis,
        secondaryAxis: secondarySectionAxis,
        planeCount: getActiveSectionPlanes().length
      };
    }

    function updateSectionGizmos() {
      if (!isSectionActive) return;
      const normal = sectionPlane.normal;
      const modelCenter = (sectionBox && !sectionBox.isEmpty()) ? sectionBox.getCenter(new THREE.Vector3()) : new THREE.Vector3(0, 0, 0);
      const dist = normal.dot(modelCenter) + sectionPlane.constant;
      const planePos = modelCenter.clone().sub(normal.clone().multiplyScalar(dist));

      if (sectionCapMesh) {
        sectionCapMesh.position.copy(planePos);
        sectionCapMesh.lookAt(planePos.clone().add(normal));
        sectionCapMesh.visible = isSectionCappingActive;
      }

      if (sectionPlaneHelperMesh) {
        sectionPlaneHelperMesh.position.copy(planePos);
        sectionPlaneHelperMesh.lookAt(planePos.clone().add(normal));
        sectionPlaneHelperMesh.visible = isSectionPlaneHelperActive;
      }

      if (sectionGizmoMesh) {
        sectionGizmoMesh.position.copy(planePos);
        sectionGizmoMesh.lookAt(planePos.clone().add(normal));
        sectionGizmoMesh.visible = isSectionPlaneHelperActive;
      }

      if (isDualSectionActive && secondarySectionPlane) {
        const sNormal = secondarySectionPlane.normal;
        const sDist = sNormal.dot(modelCenter) + secondarySectionPlane.constant;
        const sPos = modelCenter.clone().sub(sNormal.clone().multiplyScalar(sDist));

        if (secondarySectionCapMesh) {
          secondarySectionCapMesh.position.copy(sPos);
          secondarySectionCapMesh.lookAt(sPos.clone().add(sNormal));
          secondarySectionCapMesh.visible = isSectionCappingActive;
        }
        if (secondarySectionPlaneHelperMesh) {
          secondarySectionPlaneHelperMesh.position.copy(sPos);
          secondarySectionPlaneHelperMesh.lookAt(sPos.clone().add(sNormal));
          secondarySectionPlaneHelperMesh.visible = isSectionPlaneHelperActive;
        }
      }
    }

    /**
     * Precision Section Frame Manipulator (v3.1):
     * - 4 Engineering Orange (#F97316) L-shaped corner brackets
     * - Top-center edge-mounted machined graphite CNC slider pill with dual minimal chevrons
     * - Generous invisible hit proxy along top edge & handle (zero center-stabbing shafts/torus)
     */
    function createSectionGizmoMesh(boxSize, frameDims) {
      const dims = frameDims || computeFrameDimensions(boxSize, sectionAxis);
      const w = dims.width;
      const h = dims.height;
      const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);

      const pillW = Math.max(w * 0.22, maxDim * 0.16, 12);
      const pillH = Math.max(maxDim * 0.042, 3.2);
      const pillD = Math.max(maxDim * 0.032, 2.4);
      const handleY = (h * 0.5) + (pillH * 0.65);

      _sectionCurrentFrameDims = { width: w, height: h, handleOffsetY: handleY };

      const gizmo = new THREE.Group();
      gizmo.name = 'sectionManipulatorGizmo';
      gizmo.userData = {
        manipulatorType: 'precision_edge_frame',
        handleOffsetY: handleY,
        frameWidth: w,
        frameHeight: h
      };

      sectionGizmoMatNormal = createUnclippedSolidMaterial(SECTION_COLOR_GRAPHITE, 0.96, true);
      sectionGizmoMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0, true);
      sectionBracketMatNormal = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE, 0.95, true);
      sectionBracketMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0, true);
      sectionChevronMatNormal = createUnclippedSolidMaterial(SECTION_COLOR_CHEVRON_IDLE, 0.96, true);
      sectionChevronMatHover = createUnclippedSolidMaterial(SECTION_COLOR_ORANGE_HOT, 1.0, true);

      // 1. Four bold Engineering Orange (#F97316) L-shaped Corner Brackets at the 4 frame corners
      const bracketLen = Math.max(Math.min(w, h) * 0.12, maxDim * 0.06, 4.0);
      const bracketThick = Math.max(maxDim * 0.014, 0.85);
      const bracketDepth = Math.max(bracketThick * 0.9, 0.7);
      const corners = [
        { sx: -1, sy: 1 },
        { sx: 1, sy: 1 },
        { sx: -1, sy: -1 },
        { sx: 1, sy: -1 }
      ];

      corners.forEach((c, idx) => {
        const cx = c.sx * (w * 0.5);
        const cy = c.sy * (h * 0.5);

        const hBarGeom = new THREE.BoxGeometry(bracketLen, bracketThick, bracketDepth);
        hBarGeom.translate(cx - c.sx * (bracketLen * 0.5), cy - c.sy * (bracketThick * 0.5), 0);
        const hBar = new THREE.Mesh(hBarGeom, sectionBracketMatNormal);
        hBar.name = `sectionCornerBracketH_${idx}`;
        hBar.userData = { role: 'corner_bracket', cornerIndex: idx };
        hBar.renderOrder = 10;
        gizmo.add(hBar);

        const vBarGeom = new THREE.BoxGeometry(bracketThick, bracketLen, bracketDepth);
        vBarGeom.translate(cx - c.sx * (bracketThick * 0.5), cy - c.sy * (bracketLen * 0.5), 0);
        const vBar = new THREE.Mesh(vBarGeom, sectionBracketMatNormal);
        vBar.name = `sectionCornerBracketV_${idx}`;
        vBar.userData = { role: 'corner_bracket', cornerIndex: idx };
        vBar.renderOrder = 10;
        gizmo.add(vBar);
      });

      // 2. Edge-Mounted CNC Slider Handle (Machined Graphite Pill Tab on top-center outer edge)
      const handleBodyGeom = new THREE.BoxGeometry(pillW, pillH, pillD);
      handleBodyGeom.translate(0, handleY, 0);
      const handleBodyMesh = new THREE.Mesh(handleBodyGeom, sectionGizmoMatNormal);
      handleBodyMesh.name = 'sectionEdgeSliderHandle';
      handleBodyMesh.userData = { role: 'handle_body', edgeMounted: true };
      handleBodyMesh.renderOrder = 11;
      gizmo.add(handleBodyMesh);

      // Precision orange chamfer/grip accent strip embedded on top of CNC slider pill
      const gripGeom = new THREE.BoxGeometry(pillW * 0.62, pillH * 0.24, pillD * 1.08);
      gripGeom.translate(0, handleY + pillH * 0.34, 0);
      const gripMesh = new THREE.Mesh(gripGeom, sectionBracketMatNormal);
      gripMesh.name = 'sectionEdgeSliderGrip';
      gripMesh.userData = { role: 'handle_accent', edgeMounted: true };
      gripMesh.renderOrder = 11;
      gizmo.add(gripMesh);

      // 3. Dual Minimal Chevron Arrowheads pointing along ±Z (normal) on top-edge handle faces
      const chevRadius = Math.max(pillH * 0.42, 1.4);
      const chevLen = Math.max(pillD * 0.95, 2.2);
      const chevOffsetZ = (pillD * 0.5) + (chevLen * 0.65);

      const fwdChevGeom = new THREE.ConeGeometry(chevRadius, chevLen, 4);
      fwdChevGeom.rotateX(Math.PI / 2);
      fwdChevGeom.translate(0, handleY, chevOffsetZ);
      const fwdChevMesh = new THREE.Mesh(fwdChevGeom, sectionChevronMatNormal);
      fwdChevMesh.name = 'sectionHandleChevronPos';
      fwdChevMesh.userData = { role: 'handle_chevron', direction: 1, edgeMounted: true };
      fwdChevMesh.renderOrder = 11;
      gizmo.add(fwdChevMesh);

      const backChevGeom = new THREE.ConeGeometry(chevRadius, chevLen, 4);
      backChevGeom.rotateX(-Math.PI / 2);
      backChevGeom.translate(0, handleY, -chevOffsetZ);
      const backChevMesh = new THREE.Mesh(backChevGeom, sectionChevronMatNormal);
      backChevMesh.name = 'sectionHandleChevronNeg';
      backChevMesh.userData = { role: 'handle_chevron', direction: -1, edgeMounted: true };
      backChevMesh.renderOrder = 11;
      gizmo.add(backChevMesh);

      // 4. Generous Invisible Hit-Proxy Box spanning top edge & CNC handle for effortless grabbing
      const proxyW = Math.max(w * 0.92, pillW * 2.4);
      const proxyH = Math.max(pillH * 3.4, maxDim * 0.14);
      const proxyD = Math.max((chevOffsetZ + chevLen) * 2.6, maxDim * 0.16);
      const proxyGeom = new THREE.BoxGeometry(proxyW, proxyH, proxyD);
      proxyGeom.translate(0, handleY, 0);
      const proxyMat = new THREE.MeshBasicMaterial({
        visible: false,
        depthTest: false,
        depthWrite: false
      });
      const proxyMesh = new THREE.Mesh(proxyGeom, proxyMat);
      proxyMesh.name = 'sectionEdgeHandleHitProxy';
      proxyMesh.userData = { role: 'hit_proxy', isHitProxy: true };
      proxyMesh.renderOrder = 12;
      gizmo.add(proxyMesh);

      gizmo.renderOrder = 10;
      return gizmo;
    }

    function highlightSectionGizmo(active) {
      isSectionGizmoHovered = Boolean(active);

      if (sectionGizmoMesh && Array.isArray(sectionGizmoMesh.children)) {
        sectionGizmoMesh.children.forEach(child => {
          if (!child || !child.material || child.material.visible === false) return;
          const role = child.userData ? child.userData.role : '';
          if (role === 'corner_bracket' || role === 'handle_accent') {
            child.material = active ? (sectionBracketMatHover || sectionGizmoMatHover) : (sectionBracketMatNormal || sectionGizmoMatNormal);
          } else if (role === 'handle_chevron') {
            child.material = active ? (sectionChevronMatHover || sectionGizmoMatHover) : (sectionChevronMatNormal || sectionGizmoMatNormal);
          } else if (role === 'handle_body') {
            child.material = active ? sectionGizmoMatHover : sectionGizmoMatNormal;
          }
        });
      }

      if (sectionPlaneHelperMesh) {
        if (sectionGlassMatIdle && sectionGlassMatHover) {
          sectionPlaneHelperMesh.material = active ? sectionGlassMatHover : sectionGlassMatIdle;
        }
        if (Array.isArray(sectionPlaneHelperMesh.children)) {
          sectionPlaneHelperMesh.children.forEach(c => {
            if (c && c.userData && c.userData.role === 'frame_border' && sectionBorderMatIdle && sectionBorderMatHover) {
              c.material = active ? sectionBorderMatHover : sectionBorderMatIdle;
            }
          });
        }
      }

      if (!active && !isDraggingSectionGizmo) {
        hideSectionDragHudPill();
      }
    }

    function dragSectionGizmoWithRay(raycaster) {
      if (!isSectionActive || sectionBox.isEmpty()) return;

      const min = sectionBox.min;
      const max = sectionBox.max;
      const center = sectionBox.getCenter(new THREE.Vector3());

      // Slide along the active section plane normal (respecting tilt angle if rotated)
      const slideDir = (sectionPlane && sectionPlane.normal)
        ? sectionPlane.normal.clone().normalize()
        : new THREE.Vector3(sectionAxis === 'x' ? 1 : 0, sectionAxis === 'y' ? 1 : 0, sectionAxis === 'z' ? 1 : 0);

      const camDir = camera.getWorldDirection(new THREE.Vector3());
      let planeNormal = new THREE.Vector3().crossVectors(slideDir, camDir).cross(slideDir).normalize();
      if (planeNormal.lengthSq() < 0.01) {
        planeNormal.copy(camDir).negate();
      }

      const planePos = sectionGizmoMesh ? sectionGizmoMesh.position : center;
      const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, planePos);
      const hitPoint = new THREE.Vector3();

      if (raycaster.ray.intersectPlane(dragPlane, hitPoint)) {
        const minVal = min[sectionAxis];
        const maxVal = max[sectionAxis];
        const range = maxVal - minVal;

        if (range > 1e-4) {
          let norm = (hitPoint[sectionAxis] - minVal) / range;
          norm = Math.max(0, Math.min(1, norm));
          const slider = document.getElementById('sec-slider');
          if (slider) {
            slider.value = (norm * 100).toFixed(1);
          }
          updateSectionPlane();
        }
      }
    }

    function disposeSectionGroup() {
      const disposedMats = new Set();
      const safeDisposeMat = (m) => {
        if (!m || disposedMats.has(m)) return;
        disposedMats.add(m);
        if (typeof m.dispose === 'function') m.dispose();
      };

      if (sectionStencilGroup && typeof sectionStencilGroup.traverse === 'function') {
        sectionStencilGroup.traverse((child) => {
          if (child.geometry && !child.userData?.sharedBodyGeometry) {
            const isShared = Array.isArray(modelBodies) && modelBodies.some(b => b.mesh && b.mesh.geometry === child.geometry);
            if (!isShared && typeof child.geometry.dispose === 'function') child.geometry.dispose();
          }
          if (child.material) {
            if (Array.isArray(child.material)) {
              child.material.forEach(safeDisposeMat);
            } else {
              safeDisposeMat(child.material);
            }
          }
        });
        sectionStencilGroup.clear();
      }

      if (typeof sectionGizmoMatNormal !== 'undefined' && sectionGizmoMatNormal) {
        if (!disposedMats.has(sectionGizmoMatNormal) && typeof sectionGizmoMatNormal.dispose === 'function') sectionGizmoMatNormal.dispose();
        disposedMats.add(sectionGizmoMatNormal);
        sectionGizmoMatNormal = null;
      }
      if (typeof sectionGizmoMatHover !== 'undefined' && sectionGizmoMatHover) {
        if (!disposedMats.has(sectionGizmoMatHover) && typeof sectionGizmoMatHover.dispose === 'function') sectionGizmoMatHover.dispose();
        disposedMats.add(sectionGizmoMatHover);
        sectionGizmoMatHover = null;
      }

      safeDisposeMat(sectionGlassMatIdle); sectionGlassMatIdle = null;
      safeDisposeMat(sectionGlassMatHover); sectionGlassMatHover = null;
      safeDisposeMat(sectionBorderMatIdle); sectionBorderMatIdle = null;
      safeDisposeMat(sectionBorderMatHover); sectionBorderMatHover = null;
      safeDisposeMat(sectionBracketMatNormal); sectionBracketMatNormal = null;
      safeDisposeMat(sectionBracketMatHover); sectionBracketMatHover = null;
      safeDisposeMat(sectionChevronMatNormal); sectionChevronMatNormal = null;
      safeDisposeMat(sectionChevronMatHover); sectionChevronMatHover = null;

      secondarySectionCapMesh = null;
      secondarySectionPlaneHelperMesh = null;
      removeSectionDragHudPill();
    }

    function isBodyGhostedOrTransparent(b) {
      if (!b || !b.mesh) return false;
      if (b.isGhosted || (b.mesh.userData && b.mesh.userData.isGhosted)) return true;
      const mat = b.mesh.material;
      if (!mat) return false;
      if (Array.isArray(mat)) {
        return mat.some(m => m && (m.transparent === true || (typeof m.opacity === 'number' && m.opacity < 0.999)));
      }
      return mat.transparent === true || (typeof mat.opacity === 'number' && mat.opacity < 0.999);
    }

    function createSectionStencilPassMaterial(plane, side, stencilOp) {
      const stencilOpts = {
        side: side,
        depthWrite: false,
        depthTest: false,
        colorWrite: false,
        stencilWrite: true,
        stencilFunc: THREE.AlwaysStencilFunc,
        stencilFail: stencilOp,
        stencilZFail: stencilOp,
        stencilZPass: stencilOp
      };

      if (isDualSectionActive && typeof THREE !== 'undefined' && typeof THREE.ShaderMaterial === 'function') {
        // Explicit single-plane clip ShaderMaterial prevents global dual clipping planes from causing parity holes
        const mat = new THREE.ShaderMaterial(Object.assign({
          uniforms: {
            uClipPlane: { value: new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant) }
          },
          vertexShader: [
            'varying vec3 vWorldPos;',
            'void main() {',
            '  vec4 wp = modelMatrix * vec4(position, 1.0);',
            '  vWorldPos = wp.xyz;',
            '  gl_Position = projectionMatrix * viewMatrix * wp;',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform vec4 uClipPlane;',
            'varying vec3 vWorldPos;',
            'void main() {',
            '  if (dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) discard;',
            '  gl_FragColor = vec4(0.0);',
            '}'
          ].join('\n'),
          clipping: false
        }, stencilOpts));
        mat.isShaderMaterial = false;
        mat.isSectionStencilPass = true;
        return mat;
      }

      const mat = new THREE.MeshBasicMaterial(stencilOpts);
      mat.clippingPlanes = [plane];
      return mat;
    }

    function createSectionHatchCapMaterial(maxDim, otherPlane) {
      const stencilOpts = {
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
        side: THREE.DoubleSide
      };

      const spacing = Math.max((maxDim || 100) * 0.025, 1.5);
      const useOther = Boolean(otherPlane);
      const otherVec4 = (typeof THREE !== 'undefined' && typeof THREE.Vector4 === 'function')
        ? new THREE.Vector4(
            otherPlane ? otherPlane.normal.x : 0,
            otherPlane ? otherPlane.normal.y : 0,
            otherPlane ? otherPlane.normal.z : 0,
            otherPlane ? otherPlane.constant : 0
          )
        : { x: 0, y: 0, z: 0, w: 0, set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } };

      if (typeof THREE !== 'undefined' && typeof THREE.ShaderMaterial === 'function') {
        const shaderMat = new THREE.ShaderMaterial(Object.assign({
          uniforms: {
            uBaseColor: { value: new THREE.Color(0x1e293b) },
            uHatchColor: { value: new THREE.Color(0xea580c) },
            uAccentColor: { value: new THREE.Color(SECTION_COLOR_ORANGE) },
            uRimColor: { value: new THREE.Color(SECTION_COLOR_ORANGE) },
            uHatchSpacing: { value: spacing },
            uHatchWidth: { value: 0.24 },
            uUseOtherClip: { value: useOther ? 1.0 : 0.0 },
            uOtherClipPlane: { value: otherVec4 }
          },
          vertexShader: [
            'varying vec3 vWorldPos;',
            'varying vec2 vUv;',
            'varying vec3 vViewNormal;',
            'varying vec3 vViewPos;',
            'void main() {',
            '  vUv = uv;',
            '  vec4 worldPosition = modelMatrix * vec4(position, 1.0);',
            '  vWorldPos = worldPosition.xyz;',
            '  vec4 mvPos = viewMatrix * worldPosition;',
            '  vViewPos = -mvPos.xyz;',
            '  vViewNormal = normalize(normalMatrix * normal);',
            '  gl_Position = projectionMatrix * mvPos;',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform vec3 uBaseColor;',
            'uniform vec3 uHatchColor;',
            'uniform vec3 uAccentColor;',
            'uniform vec3 uRimColor;',
            'uniform float uHatchSpacing;',
            'uniform float uHatchWidth;',
            'uniform float uUseOtherClip;',
            'uniform vec4 uOtherClipPlane;',
            'varying vec3 vWorldPos;',
            'varying vec2 vUv;',
            'varying vec3 vViewNormal;',
            'varying vec3 vViewPos;',
            'void main() {',
            '  if (uUseOtherClip > 0.5) {',
            '    float dOther = dot(vWorldPos, uOtherClipPlane.xyz) + uOtherClipPlane.w;',
            '    if (dOther < 0.0) discard;',
            '  }',
            '  float pitch = max(uHatchSpacing, 0.001);',
            '  float diagPrimary = (vWorldPos.x + vWorldPos.y + vWorldPos.z) * 0.70710678 / pitch;',
            '  float fracPrimary = fract(diagPrimary);',
            '  float edgeSmooth = 0.04;',
            '  float line1 = smoothstep(0.0, edgeSmooth, fracPrimary) * (1.0 - smoothstep(uHatchWidth, uHatchWidth + edgeSmooth, fracPrimary));',
            '  float fracSecondary = fract(diagPrimary + 0.5);',
            '  float line2 = smoothstep(0.0, edgeSmooth, fracSecondary) * (1.0 - smoothstep(uHatchWidth * 0.45, uHatchWidth * 0.45 + edgeSmooth, fracSecondary)) * 0.45;',
            '  vec3 col = mix(uBaseColor, uHatchColor, line1);',
            '  col = mix(col, uAccentColor, line2);',
            '  // Crisp #F97316 cut contour rim accent at dual-plane intersection seam & grazing boundary',
            '  float rimHighlight = 0.0;',
            '  if (uUseOtherClip > 0.5) {',
            '    float seamDist = abs(dot(vWorldPos, uOtherClipPlane.xyz) + uOtherClipPlane.w);',
            '    rimHighlight = max(rimHighlight, 1.0 - smoothstep(0.0, pitch * 0.35, seamDist));',
            '  }',
            '  float fresnel = pow(1.0 - abs(dot(normalize(vViewNormal), normalize(vViewPos))), 3.0) * 0.35;',
            '  col = mix(col, uRimColor, clamp(rimHighlight * 0.85 + fresnel, 0.0, 1.0));',
            '  gl_FragColor = vec4(col, 1.0);',
            '}'
          ].join('\n'),
          clipping: false
        }, stencilOpts));
        shaderMat.color = new THREE.Color(0xea580c);
        shaderMat.isSectionHatchShader = true;
        return shaderMat;
      }

      return new THREE.MeshStandardMaterial(Object.assign({
        color: 0xea580c,
        roughness: 0.35,
        metalness: 0.1
      }, stencilOpts));
    }

    function syncSectionStencilTransforms() {
      if (!isSectionActive || !sectionStencilGroup || !Array.isArray(sectionStencilGroup.children)) return;
      for (let i = 0; i < sectionStencilGroup.children.length; i++) {
        const child = sectionStencilGroup.children[i];
        const srcMesh = child && child.userData ? child.userData.sourceMesh : null;
        if (srcMesh) {
          child.position.copy(srcMesh.position);
          child.rotation.copy(srcMesh.rotation);
          child.scale.copy(srcMesh.scale);
          if (typeof child.updateMatrixWorld === 'function') {
            child.updateMatrixWorld(true);
          }
        }
      }
      if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
        window.requestRender();
      }
    }

    function addStencilPassForPlane(plane, planeIndex, baseOrder) {
      modelBodies.forEach(b => {
        if (!b.mesh || !b.mesh.geometry || !b.mesh.visible) return;
        const edgeLines = b.edgeLines || b.edgeMesh || (b.mesh.userData && b.mesh.userData.edgeLines) || null;

        if (isBodyGhostedOrTransparent(b)) {
          b.mesh.renderOrder = b.isGhosted ? 10 : 2;
          if (edgeLines) edgeLines.renderOrder = 3;
          return;
        }

        const matBack = createSectionStencilPassMaterial(plane, THREE.BackSide, THREE.IncrementWrapStencilOp);
        const meshBack = new THREE.Mesh(b.mesh.geometry, matBack);
        meshBack.userData.sharedBodyGeometry = true;
        meshBack.userData.sourceMesh = b.mesh;
        meshBack.userData.sourceBodyId = b.id;
        meshBack.userData.stencilPlaneIndex = planeIndex;
        meshBack.position.copy(b.mesh.position);
        meshBack.rotation.copy(b.mesh.rotation);
        meshBack.scale.copy(b.mesh.scale);
        meshBack.renderOrder = baseOrder;
        sectionStencilGroup.add(meshBack);

        const matFront = createSectionStencilPassMaterial(plane, THREE.FrontSide, THREE.DecrementWrapStencilOp);
        const meshFront = new THREE.Mesh(b.mesh.geometry, matFront);
        meshFront.userData.sharedBodyGeometry = true;
        meshFront.userData.sourceMesh = b.mesh;
        meshFront.userData.sourceBodyId = b.id;
        meshFront.userData.stencilPlaneIndex = planeIndex;
        meshFront.position.copy(b.mesh.position);
        meshFront.rotation.copy(b.mesh.rotation);
        meshFront.scale.copy(b.mesh.scale);
        meshFront.renderOrder = baseOrder;
        sectionStencilGroup.add(meshFront);

        b.mesh.renderOrder = 2;
        if (edgeLines) {
          edgeLines.renderOrder = 3;
        }
      });
    }

    function rebuildSectionStencilMeshes() {
      disposeSectionGroup();
      sectionCapMesh = null;
      sectionPlaneHelperMesh = null;
      sectionGizmoMesh = null;
      secondarySectionCapMesh = null;
      secondarySectionPlaneHelperMesh = null;
      isDraggingSectionGizmo = false;

      if (!isSectionActive) return;

      const boxSize = sectionBox.getSize(new THREE.Vector3());
      const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 50);

      // 1. Build Stencil Shadow Meshes & 45-Degree ANSI/ISO Cross-Hatch Cut Caps
      if (isSectionCappingActive) {
        addStencilPassForPlane(sectionPlane, 0, 1.0);

        const capGeom = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
        const capMat = createSectionHatchCapMaterial(maxDim, isDualSectionActive ? secondarySectionPlane : null);
        sectionCapMesh = new THREE.Mesh(capGeom, capMat);
        sectionCapMesh.name = 'sectionCapMeshPrimary';
        sectionCapMesh.renderOrder = 1.1;
        sectionStencilGroup.add(sectionCapMesh);

        // Synchronized secondary stencil capping pass for Dual-Plane Quarter Cut
        if (isDualSectionActive && secondarySectionPlane) {
          addStencilPassForPlane(secondarySectionPlane, 1, 1.2);

          const capGeom2 = new THREE.PlaneGeometry(maxDim * 4, maxDim * 4);
          const capMat2 = createSectionHatchCapMaterial(maxDim, sectionPlane);
          secondarySectionCapMesh = new THREE.Mesh(capGeom2, capMat2);
          secondarySectionCapMesh.name = 'sectionCapMeshSecondary';
          secondarySectionCapMesh.renderOrder = 1.3;
          sectionStencilGroup.add(secondarySectionCapMesh);
        }
      } else if (Array.isArray(modelBodies)) {
        modelBodies.forEach(b => {
          if (!b || !b.mesh) return;
          b.mesh.renderOrder = b.isGhosted ? 10 : 2;
          const edgeLines = b.edgeLines || b.edgeMesh || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
          if (edgeLines) edgeLines.renderOrder = 3;
        });
      }

      // 2. Precision Section Frame Manipulator (Ultra-subtle glass plane + hairline border + 4 Orange brackets + Top-edge CNC handle)
      if (isSectionPlaneHelperActive) {
        const dims = computeFrameDimensions(boxSize, sectionAxis);
        const helperGeom = new THREE.PlaneGeometry(dims.width, dims.height);

        sectionGlassMatIdle = createUnclippedGlassMaterial(SECTION_COLOR_GLASS_IDLE, 0.035);
        sectionGlassMatHover = createUnclippedGlassMaterial(SECTION_COLOR_ORANGE_HOT, 0.085);

        sectionPlaneHelperMesh = new THREE.Mesh(helperGeom, sectionGlassMatIdle);
        sectionPlaneHelperMesh.name = 'sectionPrecisionGlassPlane';

        const edgeGeom = new THREE.EdgesGeometry(helperGeom);
        sectionBorderMatIdle = new THREE.LineBasicMaterial({
          color: SECTION_COLOR_FRAME_IDLE,
          transparent: true,
          opacity: 0.45
        });
        sectionBorderMatHover = new THREE.LineBasicMaterial({
          color: SECTION_COLOR_ORANGE,
          transparent: true,
          opacity: 0.95
        });
        const edgeLine = new THREE.LineSegments(edgeGeom, sectionBorderMatIdle);
        edgeLine.name = 'sectionPrecisionFrameBorder';
        edgeLine.userData = { role: 'frame_border' };
        sectionPlaneHelperMesh.add(edgeLine);
        sectionPlaneHelperMesh.renderOrder = 4;
        sectionStencilGroup.add(sectionPlaneHelperMesh);

        // Edge-Mounted CNC Slider Handle + 4 Engineering Orange Corner Brackets
        sectionGizmoMesh = createSectionGizmoMesh(boxSize, dims);
        sectionStencilGroup.add(sectionGizmoMesh);

        // Secondary plane subtle frame helper when Dual-Plane Quarter Cut is active
        if (isDualSectionActive && secondarySectionPlane) {
          const secDims = computeFrameDimensions(boxSize, secondarySectionAxis);
          const secHelperGeom = new THREE.PlaneGeometry(secDims.width, secDims.height);
          const secGlassMat = createUnclippedGlassMaterial(SECTION_COLOR_GLASS_IDLE, 0.025);
          secondarySectionPlaneHelperMesh = new THREE.Mesh(secHelperGeom, secGlassMat);
          secondarySectionPlaneHelperMesh.name = 'sectionSecondaryGlassPlane';

          const secEdgeGeom = new THREE.EdgesGeometry(secHelperGeom);
          const secEdgeMat = new THREE.LineBasicMaterial({
            color: SECTION_COLOR_ORANGE,
            transparent: true,
            opacity: 0.55
          });
          const secEdgeLine = new THREE.LineSegments(secEdgeGeom, secEdgeMat);
          secondarySectionPlaneHelperMesh.add(secEdgeLine);
          secondarySectionPlaneHelperMesh.renderOrder = 4;
          sectionStencilGroup.add(secondarySectionPlaneHelperMesh);
        }
      }

      syncCapCrossClipUniforms();
      updateSectionGizmos();
      if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
        window.requestRender();
      }
    }

    function toggleSectionView(enable) {
      isSectionActive = (enable !== undefined) ? enable : !isSectionActive;
      const btn = document.getElementById('btn-section');
      const panel = document.getElementById('section-panel');

      if (isSectionActive) {
        if (btn) btn.classList.add('active');
        if (panel) panel.style.display = 'flex';
        updateSectionPlane();
        rebuildSectionStencilMeshes();
      } else {
        if (btn) btn.classList.remove('active');
        if (panel) panel.style.display = 'none';
        disposeSectionGroup();
        sectionCapMesh = null;
        sectionPlaneHelperMesh = null;
        sectionGizmoMesh = null;
        secondarySectionCapMesh = null;
        secondarySectionPlaneHelperMesh = null;
        isDraggingSectionGizmo = false;
        highlightSectionGizmo(false);
        if (controls) controls.enabled = true;

        // Restore renderOrder on all bodies and edges so back-edges never bleed through solid faces
        if (Array.isArray(modelBodies)) {
          modelBodies.forEach(b => {
            if (!b || !b.mesh) return;
            b.mesh.renderOrder = b.isGhosted ? 10 : 0;
            const edgeLines = b.edgeLines || b.edgeMesh || (b.mesh.userData && b.mesh.userData.edgeLines) || null;
            if (edgeLines) {
              edgeLines.renderOrder = 1;
            }
          });
        }
      }

      applySectionClippingPlanes();

      if (typeof renderer !== 'undefined' && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
        window.requestRender();
      }
    }

    // =============================================================

// Section View Event Listeners
function setupSectionListeners() {
      const secSlider = document.getElementById('sec-slider');
      if (secSlider) {
        secSlider.addEventListener('input', () => updateSectionPlane());
      }

      const secOffsetInput = document.getElementById('sec-offset-input');
      if (secOffsetInput) {
        secOffsetInput.addEventListener('input', () => applySectionOffsetInput(secOffsetInput.value, false));
        secOffsetInput.addEventListener('change', () => applySectionOffsetInput(secOffsetInput.value, true));
      }

      const btnSecCenter = document.getElementById('btn-sec-center');
      if (btnSecCenter) {
        btnSecCenter.addEventListener('click', () => {
          if (secSlider) {
            secSlider.value = 50;
            updateSectionPlane();
          }
        });
      }

      ['x', 'y', 'z'].forEach(axis => {
        const btnAxis = document.getElementById(`btn-sec-${axis}`);
        if (btnAxis) {
          btnAxis.addEventListener('click', () => {
            sectionAxis = axis;
            secondarySectionAxis = getOrthogonalSecondaryAxis(sectionAxis, secondarySectionAxis);
            ['x', 'y', 'z'].forEach(a => {
              const b = document.getElementById(`btn-sec-${a}`);
              if (b) b.classList.remove('active');
            });
            btnAxis.classList.add('active');
            updateSectionPlane();
            rebuildSectionStencilMeshes();
            applySectionClippingPlanes();
          });
        }
      });

      const btnFlip = document.getElementById('btn-sec-flip');
      if (btnFlip) {
        btnFlip.addEventListener('click', () => {
          sectionFlipped = !sectionFlipped;
          btnFlip.classList.toggle('active', sectionFlipped);
          updateSectionPlane();
          rebuildSectionStencilMeshes();
          applySectionClippingPlanes();
        });
      }

      const btnSecCap = document.getElementById('btn-sec-cap');
      if (btnSecCap) {
        btnSecCap.addEventListener('click', () => {
          isSectionCappingActive = !isSectionCappingActive;
          btnSecCap.classList.toggle('active', isSectionCappingActive);
          rebuildSectionStencilMeshes();
        });
      }

      const btnSecPlane = document.getElementById('btn-sec-plane');
      if (btnSecPlane) {
        btnSecPlane.addEventListener('click', () => {
          isSectionPlaneHelperActive = !isSectionPlaneHelperActive;
          btnSecPlane.classList.toggle('active', isSectionPlaneHelperActive);
          if (sectionPlaneHelperMesh) {
            sectionPlaneHelperMesh.visible = isSectionPlaneHelperActive;
            if (sectionGizmoMesh) sectionGizmoMesh.visible = isSectionPlaneHelperActive;
            if (secondarySectionPlaneHelperMesh) secondarySectionPlaneHelperMesh.visible = isSectionPlaneHelperActive;
            if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
              window.requestRender();
            }
          } else {
            rebuildSectionStencilMeshes();
          }
        });
      }

      const btnSecDual = document.getElementById('btn-sec-dual');
      if (btnSecDual) {
        btnSecDual.addEventListener('click', () => {
          toggleDualSectionPlane();
        });
      }

      const secTiltSlider = document.getElementById('sec-tilt-slider');
      if (secTiltSlider) {
        secTiltSlider.addEventListener('input', (e) => {
          const raw = parseFloat(secTiltSlider.value);
          const snap = Boolean(e && e.shiftKey);
          setSectionTilt(raw, { snap });
        });
      }

      subscribeSectionCadStoreEvents();
}

let _sectionCadStoreSubscribed = false;
function subscribeSectionCadStoreEvents() {
  if (_sectionCadStoreSubscribed) return;
  const store = (typeof window !== 'undefined' && window.CadStore) ? window.CadStore : null;
  if (!store || typeof store.on !== 'function') return;
  _sectionCadStoreSubscribed = true;

  store.on('visibilityChanged', () => {
    if (isSectionActive) {
      rebuildSectionStencilMeshes();
    }
  });

  store.on('ghostChanged', () => {
    if (isSectionActive) {
      rebuildSectionStencilMeshes();
    }
  });

  store.on('explodeChanged', () => {
    if (isSectionActive) {
      syncSectionStencilTransforms();
    }
  });

  store.on('unitChanged', () => {
    if (isSectionActive) {
      updateSectionPlane();
    }
  });
}

subscribeSectionCadStoreEvents();

// Window exports
window.updateSectionPlane = updateSectionPlane;
window.applySectionOffsetInput = applySectionOffsetInput;
window.updateSectionGizmos = updateSectionGizmos;
window.createSectionGizmoMesh = createSectionGizmoMesh;
window.highlightSectionGizmo = highlightSectionGizmo;
window.dragSectionGizmoWithRay = dragSectionGizmoWithRay;
window.disposeSectionGroup = disposeSectionGroup;
window.createSectionHatchCapMaterial = createSectionHatchCapMaterial;
window.syncSectionStencilTransforms = syncSectionStencilTransforms;
window.rebuildSectionStencilMeshes = rebuildSectionStencilMeshes;
window.toggleSectionView = toggleSectionView;
window.setupSectionListeners = setupSectionListeners;
window.subscribeSectionCadStoreEvents = subscribeSectionCadStoreEvents;
window.toggleDualSectionPlane = toggleDualSectionPlane;
window.setSectionTilt = setSectionTilt;
window.snapSectionTilt = snapSectionTilt;
window.getSectionTilt = getSectionTilt;
window.setSecondarySectionOffset = setSecondarySectionOffset;
window.getActiveSectionPlanes = getActiveSectionPlanes;
window.updateSectionDragHudPill = updateSectionDragHudPill;
window.hideSectionDragHudPill = hideSectionDragHudPill;

window.SectionEngine = {
  toggleSectionView,
  updateSectionPlane,
  applySectionOffsetInput,
  toggleDualSectionPlane,
  setSectionTilt,
  snapSectionTilt,
  getSectionTilt,
  setSecondarySectionOffset,
  getActiveSectionPlanes,
  createSectionGizmoMesh,
  highlightSectionGizmo,
  dragSectionGizmoWithRay,
  updateSectionDragHudPill,
  hideSectionDragHudPill,
  disposeSectionGroup,
  rebuildSectionStencilMeshes,
  syncSectionStencilTransforms,
  getState: () => ({
    isSectionActive: Boolean(isSectionActive),
    sectionAxis,
    sectionFlipped: Boolean(sectionFlipped),
    isDualSectionActive: Boolean(isDualSectionActive),
    secondarySectionAxis,
    secondarySectionRatio,
    sectionTiltDeg,
    activePlaneCount: getActiveSectionPlanes().length
  })
};
