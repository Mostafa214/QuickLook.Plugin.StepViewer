# ADR 0010: ES Modules, esbuild Bundling, TypeScript `checkJs`, and Three.js r187 Architecture

## Status
Accepted

## Context
Through STP-Quicklook v3.1, the web viewer (`Assets/viewer.html`, `Assets/js/*.js`, and `Assets/*Worker.js`) relied on:
1. **Vendored Legacy Scripts & Global Namespace Pollution:** Three.js r128 (`three.min.js`), `OrbitControls.js`, and 22 classic `<script>` IIFEs communicating via `window.*` globals. Classic scripts could not tree-shake unused Three.js subsystems, could not share modules cleanly between the main thread and Web Workers, and required manual `<script>` load-order management.
2. **Duplicated Core Logic & Divergent Bug Fixes:** Spatial vertex welding, XML parsing, XML/HTML/CSV sanitization, multi-unit formatting, and blueprint HLR logic were copy-pasted across main-thread modules and workers (`Assets/js/blueprintSvgEngine.js` vs `Assets/blueprintWorker.js`, `Assets/js/solidworksLoader.js` vs `Assets/meshWorker.js`, `Assets/js/cadState.js` vs `Assets/js/viewerApp.js`). This caused recurring drift:
   - Multi-unit `cm` / `m` mass and density calculations falling back to imperial units in legacy code paths.
   - 32-bit bitwise (`| 0`) coordinate truncation in vertex welding breaking meshes located beyond ~214 m from the origin.
   - Stray `/` characters inside malformed XML opening tags causing infinite loops in `solidworksLoader.js` and `meshWorker.js`.
   - ISO 128-30 First-Angle blueprint projection symbol drawn as a 3-vertex triangle instead of a 4-vertex truncated-cone trapezoid, local-space vs world-space BVH ray distance comparisons in HLR, grazing-face `continue` skipping real occluders behind a grazing face on the same body, missing section-plane clipping in blueprint projection, and hardcoded `REV 3.0` title blocks.
3. **No Static Type Verification:** Refactors across 20+ JS files had no compile-time check for broken imports, mismatched argument counts, or missing properties.

## Decision

### 1. Native NPM Dependency Management & Three.js r187
- Introduce root `package.json` (`"type": "module"`, version `4.0.0`) with pinned production dependencies:
  - `three@0.187.0`
  - `three-mesh-bvh@0.10.0`
  - `fflate`
- Pin build and type-checking devDependencies:
  - `esbuild@0.28.2`
  - `typescript@7.0.2`
- Ignore `node_modules/` in `.gitignore`.

### 2. Zero-Runtime-Overhead Static Checking (`tsc --noEmit` + `checkJs`)
- Add `tsconfig.json` targeting `ES2022` / `ESNext` with `"moduleResolution": "bundler"`, `"allowJs": true`, `"checkJs": true`, `"noEmit": true`, and pragmatic strictness (`"strict": false`, `"noImplicitAny": false`, `"strictNullChecks": false`).
- All new v4 web modules under `src/web/**/*.js` use standard ES Module imports/exports with JSDoc type annotations verified via `npm run check`.

### 3. Fast ESM Bundling Pipeline (`scripts/build-web.mjs`)
- Use `esbuild` to bundle `src/web/main.js` into `Assets/dist/app.bundle.js` (`format: 'esm'`, `splitting: true`, `outdir: 'Assets/dist'`, sourcemaps in development, minification in production) and bundle any worker entry points in `src/web/workers/*.js` into `Assets/dist/workers/`.
- During incremental migration (Waves 0–2, before `src/web/main.js` exists), `scripts/build-web.mjs` verifies and bundles `src/web/core/index.js` so `npm run build` always validates the ESM dependency graph end-to-end while legacy `Assets/js/*` remains untouched and all 364 C# + legacy Node tests remain green.

### 4. Five Shared Pure-JS Core Modules (`src/web/core/`)
Establish a single source of truth shared by both main-thread engines and Web Workers:
- **`src/web/core/cadStore.js`**: Canonical `APP_CURRENT_VERSION = 'v4.0.0'`, `SUPPORTED_UNITS`, `UNIT_META` (preserving `#F97316` Engineering Orange for `mm`), `convertFromMm`, `convertToMm`, `formatLength`, `formatArea`, `formatVolume`, `formatMass`, `formatDensity`, `getUnitMeta`, `createCadStore()`, and singleton `cadStore` (`get`, `set`, `patch`, `on`, `off`, `once`, `emit`, `resetForNewModel`). Strictly separates metric (`mm`, `cm`, `m` -> `g`/`kg`, `g/cm³`) from imperial (`in`, `ft` -> `oz`/`lb`, `lb/in³`).
- **`src/web/core/meshTopology.js`**: Zero-allocation `Float64`/`Int32` spatial vertex welder (`weldMeshVertices`) using full-precision `Float64` equality keys (eliminating 32-bit `| 0` overflow for coordinates >214 m), collision-free undirected edge hash table (`buildEdgeTable`), exact topology analyzer (`analyzeMeshTopology` computing `openBoundaryEdgeCount`, `nonManifoldEdgeCount`, `isWatertight`, `isManifold`, `areaMm2`, `volumeMm3`, `bbox`), and `flipGeometryWinding(geometry)`.
- **`src/web/core/xmlParser.js`**: Finite-state XML parser (`parseXml`, `findChild`, `findChildren`, `decodeXmlEntities`) with guaranteed monotonic cursor advance on stray `/` and malformed tags, eliminating infinite-loop DoS vectors.
- **`src/web/core/sanitize.js`**: Unified `escapeHtml`, `escapeXml` (stripping illegal XML 1.0 control characters), `sanitizeFilename`, and `neutralizeCsvCell` (RFC 4180 quoting + OWASP formula-injection neutralization).
- **`src/web/core/blueprintCore.js`**: Shared Three.js r187 + `three-mesh-bvh` HLR and ISO 5457 / ISO 128-30 / ASME Y14.3 SVG blueprint generator featuring:
  1. Exact ISO 128-30 First-Angle truncated-cone trapezoid symbol (wide left, narrow right facing concentric circles).
  2. World-space BVH ray distance comparison and multi-hit ray continuation past grazing or clipped faces on the same body.
  3. Active section-plane edge clipping and occlusion exclusion.
  4. Dynamic `v4.0` title-block version derived from `APP_CURRENT_VERSION`.

### 5. Unified Deterministic Node Test Runner (`scripts/run-all-node-tests.mjs`)
- Provide `npm test` (`node scripts/run-all-node-tests.mjs`) to run every deterministic non-Playwright Node test suite in `tests/` (including `tests/test_v4_core_modules.js`) with pass/fail summary reporting and non-zero exit on any failure.

## Consequences
### Positive
- Eliminates copy-paste divergence between main-thread engines and Web Workers.
- Enables modern Three.js r187 rendering features, tree-shaking, and code splitting via `esbuild`.
- Catches broken imports, undefined identifiers, and signature mismatches statically via `tsc --noEmit` without requiring a TypeScript transpilation step.
- Keeps legacy `Assets/js/*` and all existing C# / Node tests 100% operational throughout the multi-wave v4.0.0 migration.

### Negative
- Introduces a Node.js + `npm` build step for web bundle generation (`npm run build`) prior to packaging `.qlplugin` releases.
- While root `package.json` sets `"type": "module"`, legacy CommonJS files in `tests/` and `Assets/` require explicit module-type boundaries until migrated in later waves.
