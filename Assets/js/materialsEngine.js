    function toggleUnits() {
      currentUnit = (currentUnit === 'mm') ? 'in' : 'mm';
      const btn = document.getElementById('btn-units');
      if (btn) {
        const span = btn.querySelector('span');
        if (span) {
          span.innerText = currentUnit;
          span.style.color = currentUnit === 'mm' ? '#F97316' : '#f59e0b';
        }
      }
      updateBoundingBoxBadge();
      updatePhysicalPropertiesCard();
      if (selectedCadEntities.length > 0) {
        const ents = [...selectedCadEntities];
        clearMeasurement(false);
        ents.forEach(e => handleUnifiedClick(e));
      }
      if (isSectionActive) {
        updateSectionPlane();
      }
      if (window.CadAnalysis && typeof window.CadAnalysis.isComActive === 'function' && window.CadAnalysis.isComActive()) {
        window.CadAnalysis.refreshCoM();
      }
    }


/**
 * Engineering Materials Library & Mass Estimation System (v2.0.0 - Full Restored)
 * 20+ metals, plastics, alloys, unit conversions, multi-body vs whole assembly selector.
 */
    // =============================================================
    // Phase 3: Physical Properties & Unit Switching
    // =============================================================
    function formatDim(mmVal) {
      if (typeof mmVal !== 'number' || isNaN(mmVal)) return '0.00 mm';
      if (typeof window !== 'undefined' && window.CadState && typeof window.CadState.formatLength === 'function') {
        return window.CadState.formatLength(mmVal);
      }
      if (currentUnit === 'in') {
        return `${(mmVal / 25.4).toFixed(3)} in`;
      }
      return `${mmVal.toFixed(2)} mm`;
    }

    function formatCoord(mmVal) {
      if (typeof mmVal !== 'number' || isNaN(mmVal)) return '0.00';
      if (currentUnit === 'in') {
        return (mmVal / 25.4).toFixed(3);
      }
      return mmVal.toFixed(2);
    }

    function formatCircleDim(diameter, radius) {
      const d = (typeof diameter === 'number' && !isNaN(diameter)) ? diameter : 0;
      const r = (typeof radius === 'number' && !isNaN(radius)) ? radius : (d / 2);
      if (currentUnit === 'in') {
        return `Ø ${(d / 25.4).toFixed(3)} in (R ${(r / 25.4).toFixed(3)})`;
      }
      return `Ø ${d.toFixed(2)} mm (R ${r.toFixed(2)})`;
    }

    function formatArea(areaMm2) {
      if (typeof areaMm2 !== 'number' || isNaN(areaMm2) || areaMm2 <= 0) return '0.00 mm²';
      if (currentUnit === 'in') {
        return `${(areaMm2 / 645.16).toFixed(3)} in²`;
      }
      if (areaMm2 >= 100) {
        return `${areaMm2.toFixed(1)} mm² (${(areaMm2 / 100).toFixed(2)} cm²)`;
      }
      return `${areaMm2.toFixed(2)} mm²`;
    }

    // =============================================================
    // Engineering Materials Library & Mass Estimation System
    // =============================================================
    const standardMaterials = [
      // 3D Printing Filaments & Resins
      { id: 'pla', name: 'PLA (Polylactic Acid)', aliases: ['PLA'], std: 'Polylactic Acid (3D Printing Plastic / FDM)', density: 1.24, category: '3D Printing', color: '#38bdf8', metalness: 0.04, roughness: 0.42, clearcoat: 0.15, clearcoatRoughness: 0.35, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'petg', name: 'PETG Copolyester', aliases: ['PETG'], std: 'PETG Glycol Copolyester (3D Printing / FDM)', density: 1.27, category: '3D Printing', color: '#0ea5e9', metalness: 0.05, roughness: 0.26, clearcoat: 0.40, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'abs', name: 'ABS Polymer', aliases: ['ABS'], std: 'Acrylonitrile Butadiene Styrene (3D Printing / ISO 2580)', density: 1.04, category: '3D Printing', color: '#f97316', metalness: 0.03, roughness: 0.48, clearcoat: 0.08, clearcoatRoughness: 0.45, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'tpu', name: 'TPU 95A Flexible', aliases: ['TPU'], std: 'Thermoplastic Polyurethane (3D Printing / Shore 95A)', density: 1.21, category: '3D Printing', color: '#a855f7', metalness: 0.02, roughness: 0.65, clearcoat: 0.05, clearcoatRoughness: 0.60, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'resin', name: 'Photopolymer Resin', aliases: ['UV Resin', 'SLA Resin'], std: 'Standard Photopolymer Resin (SLA / DLP / MSLA)', density: 1.15, category: '3D Printing', color: '#10b981', metalness: 0.04, roughness: 0.16, clearcoat: 0.70, clearcoatRoughness: 0.10, opacity: 0.86, transparent: true, microSurface: null },

      // Steels & Ferrous Metals (ASTM / AISI / ISO verified)
      { id: 'steel_1018', name: 'Carbon Steel 1018', aliases: ['Machined Steel', 'Steel'], std: 'AISI 1018 / ASTM A108', density: 7.85, category: 'Steel', color: '#94a3b8', metalness: 0.86, roughness: 0.24, clearcoat: 0.10, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'steel_a36', name: 'Structural Steel A36', aliases: [], std: 'ASTM A36', density: 7.85, category: 'Steel', color: '#7c8798', metalness: 0.82, roughness: 0.34, clearcoat: 0.05, clearcoatRoughness: 0.35, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
      { id: 'steel_4140', name: 'Alloy Steel 4140', aliases: [], std: 'AISI 4140 (Cr-Mo)', density: 7.85, category: 'Steel', color: '#8893a4', metalness: 0.86, roughness: 0.24, clearcoat: 0.12, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'ss_304', name: 'Stainless Steel 304', aliases: ['Stainless Steel'], std: 'AISI 304 / 1.4301', density: 8.00, category: 'Steel', color: '#cbd5e1', metalness: 0.90, roughness: 0.18, clearcoat: 0.15, clearcoatRoughness: 0.15, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'ss_316', name: 'Stainless Steel 316L', aliases: [], std: 'AISI 316L / 1.4404', density: 8.00, category: 'Steel', color: '#d4dde8', metalness: 0.92, roughness: 0.16, clearcoat: 0.18, clearcoatRoughness: 0.14, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'tool_d2', name: 'Tool Steel D2', aliases: [], std: 'ASTM A681', density: 7.70, category: 'Steel', color: '#6e7785', metalness: 0.84, roughness: 0.28, clearcoat: 0.08, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'cast_iron_gray', name: 'Gray Cast Iron', aliases: ['Cast Iron'], std: 'ASTM A48 Class 30', density: 7.15, category: 'Steel', color: '#475569', metalness: 0.72, roughness: 0.62, clearcoat: 0.0, clearcoatRoughness: 0.80, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
      { id: 'cast_iron_ductile', name: 'Ductile Iron', aliases: [], std: 'ASTM A536 65-45-12', density: 7.10, category: 'Steel', color: '#526071', metalness: 0.74, roughness: 0.56, clearcoat: 0.0, clearcoatRoughness: 0.75, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },

      // Aluminum & Light Alloys
      { id: 'al_6061', name: 'Aluminum 6061-T6', aliases: ['Brushed Aluminum', 'Aluminum'], std: 'ASTM B221', density: 2.70, category: 'Aluminum', color: '#d8dee9', metalness: 0.88, roughness: 0.26, clearcoat: 0.12, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'al_7075', name: 'Aluminum 7075-T6', aliases: [], std: 'ASTM B209 (Aerospace)', density: 2.81, category: 'Aluminum', color: '#cfd8e3', metalness: 0.89, roughness: 0.22, clearcoat: 0.15, clearcoatRoughness: 0.20, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'al_5052', name: 'Aluminum 5052-H32', aliases: [], std: 'ASTM B209 (Marine)', density: 2.68, category: 'Aluminum', color: '#d5dce6', metalness: 0.86, roughness: 0.30, clearcoat: 0.10, clearcoatRoughness: 0.28, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'al_2024', name: 'Aluminum 2024-T3', aliases: [], std: 'ASTM B209', density: 2.78, category: 'Aluminum', color: '#cdd6e0', metalness: 0.87, roughness: 0.25, clearcoat: 0.12, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'al_cast_a380', name: 'Cast Aluminum A380', aliases: [], std: 'ASTM B85', density: 2.71, category: 'Aluminum', color: '#b8c2cc', metalness: 0.78, roughness: 0.45, clearcoat: 0.04, clearcoatRoughness: 0.50, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
      { id: 'ti_gr5', name: 'Titanium Ti-6Al-4V', aliases: ['Titanium'], std: 'Grade 5 / ASTM B348', density: 4.43, category: 'Light Alloy', color: '#9aa3ad', metalness: 0.86, roughness: 0.28, clearcoat: 0.14, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'ti_gr2', name: 'Titanium Pure Gr 2', aliases: [], std: 'Grade 2 / ASTM B348', density: 4.51, category: 'Light Alloy', color: '#a3acb6', metalness: 0.85, roughness: 0.30, clearcoat: 0.12, clearcoatRoughness: 0.26, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'mg_az31b', name: 'Magnesium AZ31B', aliases: [], std: 'ASTM B107', density: 1.77, category: 'Light Alloy', color: '#c2c9d1', metalness: 0.80, roughness: 0.35, clearcoat: 0.08, clearcoatRoughness: 0.32, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },

      // Copper & Brass
      { id: 'cu_c11000', name: 'Copper Pure C11000', aliases: ['Copper'], std: 'ASTM B152 (ETP)', density: 8.96, category: 'Copper/Brass', color: '#d97757', metalness: 0.94, roughness: 0.20, clearcoat: 0.18, clearcoatRoughness: 0.16, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'brass_c360', name: 'Free-Cutting Brass', aliases: ['Brass'], std: 'C36000 / ASTM B16', density: 8.50, category: 'Copper/Brass', color: '#e2b857', metalness: 0.92, roughness: 0.22, clearcoat: 0.16, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
      { id: 'bronze_c510', name: 'Phosphor Bronze C510', aliases: ['Bronze'], std: 'ASTM B103', density: 8.80, category: 'Copper/Brass', color: '#c68b59', metalness: 0.90, roughness: 0.26, clearcoat: 0.14, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },

      // Engineering Plastics & Polymers
      { id: 'nylon_pa6', name: 'Nylon 6 (PA 6)', aliases: ['Nylon'], std: 'ISO 1874', density: 1.14, category: 'Plastic', color: '#f1f5f9', metalness: 0.02, roughness: 0.52, clearcoat: 0.06, clearcoatRoughness: 0.45, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'pom_delrin', name: 'POM / Delrin / Acetal', aliases: ['Delrin', 'POM', 'Acetal'], std: 'ISO 9988', density: 1.41, category: 'Plastic', color: '#f8fafc', metalness: 0.03, roughness: 0.26, clearcoat: 0.30, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'pc_lexan', name: 'Polycarbonate (PC)', aliases: ['Polycarbonate'], std: 'Lexan / ISO 7391', density: 1.20, category: 'Plastic', color: '#e0f2fe', metalness: 0.04, roughness: 0.14, clearcoat: 0.70, clearcoatRoughness: 0.10, opacity: 0.72, transparent: true, microSurface: null },
      { id: 'peek', name: 'PEEK (High-Temp)', aliases: ['PEEK'], std: 'Polyether ether ketone', density: 1.30, category: 'Plastic', color: '#c2a878', metalness: 0.04, roughness: 0.36, clearcoat: 0.18, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'ptfe_teflon', name: 'PTFE / Teflon', aliases: ['PTFE', 'Teflon'], std: 'ASTM D4894', density: 2.20, category: 'Plastic', color: '#ffffff', metalness: 0.02, roughness: 0.32, clearcoat: 0.22, clearcoatRoughness: 0.25, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'pp', name: 'Polypropylene (PP)', aliases: [], std: 'ISO 19069', density: 0.90, category: 'Plastic', color: '#e2e8f0', metalness: 0.02, roughness: 0.48, clearcoat: 0.10, clearcoatRoughness: 0.40, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'hdpe', name: 'HDPE Polyethylene', aliases: ['HDPE'], std: 'ASTM D4976', density: 0.95, category: 'Plastic', color: '#f1f5f9', metalness: 0.02, roughness: 0.45, clearcoat: 0.12, clearcoatRoughness: 0.38, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'pmma_acrylic', name: 'Acrylic / PMMA', aliases: ['Acrylic/PMMA', 'Acrylic', 'PMMA'], std: 'Plexiglass / ISO 8257', density: 1.18, category: 'Plastic', color: '#bae6fd', metalness: 0.04, roughness: 0.08, clearcoat: 0.90, clearcoatRoughness: 0.05, opacity: 0.62, transparent: true, microSurface: null },

      // Composites & Elastomers
      { id: 'cfrp', name: 'Carbon Fiber (CFRP)', aliases: ['Carbon Fiber', 'CFRP'], std: 'Quasi-isotropic laminate', density: 1.55, category: 'Composite', color: '#1e293b', metalness: 0.35, roughness: 0.28, clearcoat: 0.75, clearcoatRoughness: 0.14, opacity: 1.0, transparent: false, microSurface: 'carbon_weave' },
      { id: 'fiberglass_g10', name: 'Fiberglass G10 / FR4', aliases: ['G10'], std: 'NEMA G10', density: 1.85, category: 'Composite', color: '#4ade80', metalness: 0.06, roughness: 0.38, clearcoat: 0.25, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'carbon_weave' },
      { id: 'nbr_rubber', name: 'Nitrile Rubber (NBR)', aliases: [], std: 'ASTM D2000', density: 1.20, category: 'Elastomer', color: '#1f2937', metalness: 0.01, roughness: 0.78, clearcoat: 0.0, clearcoatRoughness: 0.90, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
      { id: 'silicone', name: 'Silicone Rubber', aliases: [], std: 'FDA 21 CFR 177.2600', density: 1.25, category: 'Elastomer', color: '#fb7185', metalness: 0.02, roughness: 0.65, clearcoat: 0.08, clearcoatRoughness: 0.55, opacity: 0.92, transparent: true, microSurface: 'matte_polymer' }
    ];
    standardMaterials.forEach(m => {
      m.pbr = {
        color: m.color,
        metalness: m.metalness,
        roughness: m.roughness,
        clearcoat: m.clearcoat,
        clearcoatRoughness: m.clearcoatRoughness,
        opacity: m.opacity,
        transparent: m.transparent,
        microSurface: m.microSurface || null
      };
    });

    // =============================================================
    // RealView v2: Procedural Triplanar Micro-Surface Normal & Roughness Maps
    // =============================================================
    const TRIPLANAR_SURFACE_CONFIG = {
      brushed_metal: {
        scale: 0.085,
        normalStrength: 0.24,
        roughnessStrength: 0.22,
        bumpScale: 1.8
      },
      cast_grain: {
        scale: 0.14,
        normalStrength: 0.42,
        roughnessStrength: 0.30,
        bumpScale: 2.6
      },
      carbon_weave: {
        scale: 0.18,
        normalStrength: 0.38,
        roughnessStrength: 0.34,
        bumpScale: 2.4
      },
      matte_polymer: {
        scale: 0.16,
        normalStrength: 0.18,
        roughnessStrength: 0.20,
        bumpScale: 1.4
      }
    };

    const _triplanarTextureCache = Object.create(null);

    function _tileableHash2D(x, y, period, seed) {
      const ix = ((x % period) + period) % period;
      const iy = ((y % period) + period) % period;
      let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
      n = (n ^ (n >>> 13)) * 1274126177;
      n = (n ^ (n >>> 16)) >>> 0;
      return n / 4294967295.0;
    }

    function _tileableValueNoise(u, v, freq, seed) {
      const fx = u * freq;
      const fy = v * freq;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const sx = tx * tx * (3.0 - 2.0 * tx);
      const sy = ty * ty * (3.0 - 2.0 * ty);

      const n00 = _tileableHash2D(x0, y0, freq, seed);
      const n10 = _tileableHash2D(x0 + 1, y0, freq, seed);
      const n01 = _tileableHash2D(x0, y0 + 1, freq, seed);
      const n11 = _tileableHash2D(x0 + 1, y0 + 1, freq, seed);

      const nx0 = n00 + (n10 - n00) * sx;
      const nx1 = n01 + (n11 - n01) * sx;
      return nx0 + (nx1 - nx0) * sy;
    }

    function _generateMicroSurfaceHeightAndRoughness(surfaceType, size) {
      const count = size * size;
      const height = new Float32Array(count);
      const rough = new Float32Array(count);

      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const idx = y * size + x;
          let h = 0.5;
          let r = 0.5;

          if (surfaceType === 'brushed_metal') {
            // Anisotropic fine machining streaks along U with high-frequency V variation
            const streakLow = _tileableValueNoise(u * 0.25, v * 4.0, 16, 11);
            const streakHigh = _tileableValueNoise(u * 0.5, v * 8.0, 32, 23);
            const microGroove = 0.5 + 0.5 * Math.sin((v * 48.0 + streakLow * 1.4) * Math.PI * 2.0);
            h = streakLow * 0.45 + streakHigh * 0.35 + microGroove * 0.20;
            r = 0.38 + (streakHigh - 0.5) * 0.35 + (1.0 - microGroove) * 0.14;
          } else if (surfaceType === 'cast_grain') {
            // Isotropic multi-octave sand-cast / bead-blasted micro-pitting
            const n1 = _tileableValueNoise(u, v, 16, 31);
            const n2 = _tileableValueNoise(u, v, 32, 47);
            const n3 = _tileableValueNoise(u, v, 64, 67);
            const pit = Math.min(1.0, Math.pow(n1 * 0.5 + n2 * 0.35 + n3 * 0.15, 1.35));
            h = pit;
            r = 0.45 + (1.0 - pit) * 0.42;
          } else if (surfaceType === 'carbon_weave') {
            // 2x2 twill carbon fiber weave (4x4 cell period repeated across tile)
            const cells = 8;
            const gx = u * cells;
            const gy = v * cells;
            const ix = Math.floor(gx);
            const iy = Math.floor(gy);
            const fx = gx - ix;
            const fy = gy - iy;
            const phase = ((ix + iy) % 4 + 4) % 4;
            const isWarp = phase < 2;
            const arch = isWarp
              ? Math.sin(fx * Math.PI) * (0.72 + 0.28 * Math.sin(fy * Math.PI))
              : Math.sin(fy * Math.PI) * (0.72 + 0.28 * Math.sin(fx * Math.PI));
            const fiberSub = isWarp
              ? 0.5 + 0.5 * Math.sin(fy * 6.0 * Math.PI)
              : 0.5 + 0.5 * Math.sin(fx * 6.0 * Math.PI);
            h = arch * 0.85 + fiberSub * 0.15;
            r = isWarp ? (0.30 + (1.0 - arch) * 0.35) : (0.52 + (1.0 - arch) * 0.30);
          } else {
            // matte_polymer: fine isotropic injection-mold / FDM micro-stipple
            const n1 = _tileableValueNoise(u, v, 24, 79);
            const n2 = _tileableValueNoise(u, v, 48, 97);
            h = n1 * 0.6 + n2 * 0.4;
            r = 0.48 + (n2 - 0.5) * 0.28;
          }

          height[idx] = Math.max(0.0, Math.min(1.0, h));
          rough[idx] = Math.max(0.0, Math.min(1.0, r));
        }
      }

      return { height, rough };
    }

    function getTriplanarMicroSurfaceMaps(surfaceType, size = 128) {
      if (!surfaceType || !TRIPLANAR_SURFACE_CONFIG[surfaceType]) return null;
      const cacheKey = `${surfaceType}_${size}`;
      if (_triplanarTextureCache[cacheKey]) return _triplanarTextureCache[cacheKey];

      const cfg = TRIPLANAR_SURFACE_CONFIG[surfaceType];
      const { height, rough } = _generateMicroSurfaceHeightAndRoughness(surfaceType, size);
      const normalBytes = new Uint8Array(size * size * 4);
      const roughBytes = new Uint8Array(size * size * 4);
      const bump = cfg.bumpScale;

      for (let y = 0; y < size; y++) {
        const ym = (y - 1 + size) % size;
        const yp = (y + 1) % size;
        for (let x = 0; x < size; x++) {
          const xm = (x - 1 + size) % size;
          const xp = (x + 1) % size;

          // Periodic Sobel filter for seamless tileable tangent-space normal
          const tl = height[ym * size + xm];
          const t  = height[ym * size + x];
          const tr = height[ym * size + xp];
          const l  = height[y * size + xm];
          const r  = height[y * size + xp];
          const bl = height[yp * size + xm];
          const b  = height[yp * size + x];
          const br = height[yp * size + xp];

          const dx = ((tr + 2.0 * r + br) - (tl + 2.0 * l + bl)) * bump;
          const dy = ((bl + 2.0 * b + br) - (tl + 2.0 * t + tr)) * bump;
          const dz = 1.0;
          const invLen = 1.0 / Math.hypot(dx, dy, dz);

          const nx = -dx * invLen;
          const ny = -dy * invLen;
          const nz = dz * invLen;

          const idx = (y * size + x) * 4;
          normalBytes[idx]     = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
          normalBytes[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
          normalBytes[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
          normalBytes[idx + 3] = 255;

          const rv = Math.max(0, Math.min(255, Math.round(rough[y * size + x] * 255)));
          roughBytes[idx]     = rv;
          roughBytes[idx + 1] = rv;
          roughBytes[idx + 2] = rv;
          roughBytes[idx + 3] = 255;
        }
      }

      let normalMap = null;
      let roughnessMap = null;
      if (typeof THREE !== 'undefined' && typeof THREE.DataTexture === 'function') {
        normalMap = new THREE.DataTexture(normalBytes, size, size, THREE.RGBAFormat);
        normalMap.wrapS = THREE.RepeatWrapping;
        normalMap.wrapT = THREE.RepeatWrapping;
        normalMap.magFilter = THREE.LinearFilter;
        normalMap.minFilter = THREE.LinearMipmapLinearFilter || THREE.LinearFilter;
        normalMap.generateMipmaps = true;
        normalMap.needsUpdate = true;

        roughnessMap = new THREE.DataTexture(roughBytes, size, size, THREE.RGBAFormat);
        roughnessMap.wrapS = THREE.RepeatWrapping;
        roughnessMap.wrapT = THREE.RepeatWrapping;
        roughnessMap.magFilter = THREE.LinearFilter;
        roughnessMap.minFilter = THREE.LinearMipmapLinearFilter || THREE.LinearFilter;
        roughnessMap.generateMipmaps = true;
        roughnessMap.needsUpdate = true;
      }

      const bundle = {
        surfaceType,
        size,
        config: cfg,
        normalMap,
        roughnessMap,
        normalBytes,
        roughBytes
      };
      _triplanarTextureCache[cacheKey] = bundle;
      return bundle;
    }

    function attachTriplanarMicroSurface(material, surfaceType, options = {}) {
      if (!material) return false;
      if (!material.userData) material.userData = {};

      if (!surfaceType || !TRIPLANAR_SURFACE_CONFIG[surfaceType]) {
        if (material.userData.triplanarMicroSurface) {
          delete material.userData.triplanarMicroSurface;
          delete material.userData.triplanarMaps;
          material.onBeforeCompile = function () {};
          material.customProgramCacheKey = function () { return 'cad_standard_default'; };
          material.needsUpdate = true;
        }
        return false;
      }

      const bundle = getTriplanarMicroSurfaceMaps(surfaceType, options.size || 128);
      if (!bundle) return false;

      const scale = typeof options.scale === 'number' ? options.scale : bundle.config.scale;
      const normalStrength = typeof options.normalStrength === 'number' ? options.normalStrength : bundle.config.normalStrength;
      const roughnessStrength = typeof options.roughnessStrength === 'number' ? options.roughnessStrength : bundle.config.roughnessStrength;

      material.userData.triplanarMicroSurface = surfaceType;
      material.userData.triplanarMaps = bundle;
      material.userData.triplanarParams = { scale, normalStrength, roughnessStrength };

      material.customProgramCacheKey = function () {
        return `cad_triplanar_${surfaceType}`;
      };

      material.onBeforeCompile = function (shader) {
        shader.uniforms.uTriNormalMap = { value: bundle.normalMap };
        shader.uniforms.uTriRoughnessMap = { value: bundle.roughnessMap };
        shader.uniforms.uTriScale = { value: scale };
        shader.uniforms.uTriNormalStrength = { value: normalStrength };
        shader.uniforms.uTriRoughnessStrength = { value: roughnessStrength };

        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nvarying vec3 vTriObjPos;\nvarying vec3 vTriObjNormal;'
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvTriObjPos = position;\nvTriObjNormal = normalize(objectNormal);'
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            [
              '#include <common>',
              'uniform sampler2D uTriNormalMap;',
              'uniform sampler2D uTriRoughnessMap;',
              'uniform float uTriScale;',
              'uniform float uTriNormalStrength;',
              'uniform float uTriRoughnessStrength;',
              'varying vec3 vTriObjPos;',
              'varying vec3 vTriObjNormal;',
              'vec3 cadTriplanarBlendWeights(vec3 n) {',
              '  vec3 w = pow(abs(normalize(n)), vec3(4.0));',
              '  return w / max(w.x + w.y + w.z, 1e-5);',
              '}'
            ].join('\n')
          )
          .replace(
            '#include <roughnessmap_fragment>',
            [
              '#include <roughnessmap_fragment>',
              '{',
              '  vec3 triW = cadTriplanarBlendWeights(vTriObjNormal);',
              '  float rX = texture2D(uTriRoughnessMap, vTriObjPos.zy * uTriScale).g;',
              '  float rY = texture2D(uTriRoughnessMap, vTriObjPos.xz * uTriScale).g;',
              '  float rZ = texture2D(uTriRoughnessMap, vTriObjPos.xy * uTriScale).g;',
              '  float triRough = rX * triW.x + rY * triW.y + rZ * triW.z;',
              '  roughnessFactor = clamp(roughnessFactor + (triRough - 0.5) * uTriRoughnessStrength, 0.04, 1.0);',
              '}'
            ].join('\n')
          )
          .replace(
            '#include <normal_fragment_maps>',
            [
              '#include <normal_fragment_maps>',
              '{',
              '  vec3 triW = cadTriplanarBlendWeights(vTriObjNormal);',
              '  vec3 nX = texture2D(uTriNormalMap, vTriObjPos.zy * uTriScale).xyz * 2.0 - 1.0;',
              '  vec3 nY = texture2D(uTriNormalMap, vTriObjPos.xz * uTriScale).xyz * 2.0 - 1.0;',
              '  vec3 nZ = texture2D(uTriNormalMap, vTriObjPos.xy * uTriScale).xyz * 2.0 - 1.0;',
              '  vec3 worldPerturb = vec3(nY.x + nZ.x, nX.y + nZ.y, nX.x + nY.y) * uTriNormalStrength;',
              '  vec3 blendedPerturb = (nX * triW.x + nY * triW.y + nZ * triW.z) * uTriNormalStrength;',
              '  normal = normalize(normal + vec3(blendedPerturb.xy, 0.0) + worldPerturb * 0.15);',
              '}'
            ].join('\n')
          );
      };

      material.needsUpdate = true;
      return true;
    }

    function disposeTriplanarMicroSurfaceCache() {
      const keys = Object.keys(_triplanarTextureCache);
      for (let i = 0; i < keys.length; i++) {
        const entry = _triplanarTextureCache[keys[i]];
        if (entry) {
          if (entry.normalMap && typeof entry.normalMap.dispose === 'function') entry.normalMap.dispose();
          if (entry.roughnessMap && typeof entry.roughnessMap.dispose === 'function') entry.roughnessMap.dispose();
        }
        delete _triplanarTextureCache[keys[i]];
      }
    }

    let selectedMaterialId = 'al_6061';
    let customMaterials = [];
    let isMaterialsInitialized = false;
    let currentInfillPercent = 20;

    function clampInfill(p) {
      const val = Number(p);
      if (isNaN(val) || val <= 0) return 5;
      return Math.max(5, Math.min(100, Math.round(val)));
    }

    function getInfill() {
      return currentInfillPercent;
    }

    function safeStorageSetItem(key, val) {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.setItem(key, val);
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[MaterialsEngine] Storage write skipped:', err && err.message ? err.message : err);
        }
      }
    }

    function setInfill(percentage) {
      currentInfillPercent = clampInfill(percentage);
      safeStorageSetItem('stepviewer_infill_percent', currentInfillPercent);

      // Sync slider & value label
      const slider = document.getElementById('infill-slider');
      if (slider) slider.value = currentInfillPercent;
      const valLabel = document.getElementById('infill-val');
      if (valLabel) valLabel.innerText = `${currentInfillPercent}%`;

      // Sync preset buttons
      const presetBtns = document.querySelectorAll('.btn-preset-infill');
      if (presetBtns) {
        presetBtns.forEach(btn => {
          const p = parseFloat(btn.getAttribute('data-infill'));
          if (p === currentInfillPercent) btn.classList.add('active');
          else btn.classList.remove('active');
        });
      }

      if (typeof updatePhysicalPropertiesCard === 'function') {
        updatePhysicalPropertiesCard();
      }
      return currentInfillPercent;
    }

    function getPrintMetrics(customVolMm3, customDensity, customInfill) {
      const infill = (customInfill !== undefined) ? clampInfill(customInfill) : currentInfillPercent;
      const infillFactor = infill / 100.0;

      let volMm3 = (customVolMm3 !== undefined) ? Number(customVolMm3) : 0;
      if (customVolMm3 === undefined && window.modelPhysicalProps) {
        if (typeof selectedBodyForProps !== 'undefined' && selectedBodyForProps >= 0 && window.modelBodies) {
          const targetBody = window.modelBodies.find(b => b.id === selectedBodyForProps);
          volMm3 = (targetBody && targetBody.data && typeof targetBody.data.volumeMm3 === 'number') 
            ? targetBody.data.volumeMm3 : (window.modelPhysicalProps.volumeMm3 || 0);
        } else {
          volMm3 = window.modelPhysicalProps.volumeMm3 || 0;
        }
      }
      volMm3 = Math.max(0, isNaN(volMm3) ? 0 : volMm3);

      let density = (customDensity !== undefined) ? Number(customDensity) : 0;
      if (customDensity === undefined) {
        const activeMat = (typeof getSelectedMaterial === 'function') ? getSelectedMaterial() : null;
        density = (activeMat && typeof activeMat.density === 'number') ? activeMat.density : 1.24;
      }
      density = Math.max(0, isNaN(density) ? 0 : density);

      const effectiveVolMm3 = volMm3 * infillFactor;
      const effectiveVolCm3 = effectiveVolMm3 / 1000.0;
      const massGrams = effectiveVolCm3 * density;
      const massKg = massGrams / 1000.0;
      const filamentAreaMm2 = Math.PI * Math.pow(1.75 / 2.0, 2);
      const filamentConstant = filamentAreaMm2 * 1000.0; // 2405.281875 mm^3 per linear meter
      const filamentLengthMeters = (effectiveVolMm3 > 0) ? (effectiveVolMm3 / filamentConstant) : 0;
      const spoolFractionPercent = (massGrams / 1000.0) * 100.0; // % of 1kg spool

      return {
        infillPercent: infill,
        effectiveVolMm3: effectiveVolMm3,
        effectiveVolCm3: effectiveVolCm3,
        massGrams: massGrams,
        massKg: massKg,
        filamentLengthMeters: filamentLengthMeters,
        spoolFractionPercent: spoolFractionPercent,
        density: density,
        volumeMm3: volMm3
      };
    }

    function updatePrintEstimator(volMm3) {
      const activeMat = getSelectedMaterial();
      const density = (activeMat && typeof activeMat.density === 'number') ? activeMat.density : 1.24;
      const metrics = getPrintMetrics(volMm3, density, currentInfillPercent);

      const massEl = document.getElementById('print-est-mass');
      const lengthEl = document.getElementById('print-est-length');
      const spoolEl = document.getElementById('print-est-spool');
      const sliderEl = document.getElementById('infill-slider');
      const valLabel = document.getElementById('infill-val');

      if (sliderEl && Number(sliderEl.value) !== currentInfillPercent) {
        sliderEl.value = currentInfillPercent;
      }
      if (valLabel) {
        valLabel.innerText = `${currentInfillPercent}%`;
      }

      if (massEl) {
        massEl.innerText = formatWeightValue(metrics.massGrams);
      }
      if (lengthEl) {
        lengthEl.innerText = metrics.filamentLengthMeters >= 100
          ? `${metrics.filamentLengthMeters.toFixed(1)} m`
          : `${metrics.filamentLengthMeters.toFixed(2)} m`;
      }
      if (spoolEl) {
        spoolEl.innerText = `${metrics.spoolFractionPercent.toFixed(1)}% of 1kg`;
      }

      // Sync preset buttons
      const presetBtns = document.querySelectorAll('.btn-preset-infill');
      if (presetBtns) {
        presetBtns.forEach(btn => {
          const p = parseFloat(btn.getAttribute('data-infill'));
          if (p === currentInfillPercent) btn.classList.add('active');
          else btn.classList.remove('active');
        });
      }

      // Contextual visibility
      const infillSection = document.getElementById('section-infill');
      if (infillSection) {
        const isStl = (typeof window.activeCadFormat === 'undefined' || window.activeCadFormat === 'STL');
        const is3DPrintMat = activeMat && (activeMat.category === '3D Printing');
        infillSection.style.display = (isStl || is3DPrintMat) ? 'block' : 'none';
      }
    }

    function initMaterialsSystem() {
      if (isMaterialsInitialized) return;
      isMaterialsInitialized = true;
      try {
        const raw = localStorage.getItem('stepviewer_custom_materials');
        if (raw) customMaterials = JSON.parse(raw);
        const savedMat = localStorage.getItem('stepviewer_selected_material');
        if (savedMat) {
          selectedMaterialId = savedMat;
        } else if (typeof window.activeCadFormat !== 'undefined' && window.activeCadFormat === 'STL') {
          selectedMaterialId = 'pla';
        }
        const savedInfill = localStorage.getItem('stepviewer_infill_percent');
        if (savedInfill !== null && savedInfill !== undefined) {
          currentInfillPercent = clampInfill(savedInfill);
        }
      } catch (e) {
        customMaterials = [];
      }

      const searchInput = document.getElementById('mat-search');
      if (searchInput) {
        searchInput.addEventListener('input', () => {
          if (modelPhysicalProps) {
            renderMaterialsUI((modelPhysicalProps.volumeMm3 || 0) / 1000.0);
          }
        });
      }

      const btnToggle = document.getElementById('btn-toggle-custom');
      const customForm = document.getElementById('custom-mat-form');
      if (btnToggle && customForm) {
        btnToggle.addEventListener('click', () => {
          customForm.style.display = (customForm.style.display === 'none' || !customForm.style.display) ? 'block' : 'none';
        });
      }

      const btnCancel = document.getElementById('btn-cancel-custom');
      if (btnCancel && customForm) {
        btnCancel.addEventListener('click', () => { customForm.style.display = 'none'; });
      }

      const btnSave = document.getElementById('btn-save-custom');
      if (btnSave && customForm) {
        btnSave.addEventListener('click', () => {
          const nameInput = document.getElementById('custom-mat-name');
          const densInput = document.getElementById('custom-mat-density');
          const name = nameInput ? nameInput.value.trim() : '';
          const dens = densInput ? parseFloat(densInput.value) : 0;

          if (!name || isNaN(dens) || dens <= 0) {
            alert('Please enter a valid material name and positive density in g/cm³.');
            return;
          }

          const newMat = {
            id: 'custom_' + Date.now(),
            name: name,
            std: 'Custom User Defined',
            density: dens,
            isCustom: true,
            color: '#94a3b8',
            metalness: 0.45,
            roughness: 0.35,
            clearcoat: 0.10,
            clearcoatRoughness: 0.30,
            opacity: 1.0,
            transparent: false
          };
          newMat.pbr = {
            color: newMat.color,
            metalness: newMat.metalness,
            roughness: newMat.roughness,
            clearcoat: newMat.clearcoat,
            clearcoatRoughness: newMat.clearcoatRoughness,
            opacity: newMat.opacity,
            transparent: newMat.transparent
          };

          customMaterials.unshift(newMat);
          safeStorageSetItem('stepviewer_custom_materials', JSON.stringify(customMaterials));

          selectedMaterialId = newMat.id;
          safeStorageSetItem('stepviewer_selected_material', newMat.id);

          if (nameInput) nameInput.value = '';
          if (densInput) densInput.value = '';
          customForm.style.display = 'none';

          if (modelPhysicalProps) {
            renderMaterialsUI((modelPhysicalProps.volumeMm3 || 0) / 1000.0);
          }
        });
      }
    }

    function getAllMaterials() {
      return [...customMaterials, ...standardMaterials];
    }

    function findMaterialByIdOrName(query) {
      const all = getAllMaterials();
      if (!query) return null;
      const q = String(query).trim().toLowerCase();
      return all.find(m =>
        m.id.toLowerCase() === q ||
        m.name.toLowerCase() === q ||
        (Array.isArray(m.aliases) && m.aliases.some(a => a.toLowerCase() === q))
      ) || null;
    }

    function getSelectedMaterial() {
      const all = getAllMaterials();
      return findMaterialByIdOrName(selectedMaterialId) || all[0];
    }

    function applyMaterialVisualsToBody(bodyOrId, matDef) {
      const matInfo = (typeof matDef === 'string') ? findMaterialByIdOrName(matDef) : (matDef || getSelectedMaterial());
      if (!matInfo) return false;
      const bodies = (typeof window !== 'undefined' && Array.isArray(window.modelBodies)) ? window.modelBodies : (typeof modelBodies !== 'undefined' && Array.isArray(modelBodies) ? modelBodies : []);
      const b = (bodyOrId && typeof bodyOrId === 'object' && bodyOrId.mesh)
        ? bodyOrId
        : bodies.find(item => item && item.id === bodyOrId);
      if (!b || !b.mesh || !b.mesh.material) return false;

      const pbr = matInfo.pbr || matInfo;
      const mats = Array.isArray(b.mesh.material) ? b.mesh.material : [b.mesh.material];
      mats.forEach(m => {
        if (!m) return;
        m.vertexColors = false;
        if (pbr.color && m.color && typeof m.color.set === 'function') {
          m.color.set(pbr.color);
          if (typeof m.color.convertSRGBToLinear === 'function') {
            m.color.convertSRGBToLinear();
          }
        }
        if (typeof pbr.metalness === 'number') m.metalness = pbr.metalness;
        if (typeof pbr.roughness === 'number') m.roughness = pbr.roughness;
        if (typeof pbr.clearcoat === 'number') m.clearcoat = pbr.clearcoat;
        if (typeof pbr.clearcoatRoughness === 'number') m.clearcoatRoughness = pbr.clearcoatRoughness;
        if (typeof pbr.opacity === 'number') {
          m.opacity = pbr.opacity;
          m.transparent = Boolean(pbr.transparent || pbr.opacity < 0.999);
          m.depthWrite = m.opacity > 0.85;
        } else if (typeof pbr.transparent === 'boolean') {
          m.transparent = pbr.transparent;
          m.opacity = pbr.transparent ? 0.75 : 1.0;
          m.depthWrite = !pbr.transparent;
        }
        attachTriplanarMicroSurface(m, pbr.microSurface || matInfo.microSurface || null);
        m.needsUpdate = true;
      });

      if (b.mesh.userData) {
        b.mesh.userData.hasCustomMaterial = true;
      }
      b.materialPreset = matInfo.name;
      b.materialDensity = matInfo.density;
      if (pbr.color) {
        b.customColor = pbr.color;
      }
      if (typeof updateTreeItemState === 'function') {
        updateTreeItemState(b.id);
      } else if (typeof window !== 'undefined' && typeof window.updateTreeItemState === 'function') {
        window.updateTreeItemState(b.id);
      }
      if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
        window.requestRender();
      }
      return true;
    }

    function applyMaterialVisualsToSelection(matInfo) {
      const bodies = (typeof window !== 'undefined' && Array.isArray(window.modelBodies)) ? window.modelBodies : (typeof modelBodies !== 'undefined' && Array.isArray(modelBodies) ? modelBodies : []);
      if (!bodies || bodies.length === 0) return;
      const targetBodyId = (typeof selectedBodyForProps !== 'undefined') ? selectedBodyForProps : -1;
      if (targetBodyId >= 0) {
        applyMaterialVisualsToBody(targetBodyId, matInfo);
      } else {
        bodies.forEach(b => applyMaterialVisualsToBody(b, matInfo));
      }
    }

    function formatWeightValue(grams) {
      if (currentUnit === 'mm') {
        return grams >= 1000 ? `${(grams / 1000).toFixed(3)} kg` : `${grams.toFixed(1)} g`;
      } else {
        const lb = grams * 0.00220462;
        return lb < 1.0 ? `${(lb * 16).toFixed(2)} oz` : `${lb.toFixed(2)} lb`;
      }
    }

    function formatDensityValue(gPerCm3) {
      if (currentUnit === 'mm') {
        return `${gPerCm3.toFixed(2)} g/cm³`;
      } else {
        const lbPerCuIn = gPerCm3 * 0.036127;
        return `${lbPerCuIn.toFixed(3)} lb/in³`;
      }
    }

    function renderMaterialsUI(volCm3) {
      initMaterialsSystem();

      const activeMat = getSelectedMaterial();
      const bannerName = document.getElementById('active-mat-name');
      const bannerDens = document.getElementById('active-mat-density');
      const bannerWeight = document.getElementById('active-mat-weight');

      if (activeMat && bannerName && bannerDens && bannerWeight) {
        bannerName.innerText = activeMat.name;
        bannerDens.innerText = formatDensityValue(activeMat.density);
        const isStl = (typeof window.activeCadFormat !== 'undefined' && window.activeCadFormat === 'STL');
        const infillFactor = isStl ? (currentInfillPercent / 100.0) : 1.0;
        const massG = volCm3 * infillFactor * activeMat.density;
        bannerWeight.innerText = formatWeightValue(massG);
      }

      const searchInput = document.getElementById('mat-search');
      const term = (searchInput ? searchInput.value : '').toLowerCase().trim();
      const listEl = document.getElementById('mat-list');
      if (!listEl) return;

      const all = getAllMaterials();
      const filtered = all.filter(m => 
        m.name.toLowerCase().includes(term) || 
        (m.std && m.std.toLowerCase().includes(term)) || 
        (m.category && m.category.toLowerCase().includes(term))
      );

      const esc = typeof window.escapeHtml === 'function'
        ? window.escapeHtml
        : (s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));

      if (!listEl.dataset.boundMatClick) {
        listEl.dataset.boundMatClick = '1';
        listEl.addEventListener('click', (e) => {
          const delBtn = e.target.closest('.btn-mat-del');
          if (delBtn && delBtn.dataset.matId) {
            e.stopPropagation();
            deleteCustomMaterial(delBtn.dataset.matId, e);
            return;
          }
          const item = e.target.closest('.mat-item');
          if (item && item.dataset.matId) {
            selectMaterial(item.dataset.matId);
          }
        });
      }

      let html = '';
      filtered.forEach(m => {
        const massG = volCm3 * m.density;
        const wtStr = formatWeightValue(massG);
        const isActive = (m.id === selectedMaterialId);
        const safeId = esc(m.id);
        const safeName = esc(m.name);
        const safeStd = esc(m.std);
        const customBadge = m.isCustom ? '<span class="mat-tag-custom">Custom</span>' : '';
        const delBtn = m.isCustom ? `<button class="btn-mat-del" data-mat-id="${safeId}" title="Delete Custom Material">✕</button>` : '';

        html += `
          <div class="mat-item ${isActive ? 'active' : ''}" data-mat-id="${safeId}">
            <div class="mat-item-info">
              <div class="mat-item-name">${safeName} ${customBadge}</div>
              <div class="mat-item-std">${safeStd} &bull; ${formatDensityValue(m.density)}</div>
            </div>
            <div class="mat-item-right">
              <div class="mat-item-weight">${wtStr}</div>
              ${delBtn}
            </div>
          </div>
        `;
      });

      if (filtered.length === 0) {
        html = '<div style="color:#64748b; font-size:11px; text-align:center; padding:12px;">No matching materials found</div>';
      }

      listEl.innerHTML = html;
    }

    function selectMaterial(id) {
      const matched = findMaterialByIdOrName(id);
      selectedMaterialId = matched ? matched.id : id;
      safeStorageSetItem('stepviewer_selected_material', selectedMaterialId);
      const activeMat = getSelectedMaterial();
      if (matched) {
        applyMaterialVisualsToSelection(activeMat);
      }
      if (modelPhysicalProps) {
        const volMm3 = (selectedBodyForProps >= 0 && window.modelBodies)
          ? ((window.modelBodies.find(b => b.id === selectedBodyForProps)?.data?.volumeMm3) || modelPhysicalProps.volumeMm3 || 0)
          : (modelPhysicalProps.volumeMm3 || 0);
        const volCm3 = volMm3 / 1000.0;
        renderMaterialsUI(volCm3);
        updatePrintEstimator(volMm3);
      }
    }
    window.selectMaterial = selectMaterial;
    window.applyMaterialVisualsToBody = applyMaterialVisualsToBody;

    function deleteCustomMaterial(id, e) {
      if (e) e.stopPropagation();
      customMaterials = customMaterials.filter(m => m.id !== id);
      safeStorageSetItem('stepviewer_custom_materials', JSON.stringify(customMaterials));
      if (selectedMaterialId === id) {
        selectedMaterialId = 'al_6061';
      }
      if (modelPhysicalProps) {
        const volMm3 = (selectedBodyForProps >= 0 && window.modelBodies)
          ? ((window.modelBodies.find(b => b.id === selectedBodyForProps)?.data?.volumeMm3) || modelPhysicalProps.volumeMm3 || 0)
          : (modelPhysicalProps.volumeMm3 || 0);
        const volCm3 = volMm3 / 1000.0;
        renderMaterialsUI(volCm3);
        updatePrintEstimator(volMm3);
      }
    }
    window.deleteCustomMaterial = deleteCustomMaterial;

    function updatePhysicalPropertiesCard() {
      if (!modelPhysicalProps) return;
      const volEl = document.getElementById('prop-vol');
      const areaEl = document.getElementById('prop-area');
      const bboxEl = document.getElementById('prop-bbox');

      let volMm3 = modelPhysicalProps.volumeMm3 || 0;
      let areaMm2 = modelPhysicalProps.areaMm2 || 0;
      let bb = modelPhysicalProps.bbox || { x: 0, y: 0, z: 0 };

      if (selectedBodyForProps >= 0) {
        const targetBody = modelBodies.find(b => b.id === selectedBodyForProps);
        if (targetBody && targetBody.data) {
          volMm3 = targetBody.data.volumeMm3 || 0;
          areaMm2 = targetBody.data.areaMm2 || 0;
          if (targetBody.data.bbox && targetBody.data.bbox.size) {
            bb = { x: targetBody.data.bbox.size[0], y: targetBody.data.bbox.size[1], z: targetBody.data.bbox.size[2] };
          }
        }
      }

      const volCm3 = volMm3 / 1000.0;
      const areaCm2 = areaMm2 / 100.0;

      if (currentUnit === 'mm') {
        if (volEl) volEl.innerText = `${volCm3.toFixed(2)} cm³ (${Math.round(volMm3).toLocaleString()} mm³)`;
        if (areaEl) areaEl.innerText = `${areaCm2.toFixed(1)} cm² (${Math.round(areaMm2).toLocaleString()} mm²)`;
        if (bboxEl) bboxEl.innerText = `${bb.x.toFixed(1)} × ${bb.y.toFixed(1)} × ${bb.z.toFixed(1)} mm`;
      } else {
        const inX = bb.x / 25.4;
        const inY = bb.y / 25.4;
        const inZ = bb.z / 25.4;
        const volCuIn = volMm3 / 16387.064;
        const areaSqIn = areaMm2 / 645.16;

        if (volEl) volEl.innerText = `${volCuIn.toFixed(2)} in³`;
        if (areaEl) areaEl.innerText = `${areaSqIn.toFixed(2)} in²`;
        if (bboxEl) bboxEl.innerText = `${inX.toFixed(2)} × ${inY.toFixed(2)} × ${inZ.toFixed(2)} in`;
      }

      renderMaterialsUI(volCm3);
      updatePrintEstimator(volMm3);
    }

    function togglePropsModal(enable) {
      if (window.WorkbenchUI && typeof window.WorkbenchUI.toggleDrawer === 'function') {
        if (enable === true) {
          window.WorkbenchUI.openDrawer('mass');
        } else if (enable === false) {
          if (window.WorkbenchUI.getActiveTab?.() === 'mass') {
            window.WorkbenchUI.closeDrawer();
          }
        } else {
          window.WorkbenchUI.toggleDrawer('mass');
        }
        return;
      }
      isPropsActive = (enable !== undefined) ? enable : !isPropsActive;
      const card = document.getElementById('props-card');
      const btn = document.getElementById('btn-props');
      if (isPropsActive) {
        if (card) card.style.display = 'flex';
        if (btn) btn.classList.add('active');
        updatePhysicalPropertiesCard();
      } else {
        if (card) card.style.display = 'none';
        if (btn) btn.classList.remove('active');
      }
    }

    // =============================================================

