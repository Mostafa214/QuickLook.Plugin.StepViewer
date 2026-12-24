# Changelog

All notable changes to **QuickLook.Plugin.StepViewer** are documented in this file.

## [4.6.7] - 2026-12-25

### SolidWorks Coarse Slot/Arc Recovery, Assembly Feature Deduplication, Capture Safe Auto-Frame & Active-Chip UI Polish
- **Coarse SolidWorks Slot, Hole & Arc Extraction (`meshFeatureDetector.js`, `arcFeatureFitter.js`, `solidworksLoader.js`, `modelCache.js`, `main.js`):**
  - Reordered planar-first and curved smooth-patch segmentation ahead of crease loop/arc extraction, growing coarse curved CAD walls up to `42°` per facet (`5-7` facets per `180°` semicircle) and suppressing interior curved tessellation creases so curved rims emit clean Taubin `arc` features instead of shattered micro-lines with false midpoints.
  - Added `FEATURE_SCHEMA_VERSION = 2` validation on `QuickLook_ModelCache_v8` so legacy cached models from pre-v4.6.6 versions automatically re-parse with modern analytic arcs and angular sweeps, and preserved planar `chamfer` metadata during `mergeAnalyticAndPaintedFaces()`.
- **Assembly Feature Accuracy & Duplicate Elimination (`detectedFeaturesCatalog.js`, `assemblyTree.js`, `rendererCore.js`):**
  - Enforced strict `isFullCircle` (`arcSpanDeg >= 300°`) filtering across both `detectedFeaturesCatalog.js` and `assemblyTree.js`, routing partial concave/convex fillets cleanly to `Fillets & Rounds` instead of false `Hole`/`Cylinder` rows.
  - Fixed `bodyId` / `bodyIndex` ownership propagation on `modelEdgeFeatures` and added spatial 3D-coincident deduplication across overlapping assembly bodies (collapsing identical co-located holes/slots/fillets/chamfers/spheres while keeping stacked coaxial holes on separate plates distinct).
- **Capture `Safe Auto-Frame` 1:1 Aspect Parity, CATIA Pan & Clean Tool Lifecycle (`captureStudioEngine.js`, `cadOrbitController.js`, `workbenchUiEngine.js`, `measureEngine.js`):**
  - Fixed `autoFrameModel()` so live Orthographic and Perspective cameras strictly preserve the physical `<canvas>` aspect ratio while framing inside the unobstructed safe zone above the ISO 7200 footer (zero horizontal stretch or distortion).
  - Added CATIA-style `Ctrl + Middle-Drag` pan gesture in `CadOrbitController` (plain `Middle-Drag` remains rotate; right-click remains idle).
  - Reset transient inspection tools (`Measure`, `Section`, `Analysis`, `Explode`) cleanly on every new file load while keeping user preferences intact, and kept docked Inspector tab panels (`#measure-card`, `#section-panel`, `#analysis-panel`) mounted and visible when dismissing tools via `#active-tools-strip` chips, `Reset All`, `Esc`, or shortcuts.
- **Verification:** `0` TypeScript errors (`tsc --noEmit`), `59/59` Node.js suites (incl. `test_v466_hotfix_regressions.js` and `test_version_sync.js`), `555/555` C# xUnit tests (`net48`), Release build (`0` warnings), and `4.75 MB` production `.qlplugin` + SHA-256 sidecar verified.

## [4.6.6] - 2026-12-24

### RealView v4 Optical Reflector, Two-Layer Touchpad, Unified RealView, SolidWorks Tree & Smart Measure v3
- **RealView v4 Optical Reflector, Contact AO & Branchless GTAO (`reflector.js`, `realViewEngine.js`, `ssaoPipeline.js`, `rendererCore.js`):**
  - Upgraded floor reflections with a `DepthTexture`-driven 3-tier Dual-Kawase blur pyramid, Schlick Fresnel (`uFresnelF0`, capped alpha `0.78`), baked `512x512` Contact AO, `PMREMGenerator.fromScene` lightbox lighting, smart metallic/dielectric HSL tuning, `PCFShadowMap`, and `edgeMesh` reflection suppression (`showroom` glossy semi-mirror; 4 other presets satin).
  - Eliminated ANGLE/D3D11 HLSL `X3595` shader warnings across all 5 presets x Ortho/Persp x SSAO ON/OFF by making `SSAO_OCCLUSION_FRAGMENT_SHADER` and `SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER` uniform-control-flow without early `continue`/`return` before `texture2D` taps.
