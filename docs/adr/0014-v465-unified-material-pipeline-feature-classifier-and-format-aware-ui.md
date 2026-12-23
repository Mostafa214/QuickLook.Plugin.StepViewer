# ADR 0014: Unified MaterialPipeline, Angular-Sweep Feature Classifier, Format-Aware UI, and Host Synergy

## Status
Accepted (STP-Quicklook v4.6.5)

## Context
A forensic 360-control audit and live WebGL2 multi-format verification after v4.6.0 exposed six structural weaknesses across rendering, geometry analysis, UI lifecycle, and host accelerator handling:
1. **Material Ownership & Shader State Leakage:** Analysis overlays (Zebra, Draft, Overhang, Wall Thickness), RealView PBR, Ghost mode, and Appearance overrides mutated shared or disposed Three.js materials directly, causing stuck modes, black meshes, and `TypeError` failures on color reset.
2. **False-Positive Hole Detection on Partial Arcs:** Mesh cylinder clustering classified partial fillets, notches, and low-sided polygons as circular holes, and inferred `isHole` from cap vertices rather than cylindrical wall normals.
3. **Global Clipping Bleed & Unisolated Helpers:** Using global `renderer.clippingPlanes` sliced floor planes, grids, shadows, and measurement lines during section cuts, while planar reflection/SSAO passes captured gizmos and viewport overlays.
4. **Fragmented Tool State & Popover Z-Index Collisions:** Switching tabs silently auto-activated tools, active-state chips could not navigate or dismiss their underlying tools, `Esc` order was inconsistent across overlays, and floating popovers could render behind `#inspector-drawer` at `1024x768`.
5. **Duplicated Mass/Branding State & Non-Adaptive Format UI:** Single-body meshes displayed irrelevant assembly controls (`Explode`, `BOM`), Capture Studio and 2D Blueprint Studio diverged on branding state, and selecting a mass material destructively overwrote 3D CAD body colors.
6. **Host Accelerator Conflicts:** Native QuickLook `Space`/`Arrow` key forwarding could hijack focused buttons, checkboxes, range sliders, or open modals.

## Decision
1. **Six-Layer `MaterialPipeline` (`src/web/render/materialPipeline.js`):**
   - Route all material evaluation through a deterministic 6-layer stack (`L0 CAD Native -> L1 Appearance/Mass -> L2 RealView PBR -> L3 Ghost -> L4 DisplayMode -> L5 Analysis Heatmap`).
   - Preserve per-mesh ownership with zero shared-singleton mutation and zero use-after-free disposal. Expose `resolveExportMaterial()` emitting clean `L0+L1` materials for `.GLB` export.
2. **Angular-Sweep `FeatureClassifier v2` (`src/web/workers/stepWorker.js`, `src/web/loaders/meshFeatureDetector.js`):**
   - Compute exact `arcSpanDeg` for candidate cylindrical features. Strictly require `arcSpanDeg >= 300` (`isFullCircle === true`) for Holes and Cylinders, rejecting partial-arc fillets/notches and `< 12`-sided polygons.
   - Derive `isHole` exclusively from inward- vs outward-pointing cylindrical wall normals rather than first-seen cap vertices.
3. **`ActiveStateRegistry` (`src/web/core/activeStateRegistry.js`):**
   - Centralize active tool state, drawer indicator dots, and clickable/dismissible `#active-tools-strip` chips (clicking the label navigates to the owning tab; clicking `×` clears and dismisses the tool).
   - Enforce a deterministic 10-step single-layer `Esc` unwind order, `hasBlockingModalOpen()` shortcut lock, `Reset All`, and `resetForNewModel()` teardown across QuickLook file switches.
4. **Local-Clip + 4-Bit Stencil `SectionEngine v2` & Helper Isolation (`src/web/render/sectionEngine.js`, `reflector.js`, `ssaoPipeline.js`):**
   - Replace global `renderer.clippingPlanes` with in-place local `material.clippingPlanes` applied solely to CAD/analysis meshes (zero per-frame shader recompiles).
   - Use 4-bit stencil bitmasks (`0x0F` / `0xF0`) for dual-plane Quarter Cut capping, limit pointer drag capture to gizmo handles, and tag all UI/gizmo/overlay objects with `userData.isViewportHelper = true` so `Reflector`, `SSAO`, and `Capture Studio` skip them in one pass.
5. **Unified `FormatProfile`, `Mass`, and `BrandingStore` (`src/web/core/formatProfile.js`, `src/web/core/brandingStore.js`, `src/web/render/materialsEngine.js`):**
   - Adapt inspector controls across `solidworks`, `brep`, `mesh_print`, `pbr_web`, and single-body vs assembly profiles (hiding irrelevant controls and surfacing Mesh Health, Source Unit Scale, and 3D Printing ergonomics automatically).
   - Compute all mass, CoM, BOM, and printability readouts through a single `computeAssemblyMassSummary()` with non-destructive material selection (`applyMaterialColorTo3D = false` by default) and shell-aware FDM Filament / SLA Resin estimation.
   - Share one `BrandingStore` across Capture Studio and 2D Blueprint Studio, and merge `3D Shaded Sheet 4-View` directly into Blueprint Studio.
6. **Portal Popovers & C# Host Synergy (`Assets/viewer.html`, `Assets/css/viewer.css`, `IpcContracts.cs`, `StepViewerControl.xaml.cs`):**
   - Mount `#view-controls-popover`, `#unit-menu-popover`, and `#realview-studio-popover` as direct `<body>` portals layered cleanly above `#inspector-drawer`.
   - Extend `InputFocusStateMessage` with `isFocused`, `captureSpace`, and `captureArrows` so QuickLook never hijacks interactive controls or open modals, and forward sanitized `stepMetadata` header fields on `LoadModelCommand`.

## Consequences
- **Positive:** Eliminates material corruption across stacked display/analysis modes, removes false-positive hole counts on filleted geometry, guarantees clean reflections and section caps, makes active tool state inspectable and reversible from one strip, and synchronizes WebView2 input focus cleanly with the Windows host.
- **Trade-offs:** Adds centralized registries (`MaterialPipeline`, `ActiveStateRegistry`, `FormatProfile`, `BrandingStore`) and nine targeted `test_v465_*` Node suites plus `V465HostSynergyTests.cs`, all verified under `npm run check`, `npm test`, and `dotnet test`.