// Materials & Physical Properties Event Listeners
function setupMaterialsListeners() {
      // Note: #btn-measure toolbar click is managed centrally by WorkbenchUI

      const btnClearMeasure = document.getElementById('btn-clear-measure');
      if (btnClearMeasure) {
        btnClearMeasure.addEventListener('click', () => {
          if (typeof window.clearActiveMeasurement === 'function') {
            window.clearActiveMeasurement(true);
          } else if (typeof clearMeasurement === 'function') {
            clearMeasurement(false);
          }
        });
      }

      const btnCopyMeasure = document.getElementById('btn-copy-measure');
      if (btnCopyMeasure) {
        btnCopyMeasure.addEventListener('click', () => {
          if (!currentMeasuredValue) return;
          navigator.clipboard.writeText(currentMeasuredValue).then(() => {
            const copySpan = document.getElementById('copy-text');
            if (copySpan) {
              const orig = copySpan.innerText;
              copySpan.innerText = 'Copied! ✓';
              btnCopyMeasure.style.color = '#38bdf8';
              setTimeout(() => {
                copySpan.innerText = orig;
                btnCopyMeasure.style.color = '';
              }, 1500);
            }
          }).catch(err => {
            console.warn('Clipboard write failed:', err);
          });
        });
      }

      // Physical Properties Modal Close
      // Note: #btn-props toolbar click is managed centrally by WorkbenchUI
      const btnCloseProps = document.getElementById('btn-close-props');
      if (btnCloseProps) {
        btnCloseProps.addEventListener('click', () => {
          if (window.WorkbenchUI?.closeDrawer) window.WorkbenchUI.closeDrawer();
          else togglePropsModal(false);
        });
      }

      // Units Toggle (mm / in)
      const btnUnits = document.getElementById('btn-units');
      if (btnUnits) {
        btnUnits.addEventListener('click', () => toggleUnits());
      }

      // CAD Assembly Tree Controls
      // Note: #btn-tree toolbar click is managed centrally by WorkbenchUI
      const btnCloseTree = document.getElementById('btn-close-tree');
      if (btnCloseTree) {
        btnCloseTree.addEventListener('click', () => {
          if (window.WorkbenchUI?.closeDrawer) window.WorkbenchUI.closeDrawer();
          else toggleTreePanel(false);
        });
      }
      const btnTreeShowAll = document.getElementById('btn-tree-showall');
      if (btnTreeShowAll) {
        btnTreeShowAll.addEventListener('click', () => {
          modelBodies.forEach(b => setBodyVisibility(b.id, true));
        });
      }
      const btnTreeSolidAll = document.getElementById('btn-tree-solidall');
      if (btnTreeSolidAll) {
        btnTreeSolidAll.addEventListener('click', () => {
          modelBodies.forEach(b => setBodyGhostMode(b.id, false));
        });
      }
      const btnTreeResetIso = document.getElementById('btn-tree-resetiso');
      if (btnTreeResetIso) {
        btnTreeResetIso.addEventListener('click', () => {
          resetBodyIsolation();
        });
      }
      const btnExitIso = document.getElementById('btn-exit-isolate');
      if (btnExitIso) {
        btnExitIso.addEventListener('click', () => {
          resetBodyIsolation();
        });
      }
      const btnTreeAutoColor = document.getElementById('btn-tree-autocolor');
      if (btnTreeAutoColor) {
        btnTreeAutoColor.addEventListener('click', () => {
          autoColorizeAssembly();
        });
      }

      // Infill Slider and Preset Listeners (Milestone 4)
      const infillSlider = document.getElementById('infill-slider');
      if (infillSlider) {
        const handleInfillInput = (e) => {
          const val = parseFloat(e && e.target ? e.target.value : infillSlider.value);
          setInfill(val);
        };
        infillSlider.addEventListener('input', handleInfillInput);
        infillSlider.addEventListener('change', handleInfillInput);
      }

      const presetBtns = document.querySelectorAll('.btn-preset-infill');
      if (presetBtns) {
        presetBtns.forEach(btn => {
          btn.addEventListener('click', () => {
            const p = parseFloat(btn.getAttribute('data-infill'));
            if (!isNaN(p)) {
              setInfill(p);
            }
          });
        });
      }

      // =============================================================
}