- **Two-Layer Touchpad Orbit/Pinch & Shortcut Activation (`cadOrbitController.js`, `workbenchUiEngine.js`, `Assets/viewer.html`):**
  - Added Layer 1 (`Alt`/`Shift`+Left-Drag rotate + `ctrlKey` pinch zoom always enabled, preserving Mouse mode) and Layer 2 (`Mouse | Trackpad` mode selector in the `View` popover for 2-finger rotate, `Shift`+2-finger pan, and pinch zoom).
  - Unified `#btn-realview` with a master `ON/OFF` toggle (`Shift`/`Right-Click` quick toggle) and updated `KeyM`/`KeyS` shortcuts to open the drawer tab AND activate the tool immediately while keeping tab clicks passive.
- **Authentic SolidWorks FeatureManager Tree & Smart Feature Extraction (`solidworksFeatureTree.js`, `assemblyTree.js`, `arcFeatureFitter.js`, `meshFeatureDetector.js`, `stepWorker.js`):**
  - Rendered hierarchical SolidWorks FeatureManager Design Trees in `Info` (`Planes`, `Origin`, absorbed nested sketches with connector lines, suppressed badges, expandable `Mates` folder, filter, and Expand/Collapse toolbar) across both Dark and Light themes.
  - Added shared `arcFeatureFitter.js` (`Taubin` 2D/3D circle fitting, mixed-loop straight+arc decomposition, Law-of-Sines `detectPlanarChamfers`) wired into both `meshFeatureDetector.js` and `stepWorker.js` for open arcs, slot ends, chamfers, cones, and spheres.
- **`MeasureEngine v3` Complete Smart CAD Matrix & Snap Filter (`measureEngine.js`, `Assets/viewer.html`, `Assets/css/viewer.css`, `workbenchUiEngine.js`):**
  - Added 1-click & 2-click CAD metrology for Fillets, Slot End Arcs (Pitch, Overall Length, Slot Width, Min Inner Gap), Planar Chamfers (`C x 45°` & asymmetric `d1 x d2`), Conical Countersinks/Tapers, Spheres, Edge+Face angle/min/max, Hole/Arc+Face center/min/max, `Shift+Click` cumulative Multi-Edge/Arc Chain Length (with closed loop detection), and unit-reactive canonical pins (`mm`/`cm`/`in`).
  - Added `Snap Filter` segmented pills (`Auto | Pt | Edge | Face`) with explicit button wiring and `5.5px` narrow-feature yield in `Auto` mode so small chamfers/fillets are selected effortlessly without fighting straight-edge magnets.
- **Interactive 3D Reference Geometry, Capture Safe-Zone Auto-Fit & Updater Marker (`referenceGeometryEngine.js`, `captureStudioEngine.js`, `PluginUpdateService.cs`):**
  - Added universal interactive 3D `Front / Top / Right` planes and `Origin (0, 0, 0)` with hover preview, persistent pinning, `Normal To`, `Section Here`, and `Hide` quick actions across SolidWorks, STEP, IGES, and STL (`#ref-plane-action-bar` and `REFERENCE PLANES` row in `#view-controls-popover`, plus `Reference Geometry` card inside non-SW `Info` tab).
  - Upgraded `autoFrameModel()` to 8-corner projected OBB fitting strictly inside the unobstructed region above `#capture-strip-guide` (`ISO 7200 FOOTER SAFE ZONE`) with 1:1 WYSIWYG export parity (`Safe Auto-Frame` button) and added `WebView2_Profile` marker hardening in `PluginUpdateService.cs`.
- **Unified Analytic `Features` Catalog & Divided SolidWorks Tree (`detectedFeaturesCatalog.js`, `assemblyTree.js`, `workbenchUiEngine.js`, `formatProfile.js`, `Assets/viewer.html`, `Assets/css/viewer.css`):**
  - Upgraded the `Holes` sub-tab to **`Features`** (preserving legacy `#btn-tree-tab-holes` / `#tree-holes-content` IDs and `×N` / `-0.0` contracts) powered by `buildDetectedFeaturesCatalog()` across all 5 categories: Holes & Cylinders, Slots, Fillets & Rounds, Chamfers & Countersinks, and Spheres with 3D hover/click highlight overlays and unit reactivity.
  - Added hairline `.sw-tree-divider` zone separation in the SolidWorks FeatureManager Design Tree, clickable `Material` jumping to `Mass`, honest category-linked history cues (`N detected` on active `Fillet`/`Chamfer`/`Hole Wizard`/cut `Slot` rows while `Sketch`/`Suppressed` remain read-only), and dynamic top clearance on `#active-tools-strip` and `#ref-plane-action-bar` below multi-line `#info-badge` headers.
- **Verification:** `0` TypeScript errors (`tsc --noEmit`), `58/58` Node.js suites (incl. 7 `test_v466_*` suites and `test_version_sync.js`), `555/555` C# xUnit tests (`net48`), Release build (`0` warnings), live WebGL2 GPU QA (`gl.getError() === 0`, refreshed `docs/images/v466_*` media), and `.qlplugin` packaging verified with SHA-256 sidecar.

## [4.6.5] - 2026-12-23

### Unified MaterialPipeline, Angular-Sweep Feature Classifier, Format-Aware UI & Host Synergy
- **6-Layer `MaterialPipeline` (`src/web/render/materialPipeline.js`):**
  - Replaced ad-hoc shared material mutations with deterministic layer priority (`L0 CAD Native -> L1 Appearance/Mass -> L2 RealView PBR -> L3 Ghost -> L4 DisplayMode -> L5 Analysis Heatmap`), eliminating stuck Zebra/Draft states, black/disposed meshes, and color-reset `TypeError` crashes.
  - Added `resolveExportMaterial()` emitting clean `L0+L1` materials for `.GLB` export regardless of active display/analysis overlays.
- **True `>= 300°` Feature Classifier & Format-Aware UI (`stepWorker.js`, `meshFeatureDetector.js`, `formatProfile.js`):**
  - Enforced angular-sweep filtering (`arcSpanDeg >= 300°`, `isFullCircle === true`) for Holes & Cylinders so partial-arc fillets, notches, and `< 12`-sided polygons are rejected, and derived `isHole` from inward vs outward cylindrical wall normals.
  - Adapted inspector tabs and controls by format and body count (`solidworks`, `brep`, `mesh_print`, `pbr_web`), surfacing Mesh Health and Source Unit Scale for meshes and hiding irrelevant assembly controls (`Explode`, `BOM`) on single-body parts.
- **Local-Clip + 4-Bit Stencil `SectionEngine v2`, Helper Isolation & Render Sync (`sectionEngine.js`, `reflector.js`, `ssaoPipeline.js`, `displayModes.js`):**
  - Replaced global `renderer.clippingPlanes` with in-place local `material.clippingPlanes` so floor, grid, shadow, and measurement lines are never sliced by section cuts; isolated gizmos/overlays via `userData.isViewportHelper = true`.
  - Switched Quarter-Cut capping to 4-bit stencil bitmasks (`0x0F` / `0xF0`), unified GTAO behind one synced RealView toggle, and removed hatched planar reflection artifacts.
- **Measure v2, WallThickness v2, Non-Destructive Mass & Realistic FDM/SLA (`measureEngine.js`, `wallThicknessEngine.js`, `cadAnalysisEngine.js`, `materialsEngine.js`):**
  - Stopped tab-click auto-activation for Measure/Section; added B-Rep arc distinction, hidden/ghost snap guards, point thickness probing, clean dismissible pins, and async zero-red-band Wall Thickness DFM heatmaps.
  - Unified all mass/CoM/BOM calculations in `computeAssemblyMassSummary()`, defaulted material selection to non-destructive mode (`applyMaterialColorTo3D = false`) with explicit color toggle and native reset, added custom material create/delete, and upgraded shell-aware FDM Filament / SLA Resin calculators.
- **Clean Portal Workbench, `ActiveStateRegistry`, Unified Blueprint 4-View & C# Host Synergy:**
  - Mounted `#view-controls-popover`, `#unit-menu-popover`, and `#realview-studio-popover` as direct `<body>` portals cleanly above `#inspector-drawer` across `1024x768`, `800x600`, and `1440x900`.
  - Added clickable/dismissible `#active-tools-strip` chips, strict 10-step single-layer `Esc` unwinding, modal shortcut locking, shared `BrandingStore`, merged `3D Shaded Sheet 4-View` inside 2D Blueprint Studio, and streamlined Capture/Turntable/GLB controls.
  - Extended C# host `InputFocusStateMessage` (`captureSpace`, `captureArrows`) so native QuickLook keys never hijack focused controls or open modals, and forwarded sanitized `stepMetadata` header fields on `LoadModelCommand`.
- **Verification:** `0` TypeScript errors, `51/51` Node.js suites (incl. 9 `test_v465_*` suites and `test_version_sync.js`), `555/555` C# xUnit tests (`net48`, incl. `V465HostSynergyTests`), Release build (`0` warnings), and `.qlplugin` packaging (`4.7 MB`).

## [4.5.1] - 2026-12-14