// Window exports
window.formatDim = formatDim;
window.formatArea = formatArea;

function formatVol(volMm3) {
  if (currentUnit === 'in') {
    const volIn3 = (volMm3 || 0) / 16387.064;
    return `${volIn3.toFixed(3)} in³`;
  }
  const volCm3 = (volMm3 || 0) / 1000.0;
  return `${volCm3.toFixed(2)} cm³`;
}

function formatMass(massKg) {
  if (currentUnit === 'in') {
    const massLb = (massKg || 0) * 2.20462;
    return `${massLb.toFixed(2)} lb`;
  }
  return (massKg || 0) >= 1 ? `${(massKg || 0).toFixed(2)} kg` : `${((massKg || 0) * 1000).toFixed(1)} g`;
}

window.formatVol = formatVol;
window.formatMass = formatMass;
window.toggleUnits = toggleUnits;
window.togglePropsCard = togglePropsModal;
window.togglePropsModal = togglePropsModal;
window.updatePhysicalPropertiesCard = updatePhysicalPropertiesCard;
window.updateActiveMaterialSummary = updatePhysicalPropertiesCard;
window.recalculateAllMassProperties = updatePhysicalPropertiesCard;
window.setupMaterialsListeners = setupMaterialsListeners;
window.clampInfill = clampInfill;
window.setInfill = setInfill;
window.getInfill = getInfill;
window.getPrintMetrics = getPrintMetrics;