### Zero-Overlap ISO 7200 Sheets, Turntable Video HUD & Capture Studio Alignment
- **Zero-Overlap ISO 7200 / ISO 128-30 / ASME Y14.3 Sheets (`src/web/ui/captureOverlays.js`):**
  - Replaced legacy corner HUD overlays with deterministic zero-overlap grid geometry (`computeSheetLayoutSpec`), `architectural_strip` docked bottom footer, `floating_card`, and `clean_studio` sheet modes across `light_paper`, `dark_studio`, and `match` sheet themes.
  - Added 3 HUD scale tiers (`compact`, `standard`, `large`), calibrated scale bars inside the `TOP` view margin, ISO 128-30 1st-angle (`ISO-E`) vs ASME Y14.3 3rd-angle (`ASME-A`) projection symbols, luminance-aware logo backing pills (`detectDarkLogoNeedsLightBacking`), Col 3 clip-and-wrap protection for long multi-material designations, and smart unit mass formatting (`formatSmartMassDisplay`).
- **4-Up Orthographic Alignment, Safe-Zone Framing & Capture UI (`src/web/ui/captureStudioEngine.js`, `Assets/viewer.html`, `Assets/css/viewer.css`):**
  - Synchronized 4-View Contact Sheet quadrant arrangement to ISO-E (`Front | Left | Top | Isometric`) and ASME-A (`Top | Right | Front | Isometric`) standards with shared locked ISO 5455 orthographic scaling, ortho floor/shadow suppression on orthographic panels while keeping RealView Studio reflections on Isometric, and calibrated overall dimensions (`snapAutoOverallDims`).
  - Added `setViewOffset` safe-zone camera framing for single Hero renders (`architectural_strip` and `floating_card`), `light_paper` true white capture backdrop, live `#capture-strip-guide` preview, and UI controls for Projection Standard, Sheet Layout Style, HUD Size, Sheet Theme, Auto Overall Dims, and Video HUD Mode.
- **Turntable Video HUD, Shot Pack & Blueprint Sync (`src/web/tools/turntableRecorder.js`, `src/web/tools/shotPackExporter.js`, `src/web/core/blueprintCore.js`, `src/web/tools/blueprintSvgEngine.js`, `src/web/main.js`):**
  - Integrated synchronized top telemetry pills and bottom `architectural_strip` ISO 7200 footer rendering directly into 360-degree turntable WebM capture with safe-zone framing and offscreen WebGL viewport allocation.
  - Forwarded `projectionStandard`, `layoutStyle`, `hudScale`, `sheetTheme`, and `autoOverallDims` uniformly across Shot Pack exports, synced 2D Blueprint Studio ISO-E/ASME-A labels (`ISOMETRIC (3D REALVIEW)`), isolated RealView isometric insets from corner QR leakage, and resolved live multi-body assembly mass directly from `materialsEngine.getAssemblyMassBreakdown()` and `computePhysicalProperties()`.
- **Release Media & Verification:**
  - Purged legacy `v4_*` and `quicklook_spacebar_demo.gif` assets from `docs/images/` and published live WebGL2 `v45_*` screenshots plus H.264 MP4 and animated GIF turntable media.
  - Verified `0` TypeScript check errors, `41/41` Node test suites (including `107/107` STL E2E tests), `525/525` C# xUnit tests (`net48`), Release build, and `.qlplugin` packaging.

## [4.5.0] - 2026-12-14

### Added & Upgraded
- **Free CAD Trackball Orbit, Zoom-to-Cursor & Non-Destructive Up-Axis Frame:**
  - Replaced gimbal-locked turntable limits with quaternion Free CAD Trackball Orbit (`cadOrbitController.js`, toggleable Free / Turntable), cursor-anchored zooming, `Normal To` (`N`) surface alignment, and a 3D ViewCube + triad synchronized across Dark and Light themes.
  - Added `upAxisFrame.js` (`Auto`, `Y-Up`, `Z-Up`, `Flip`) aligning visual floor grid and RealView reflection planes cleanly while preserving raw native CAD coordinates for Smart Measure, section cuts, and 2D blueprints.
- **RealView Studio v3 & Kawase Blur Reflector:**
  - Expanded `realViewEngine.js` with 5 procedural HDR PMREM studio environments (`Studio`, `Showroom`, `Dark Steel`, `Warm Workshop`, `Technical White`), adjustable environment rotation, Kawase multi-pass floor reflection blur (`reflector.js`), reflectivity slider, and GTAO / bilateral SSAO compositing (`ssaoPipeline.js`).
- **Dedicated 2D Blueprint Studio, True Vector PDF 1.4 & Layered R12 DXF:**
  - Launched fullscreen interactive 2D Blueprint Studio (`D`) with pan/zoom, A4/A3/A2 landscape & portrait layouts, up-axis/front-direction aware projections, circular hole detection with centermarks and diameter callouts, Hybrid RealView isometric inset, editable ISO 7200 title block with offline `uqr` QR passport, and 5 export targets (`PNG`, `Vector PDF 1.4`, `Layered R12 .DXF`, `SVG`, `Clipboard`).
- **Capture Studio Pro, 360 Turntable WebM & Client Shot Pack ZIP:**
  - Upgraded Capture Studio with Clean Studio / Engineering Review / ISO Spec Sheet presets, alpha shadow ground isolation, safe-frame guide overlay, offline `uqr` QR metadata cards, 360-degree `.webm` turntable recorder (`turntableRecorder.js`), and multi-view `.zip` Client Shot Pack bundler (`shotPackExporter.js`).
- **SolidWorks FeatureManager, Mates, Configurations & Custom Properties:**
  - Added clean-room decoders (`solidworksFeatureTree.js`, `solidworksProperties.js`) surfacing SolidWorks FeatureManager history, assembly mates, configurations, and summary/custom properties in a 4-tab inspector (`Bodies`, `SW`, `Holes`, `Props`).
- **Wall Thickness DFM Heatmap, Section Pro, Face Measure & 4-Tab Workbench UI:**
  - Added mesh-wide BVH inward-ray Wall Thickness DFM heatmap (`wallThicknessEngine.js`) with live HUD legend, `[` / `]` section offset nudging, section face alignment, direct face-to-face measurement, animated Exploded View play/pause, collapsible/resizable (`320px-480px`) right drawer (`#btn-drawer-edge-toggle`), and `Ctrl+K` live body search.
- **C# .NET 4.8 Host Multi-Format `SAVE_FILE`, Shell Integration & SolidWorks Guardrail Thumbnail:**
  - Expanded `SnapshotExportService.cs` and `IpcContracts.cs` to validate and save UTF-8 and Base64 exports across `.png`, `.jpg`, `.jpeg`, `.webp`, `.pdf`, `.svg`, `.dxf`, `.csv`, `.tsv`, `.txt`, `.stl`, `.obj`, `.glb`, `.zip` (64 MB cap), and `.webm` (128 MB cap), remembering `_lastExportDirectory` in `%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\export_settings.json` and emitting `FILE_SAVED` for interactive `"Show in Explorer"` toast actions.
  - Added host-bound Windows shell commands (`OPEN_SAVED_FOLDER`, `REVEAL_CURRENT_FILE` / `REVEAL_FILE`, `OPEN_IN_DEFAULT_APP` / `OPEN_EXTERNAL`) that strictly reject untrusted JS paths, traversal, URLs, and non-CAD extensions.
  - Added `< 5 ms` `StepMetadataParser.TryExtractSolidWorksPreviewPng()` (`<= 4 MB`, PNG magic validated) rendering an embedded preview thumbnail inside `StepViewerControl` `GuardrailOverlay` for large `.SLDPRT`/`.SLDASM` files.

### Fixed & Polished
- **Dark/Light WCAG AA Contrast & HUD Alignment:** Calibrated Studio Light accent text (`#C2410C`), white-on-orange primary action controls (`#C2410C`, 5.18:1 contrast), completed updater badge (`#047857`, 5.48:1), interactive `#toast-notify` action button styling, and dynamic `--token-drawer-width` tracking for `#wall-thickness-legend`.
- **Verification:** Verified with **525 C# xUnit tests** and **41 Node.js test suites** (`tsc --noEmit` 0 errors, Release `net48` build, and `.qlplugin` packaging).

## [4.0.0] - 2026-12-02

### Added & Overhauled
- **ES Module + `esbuild` + Three.js 0.187.0 Architecture:**
  - Migrated the entire web client from legacy global scripts (`Assets/js/`, Three.js r128) to modular ES2022 sources under `src/web/` (`core/`, `loaders/`, `render/`, `tools/`, `ui/`, `workers/`, and unified entry `src/web/main.js`) with `tsc --noEmit` JSDoc type-checking, `esbuild` code-splitting (`Assets/dist/app.bundle.js` + lazy chunks in `Assets/dist/chunks/`), and 6 standalone IIFE Web Workers (`Assets/dist/workers/`).
  - Upgraded to **Three.js 0.187.0**, **three-mesh-bvh 0.10.0**, and **fflate 0.8.3** with `THREE.ColorManagement.enabled = true`, native `THREE.AgXToneMapping`, `THREE.SRGBColorSpace`, and MSAA + depth-aware bilateral **SSAO** compositing.
- **Persistent WebView2 Profile & C# Host Hardening:**
  - Replaced per-PID ephemeral temp profiles with a **Persistent WebView2 Profile** (`%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\WebView2_Profile`) so `ModelCache_v8`, OpenCASCADE WASM bytecode cache, and user preferences survive across QuickLook launches.
  - Added single-owner `RequestId` IPC correlation, bounded `cad-stream.local` streaming, hardened TLS 1.2/1.3 per-handler `PluginUpdateService` with 150 MB download cap, Zip-Bomb/Zip-Slip validation, SHA-256 sidecar verification, and atomic hidden PowerShell staging swap with rollback.