// Public Materials Engine API
window.MaterialsEngine = {
  getTotalMassKg: function() {
    if (!window.modelPhysicalProps) return 0;
    const volMm3 = window.modelPhysicalProps.volumeMm3 || 0;
    const volCm3 = volMm3 / 1000.0;
    const activeMat = (typeof getSelectedMaterial === 'function') ? getSelectedMaterial() : { density: 2.70 };
    const density = activeMat ? activeMat.density : 2.70;
    const isStl = (typeof window.activeCadFormat !== 'undefined' && window.activeCadFormat === 'STL');
    const infillFactor = isStl ? (currentInfillPercent / 100.0) : 1.0;
    return (volCm3 * infillFactor * density) / 1000.0;
  },
  getSelectedMaterialName: function() {
    const mat = (typeof getSelectedMaterial === 'function') ? getSelectedMaterial() : null;
    return mat ? mat.name : 'Structural Alloy / As-Machined';
  },
  getSelectedMaterial: function() {
    return (typeof getSelectedMaterial === 'function') ? getSelectedMaterial() : null;
  },
  getAllMaterials: function() {
    return (typeof getAllMaterials === 'function') ? getAllMaterials() : standardMaterials;
  },
  findMaterial: findMaterialByIdOrName,
  applyMaterialVisualsToBody: applyMaterialVisualsToBody,
  selectMaterial: selectMaterial,
  setInfill: setInfill,
  getInfill: getInfill,
  getPrintMetrics: getPrintMetrics,
  clampInfill: clampInfill,
  getTriplanarMicroSurfaceMaps: getTriplanarMicroSurfaceMaps,
  attachTriplanarMicroSurface: attachTriplanarMicroSurface,
  disposeTriplanarMicroSurfaceCache: disposeTriplanarMicroSurfaceCache,
  TRIPLANAR_SURFACE_TYPES: Object.freeze(Object.keys(TRIPLANAR_SURFACE_CONFIG))
};