- **Dual-Plane Stencil Bitmasks, Hierarchical Escape & Pro Workbench Tools:**
  - Isolated primary (`0x01`) and secondary (`0x02`) section-cap stencil passes via **Dual-Plane Stencil Bitmasks** for clean Quarter Cut hatching.
  - Implemented **Hierarchical Escape Handshake** (`Context Menu -> Popovers -> Modals -> Command Palette -> Drawer -> Tools -> REQUEST_CLOSE_PREVIEW`), restored toolbar buttons & hotkeys (`1-4`, `E`, `W`, `R`, `F`, `O`, `U`, `B`, `Ctrl+K`, `?`), and surfaced pro tools (3-Point Angle, Arc/Fillet Radius, Axial X/Y/Z Explode, Secondary Section Plane offset/flip, categorized `?` Shortcuts Overlay, and 3-Mode Capture Studio).
  - Upgraded IndexedDB cache to split-store **`ModelCache_v8`** preserving intact `{ normal, vertexColors }` and metadata across all 11 supported CAD/mesh format families (14 extensions).
- **CI/CD & Full Automated Verification:**
  - Added `.github/workflows/ci.yml` (`windows-latest`) running `npm run check`, `npm run build`, `npm test`, `dotnet test`, Release `net48` build, and `pack-plugin.ps1` `.qlplugin` + `.sha256` artifact verification.

### Fixed & Hardened
- **BOM CSV Export, Capture Studio & Windows Clipboard Reliability:**
  - Fixed `postHost()` boolean return propagation in `cadInteractionsEngine.js`, `captureStudioEngine.js`, `measureEngine.js`, `workbenchUiEngine.js`, and `blueprintSvgEngine.js` so standalone browser fallbacks activate when WebView2 is absent and `SAVE_FILE` avoids premature success toasts.
  - Added `SnapshotExportService.ShowSaveDialogSafe()` with WPF UI Dispatcher marshaling and `Topmost` window guarding so QuickLook's preview window never obscures native `SaveFileDialog` prompts for BOM CSV, snapshots, or 3D exports.
  - Forced `image/png` encoding for `COPY_SNAPSHOT_CLIPBOARD` even when the Capture Studio UI format pill is set to WebP, and added a Win32 `OpenClipboard` + `CF_DIB` + `PNG` / `CF_UNICODETEXT` fallback in `SnapshotExportService.cs` so clipboard copy succeeds even when `OleSetClipboard` returns `0x800401D0`.
  - Synchronized Mass panel `.btn-preset-infill` (`15%`, `20%`, `50%`, `100%`) presets, active Dark/Light styling, body/unit selection updates, and UV Resin `mL` vs 1.75 mm filament `m` readouts.
- **Instant Side-Panel Viewport Sync, Exploded View & Dual-Plane Section Drag:**
  - Invalidated `renderer.shadowMap.needsUpdate` on `visibilityChanged`, `ghostChanged`, `explodeChanged`, and `renderRequested` so hiding/ghosting/recoloring parts updates center viewport shadows immediately without moving the camera.
  - Removed duplicate `.convertSRGBToLinear()` calls in `appearancePopover.js` under Three.js 0.187 `ColorManagement.enabled = true`, eliminating double-gamma darkening on custom swatches.
  - Anchored Exploded View on the lowest grounded body (`minY` invariant across Radial and Axial X/Y/Z modes) with iterative AABB collision separation.
  - Overhauled `sectionEngine.js` with `{ capture: true }` pointer handling, `stopImmediatePropagation()`, relative grab-offset dragging across the full Primary (Engineering Orange) and Secondary (Sky Blue) glass planes, and dedicated per-plane materials/handles visible in both Dark and Light themes.
- **Smart Measure v2 3D Visuals, Draft Pick Face Normal & STL Pipeline:**
  - Fixed duplicate `#canvas-container` / `<canvas>` pointer listener attachment in `measureEngine.js` (eliminating double-click resets), hooked camera control updates for `.measure-pin-badge` tracking, and added `depthTest: false` color-coded snap markers, live dashed rubberbands with midpoint delta tooltips, and `ΔX`/`ΔY`/`ΔZ` orthogonal triad legs across `10 mm` to `2000 mm` scales.
  - Fixed `cadAnalysisEngine.js` `toggleDraftAngleHeatmap(true, worldNormal)` so `Pick Face Normal` works with Draft OFF, captures clicks without locking `OrbitControls` in pan mode, and preserves the clicked surface normal.
  - Hardened `stlLoader.js` and `stlWorker.js` across standard binary, <= 512 B padded binary, `"solid "`-header binary, VisCAM/Materialise color STL, and UTF-8 BOM / `\r` ASCII STL variants.
- **SolidWorks VisualStates Optical & Visibility Fidelity:**
  - Fixed `extractOpticalProperties()` in `solidworksLoader.js` to skip the secondary `COLORREF` (`#C0C0C0`) and MFC UTF-16LE `CString` blocks before reading the `float64[6]` optical tuple in `moVisualProperties_c`, eliminating false transparency (`0.247` / `0.5`) on opaque SolidWorks parts and per-face appearances while preserving genuine optical transparency.
  - Applied initial `mesh.visible = false` for assembly components flagged `isHidden` (`swHidden="YES"`) during `rendererCore.js` ingestion so hidden parts stay hidden on open while remaining toggleable in the Model Tree.
- **Verification:** Verified with **477 C# xUnit tests**, **29 Node.js test suites**, and live Edge WebGL2 end-to-end rendering across all **11 format families (14 extensions)** including `.step/.stp/.p21`, `.iges/.igs`, valid OCCT `.brep`, `.sldprt`, `.sldasm`, `.stl`, `.3mf`, `.obj`, `.ply`, `.glb`, and `.gltf`.

## [3.0.2] - 2026-11-19

### Added & Improved
- **SolidWorks Per-Face Appearance Colors (`brepFaces`):** Decodes `DisplayLists` descriptor tables and maps face-level `COLORREF` overrides in `ThirdPtyStore/VisualStates` (e.g., multi-color `.SLDPRT` parts and `.SLDASM` assemblies), preserving per-face vertex colors across `solidworksWorker.js` and `MeshFeatureDetector`.
- **RealView Studio Overhaul:** Seamless planar floor reflection (`THREE.Reflector`) with radial gradient falloff blending into the studio floor (`#F8FAFC` light / `#181F2C` dark), soft studio horizon backdrop, automatic debug grid suppression, and `#btn-realview` active state synchronization.

## [3.0.1] - 2026-11-18

### Added & Improved
- **SolidWorks Color Fidelity (`moVisualProperties_c`):** Decodes binary `ThirdPtyStore/VisualStates` RGB appearance colors (`COLORREF`) for both `.SLDPRT` parts and `.SLDASM` assemblies (including `VirtualComp` and external sibling parts), preserving exact SolidWorks colors without palette overrides.
- **Upgraded RealView Studio Mode:** Procedural HDR-style studio equirectangular `PMREM` environment, boosted key/rim directional lighting, grounded contact shadow & subtle studio floor sheen (`groundShadowPlane` + `realViewFloorDisc`), machined PBR response, and synced `#btn-realview` active state.
- **Two-Stage Exploded Assembly View:** Clicking `Explode` smoothly animates `0% → 25%` on the first click, `25% → 100%` on the second click, and `Collapse` smoothly returns to `0%`.
- **1-Click Metric & Imperial Unit Selector Popover:** Replaced 5-click cycling with a compact popover menu under `#btn-units` offering instant 1-click switching across **Metric (`mm`, `cm`, `m`)** and **Imperial (`in`, `ft`)** in Measure, Section, CoM, and 2D Blueprints.
- **RAM Optimization:** Idle `occt-import-js.wasm` worker termination (`2.5s` after STEP/IGES/BREP load) freeing 40–200 MB WASM heap, HiDPI `devicePixelRatio` cap (`1.75`), GPU/PMREM disposal on `clearModel`/`Dispose`, and `about:blank` navigation before `WebView2.Dispose()`.
- **Version Drift Prevention:** Added automatic `[0/5]` version consistency gate in `pack-plugin.ps1` and `tests/test_version_sync.js` ensuring `.csproj`, `QuickLook.Plugin.Metadata.config`, and `APP_CURRENT_VERSION` stay synchronized.

### Fixed
- Fixed `APP_CURRENT_VERSION` (`v2.0.0` → `v3.0.1`) so the updater no longer prompts self-updates.
- Fixed `const formatLength` duplicate global declaration in `Assets/js/materialsEngine.js` and undeclared `groundShadowPlane` `ReferenceError` in `Assets/js/viewerApp.js`.

## [3.0.0] - 2026-11-18

### Added
- **Phase 6 — Native SolidWorks Support (`.SLDPRT` & `.SLDASM`):**
  - Registered `.sldprt` and `.sldasm` in `Plugin.cs`, `QuickLook.Plugin.Metadata.config`, and `StepMetadataParser.cs` with fast OLE2 (clean-room CFBF / `__ZLB`) and modern SolidWorks block header detection (`14 00 06 00 08 00`), plus XML metadata extraction.
  - Added sandboxed same-directory `https://cad-stream.local/cad-sibling` endpoint in `WebViewEnvironmentManager.cs` to resolve external sibling `.SLDPRT` components in `.SLDASM` assemblies without path traversal.
  - Implemented `Assets/js/solidworksWorker.js` and `Assets/js/solidworksLoader.js` to decode `Contents/DisplayLists` (`uoTempBodyTessData_c` / `uoTempFaceTessData_c`) triangle strips with preserved body/face colors, parse `swXmlContents/COMPINSTANCETREE` transforms, and fall back gracefully to embedded `PreviewPNG` thumbnails when cached tessellation is absent.
- **Phase 5 — Smart Measure v2, 3D Printability & Precision Controls:**
  - Upgraded `measureEngine.js` with multi-dimension pinning in the 3D viewport, BVH-accelerated **Wall Thickness** probing along opposite face normals, and **Minimum Clearance** distance between two selected assembly bodies.
  - Added **3D Printability Diagnostics** in `cadAnalysisEngine.js`: configurable **Overhang Angle Heatmap** (`15°–75°`) and **Open / Non-Manifold Edge Visualizer** (magenta boundary edges, red non-manifold edges).
  - Added numeric precision offset input for 3D section planes (`sectionEngine.js`) and `localStorage` persistence for theme, units, HLR edges, and default camera projection.
- **Phase 4 — Multi-Format Support & Format Conversion Export:**
  - Added native loading for **`.3mf`** (`3MFLoader` + `fflate`), **`.obj`** (+ `.mtl`), **`.ply`** (ASCII & binary), and **`.glb` / `.gltf`** with `< 2ms` C# header validation in `StepMetadataParser.cs` and unified normalization into the CAD inspection pipeline.
  - Added **"Export 3D Model As..."** (`Binary STL`, `OBJ`, `GLB`) via `SnapshotExportService.cs` and `IpcContracts.cs`.
- **Phase 3 — Engineering Accuracy, BVH HLR & Worker Offloading:**
  - Upgraded assembly collision detection to AABB broad-phase + `three-mesh-bvh` narrow-phase exact triangle-triangle intersection.
  - Replaced bounding-box Center of Mass approximations with exact signed-tetrahedron volumetric centroid summation integrated with `MaterialsEngine`.
  - Added **BVH-Accelerated Hidden Line Removal (HLR)** and an interactive **2D Blueprint Studio Live Preview Modal** supporting First-Angle / Third-Angle projection, hidden line toggling, and Metric / Imperial units.
  - Offloaded STL parsing and `MeshFeatureDetector` to `Assets/stlWorker.js` using Zero-Copy `Transferable` `Float32Array` buffers.
- **Dual-Theme Engineering Studio, RealView & Original CAD Colors:**
  - Added **Light Engineering Workbench** theme alongside **Dark CAD Studio**, paired with an interactive 3D ViewCube.
  - Added **RealView Studio** toolbar mode (`#btn-realview`) boosting PMREM environment reflections, `ACESFilmic` exposure, PBR metallic/roughness response, and grounded floor shadows across both live viewport and Snapshot exports.
  - Added native **STEP AP214/AP242 per-face colors** (`brepFaces` vertex colors) and **SolidWorks appearance color** extraction with clean per-body override and 1-click Reset.

### Changed & Fixed
- **Phase 1 — Critical Bug Fixes, Memory Leaks & Security Hardening:**
  - Fixed collision results DOM ID mismatch, STL triangle count & face highlight/focus in `assemblyTree.js`, `OrthographicCamera` zoom handling in `zoomToBody`/`focusOnFace`, CoM unit readouts, `clearModel()` state reset, section gizmo visibility toggling, and STL QR passport tags.
  - Fixed GPU/memory leaks in `viewerApp.js` (`animFrameId` / `__cleanupViewer`), `sectionStencilGroup` disposal, and cached `ViewCube` `CanvasTexture` instances.
  - Hardened `innerHTML` sinks against XSS (`escapeHtml` + delegated listeners), fixed `WebViewEnvironmentManager` faulted `Task` caching and `%TEMP%` fallback, made guardrail thresholds format-aware (`35 MB` STEP/IGES/BREP, `150 MB` STL), and stopped `_watchdog` cleanly on lifecycle completion.
- **Phase 2 — Code Deduplication & Repository Hygiene:**
  - Deduplicated IndexedDB cache logic (delegated to `AdminTwin`), `toggleUnits()`, `#btn-clearcache`, and `#btn-explode` listeners; removed dead exports, stale version strings, and unsupported `.stpx` registration.
  - Consolidated obsolete ad-hoc test scripts and stale root audit reports into a structured C# (`QuickLook.Plugin.StepViewer.Tests.csproj`) and Node.js regression suite.
