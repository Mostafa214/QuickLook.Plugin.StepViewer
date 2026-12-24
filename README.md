# QuickLook.Plugin.StepViewer (v4.6.7)

> **3D CAD, SolidWorks, and Mesh Inspection Workbench inside Windows Explorer.**  
> Built for [QuickLook](https://github.com/QL-Win/QuickLook): select any supported CAD or mesh file (`.step`, `.stp`, `.p21`, `.iges`, `.igs`, `.brep`, `.sldprt`, `.sldasm`, `.stl`, `.3mf`, `.obj`, `.ply`, `.glb`, `.gltf`) and press **Spacebar** for instant local-first inspection.

[![Version: 4.6.7](https://img.shields.io/badge/Version-4.6.7-EA580C.svg?style=flat-square&logo=github)](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![QuickLook Plugin](https://img.shields.io/badge/QuickLook-Plugin-2ea44f?style=flat-square&logo=windows)](https://github.com/QL-Win/QuickLook)
[![Formats: 11 Families (14 Extensions)](https://img.shields.io/badge/Formats-11%20Families%20(14%20Ext)-0EA5E9.svg?style=flat-square)](#supported-formats-11-families-14-extensions)
[![Verification: 555 C# + 58 Node Suites](https://img.shields.io/badge/Tests-555%20C%23%20%2B%2058%20Node%20Suites-10B981.svg?style=flat-square&logo=githubactions)](.github/workflows/ci.yml)
[![Core: .NET 4.8 | Three.js 0.187.0 ESM](https://img.shields.io/badge/Core-.NET%204.8%20%7C%20Three.js%200.187.0%20ESM-512BD4.svg?style=flat-square&logo=dotnet)](https://dotnet.microsoft.com/)

---

![QuickLook StepViewer 360-Degree Exploded Turntable and ISO 7200 Overlay](docs/images/v45_turntable_preview.gif)

*Captured on a 6-body Planetary Actuator STEP assembly: RealView PBR Studio reflections, Axial-Y Exploded View animation, synchronized telemetry HUD pills, and docked ISO 7200 architectural strip.*  
**720p H.264 Video Demo:** [Watch or Download `v45_turntable_demo.mp4` (360-degree Turntable and Exploded HUD)](docs/images/v45_turntable_demo.mp4)

---

## Core Capabilities

### 1. RealView v4 Studio PBR, WebGL2 AgX Engine & Interactive Reference Planes
* **Optical Floor Reflections & Contact AO (`reflector.js`, `realViewEngine.js`):** Renders a `DepthTexture`-driven 3-tier Dual-Kawase blur pyramid, Schlick Fresnel (`uFresnelF0`, alpha capped at `0.78`), baked `512x512` Contact AO, `PMREMGenerator.fromScene` studio lightbox reflections, `PCFShadowMap`, and `edgeMesh` reflection suppression across 5 presets (`Showroom` glossy semi-mirror plus satin `Studio`, `Dark Steel`, `Warm Workshop`, and `Technical White`).
* **Unified Single `RealView` Dock Control & Branchless GTAO (`ssaoPipeline.js`):** Consolidates scene preset selection, lighting rotation, floor blur/reflectivity, and GTAO into one `#btn-realview` popover with a master ON/OFF switch (`Shift`/Right-Click quick toggle) and uniform-control-flow HLSL shaders free of ANGLE/D3D11 `X3595` warnings.
* **Three.js 0.187.0 ESM, AgX Tone Mapping & Persistent WebView2:** Runs `THREE.ColorManagement.enabled = true`, `THREE.AgXToneMapping`, and `THREE.SRGBColorSpace` inside a modular ES2022 + `esbuild` bundle (`Assets/dist/app.bundle.js`) backed by 6 standalone IIFE Web Workers and `%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\WebView2_Profile` with split-store `ModelCache_v8` IndexedDB caching.
* **Divided SolidWorks FeatureManager Tree & Universal 3D Reference Geometry:** Parses `.SLDPRT`/`.SLDASM` OLE2/`DisplayLists` geometry, `COMPINSTANCETREE` transforms, sibling `.SLDPRT` parts, custom properties, configurations, and saved mass comparisons. Separates the Top Reference Zone (`Document`, clickable `Material`, `Solid Bodies`, `Front/Top/Right Plane`, `Origin`) from Feature History and `Mates` with hairline dividers, honestly cross-linking active `Fillet`/`Chamfer`/`Hole Wizard`/cut `Slot` rows while keeping `Sketch` and `Suppressed` entries read-only. Pinning any `Front`, `Top`, or `Right` plane (on SolidWorks, STEP, IGES, or STL) opens a floating action pill with 1-click **`Normal To`**, **`Section Here`**, and **`Hide`**.

![RealView v4 Showroom Reflections, Divided SolidWorks FeatureManager Tree, and Interactive 3D Front Plane](docs/images/v466_hero_realview_sw_refplanes.png)

---

### 2. Unified `Features` Tree & Smart `MeasureEngine v3` (`M`)
* **5-Category Analytic `Features` Tree Across All Formats (`detectedFeaturesCatalog.js`, `arcFeatureFitter.js`):** Upgrades the `Holes` sub-tab to **`Features`** while preserving unit reactivity (`mm`, `cm`, `m`, `in`, `ft`) and `-0.0` normalization. Shared `Taubin` 2D/3D circle fitting and `>= 300°` angular-sweep filtering classify **Holes & Cylinders**, **Slots** (radius, pitch, overall length), **Fillets & Rounds** (radius, arc span, concave/convex), **Chamfers & Countersinks** (`C x 45°`, asymmetric `d1 x d2`, conical CSK/taper), and **Spheres**. Hovering previews faces/arcs in 3D; clicking pins and focuses the feature.
* **Complete Smart CAD Metrology Matrix (`measureEngine.js`):** Supports 1-click detection for fillets, planar chamfers, conical countersinks/tapers, spheres, and slot arcs, plus 2-click Onshape-style slot pitch/overall length/width, skew edges, edge+face angle/min/max, hole/arc+face center/min/max, `Shift+Click` cumulative multi-edge/arc chain length (with closed-loop detection), 3-point angle, BVH wall thickness probing, and minimum body-to-body clearance.
* **Precision Snap Filter:** Provides `Auto | Pt | Edge | Face` segmented snap filter pills with `5.5px` narrow-feature yield in `Auto` mode so small fillets and chamfers can be picked cleanly without fighting adjacent straight-edge snaps. Completed dimensions render offset CAD arrows, orthogonal `Delta X/Y/Z` triad legs, and camera-tracked copyable badges.

![Smart Measure v3 Dimension Callouts and Unified 5-Category Features Tree Highlighting Slot Arcs](docs/images/v466_measure_v3_features_tree.png)

---

### 3. Dual-Plane Quarter-Cut Section (`S`), Grounded Exploded View (`X`) & DFM Analysis (`P` / `A`)
* **Local-Clip + 4-Bit Stencil `SectionEngine v2`:** Clips only CAD/analysis meshes via in-place local `material.clippingPlanes` (never slicing floor, grid, shadow, or measurement overlays). Supports capture-phase whole-plane and handle dragging, disjoint 4-bit stencil bitmasks (`0x0F` / `0xF0`), `Hatch` / `Solid` / `Per-Body` cap styles, `15°` tilt snapping, `Align to Face`, numeric offset nudging (`[` / `]`), and live cross-section area readouts.
* **Grounded, Collision-Free Exploded Assemblies (`X`):** Animates 2-stage Radial and Axial (`X`, `Y`, `Z`) explosion with trajectory guide trails, anchoring the lowest floor-resting component (`minY` invariant) and resolving pairwise AABB overlaps automatically.
* **6-Layer `MaterialPipeline` (`L0..L5`), Non-Destructive Mass & DFM Tools:** Keeps `CAD Native -> Appearance/Mass -> RealView PBR -> Ghost -> DisplayMode -> Analysis Heatmap` cleanly isolated with `resolveExportMaterial()` for clean `.GLB` export. Unifies mass/CoM/BOM calculations in `computeAssemblyMassSummary()` with non-destructive material selection (`applyMaterialColorTo3D = false` by default), shell-aware FDM filament (`m`) and SLA resin (`mL`) cost estimators, custom material creation, BVH exact interference detection, Draft Angle heatmap (`Pick Face Normal`), Overhang heatmap (`15°-75°`), and Wall Thickness DFM probing.

![Studio Light Workbench with Dual-Plane X+Z Quarter-Cut Section and Per-Body Stencil Caps](docs/images/v45_section_explode_dfm.png)

---

### 4. Dedicated 2D Drafting & Blueprint Studio (`D`)
* **Interactive Multi-View Drafting Preview:** Opens a fullscreen pan/zoom ISO 5457 / ASME Y14.5 drafting workspace supporting A4/A3/A2 landscape and portrait sheets, First-Angle (`ISO-E`) and Third-Angle (`ASME-A`) projection standards, BVH-accelerated Hidden Line Removal (dashed hidden edges or clean HLR), circular hole centermarks and diameter callouts, and Hybrid RealView 3D shaded isometric insets.
* **Editable ISO 7200 Title Block & 5 Export Formats:** Shares a unified `BrandingStore` with Capture Studio, populates live multi-body assembly mass and offline `uqr` QR metadata codes, and exports **300 DPI PNG**, **True Vector PDF 1.4**, **Layered AutoCAD R12 `.DXF`**, **SVG**, and **Clipboard PNG**.

![2D Drafting and Blueprint Studio with ISO-E Projection, RealView 3D Inset, and ISO 7200 Title Block](docs/images/v45_blueprint_2d_studio.png)

---

### 5. Capture Studio Pro, Safe-Zone Auto-Fit (`K`) & 4-Up ISO 7200 Sheets
* **8-Corner OBB Safe-Zone Auto-Fit (`Safe Auto-Frame`):** Projects all 8 oriented bounding-box corners into screen space and fits the model strictly inside the unobstructed region above the ISO 7200 footer (`#capture-strip-guide`), maintaining 1:1 WYSIWYG parity during PNG/JPEG/WebP export with zero double-shift or overlap.
* **3 Layout Styles, 3 Theme Modes & Turntable Video HUD:** Switches between `architectural_strip`, `floating_card`, and `clean_studio` across `light_paper`, `dark_studio`, and `match` at `1x` / `2x HD` / `4K Ultra`. Generates synchronized 360-degree `.webm` turntable videos with telemetry HUD pills and multi-view `.zip` Client Shot Packs.
* **ISO-E / ASME-A 4-Up Contact Sheets:** Automatically orders quadrants to ISO-E (`Front | Left | Top | Isometric`) or ASME-A (`Top | Right | Front | Isometric`) with shared ISO 5455 orthographic scaling, overall silhouette dimensions, floor suppression on orthographic panels, RealView reflections on Isometric, and Win32 `CF_DIB` + `PNG` clipboard fallback for Windows compatibility.

![Exported ISO 7200 Architectural Strip with Safe-Zone Auto-Fit, Scale Bar, Mass, Envelope, and QR Code](docs/images/v466_capture_safezone_iso7200.png)

![4-View ISO-E Engineering Contact Sheet with ISO 7200 Title Block and Calibrated Dimensions](docs/images/v45_4view_iso7200_sheet.png)

---

### 6. Format-Aware Portal Workbench, `ActiveStateRegistry` & Host Synergy
* **Adaptive UI by Format & Body Count (`formatProfile.js`):** Adapts controls cleanly across `solidworks`, `brep`, `mesh_print`, and `pbr_web` files, showing Mesh Health and Source Unit Scale for `.stl`/`.obj`/`.ply` meshes and hiding irrelevant assembly tools (`Explode`, `BOM`) on single-body parts.
* **Unified `ActiveStateRegistry` & Portal Popovers:** Renders clickable and dismissible `#active-tools-strip` chips positioned dynamically below `#info-badge` (including multi-line SolidWorks descriptions), enforces strict 10-step single-layer `Esc` unwinding, locks single-key shortcuts while blocking modals are open, mounts `#view-controls-popover`, `#unit-menu-popover`, and `#realview-studio-popover` as `<body>` portals above `#inspector-drawer`, and supports `Ctrl+K` fuzzy command search plus `3D` export (`Binary STL`, `OBJ`, `GLB`).
* **C# Host Accelerator Synergy & Preview Guardrails:** Extends `InputFocusStateMessage` with `captureSpace` and `captureArrows` so native QuickLook keys do not hijack focused buttons, checkboxes, sliders, or modals; forwards sanitized `stepMetadata` headers on `LoadModelCommand`; extracts `< 5 ms` embedded SolidWorks `PreviewPNG` guardrail thumbnails; and supports native multi-format `SAVE_FILE` dialogs (remembering `_lastExportDirectory`) with interactive `Show in Explorer` toasts.

---

## Supported Formats (11 Families, 14 Extensions)

| Format Family | Extensions | Worker / Parser Pipeline | Capabilities |
| :--- | :--- | :--- | :--- |
| **STEP** | `.step`, `.stp`, `.p21` | `stepWorker.js` + `occt-import-js.wasm` | AP203/AP214/AP242 B-Rep solids, per-face colors, assembly tree, HLR crease edges |
| **IGES** | `.iges`, `.igs` | `stepWorker.js` + `occt-import-js.wasm` | Surface and solid CAD assemblies, multi-body color extraction |
| **OpenCASCADE B-Rep** | `.brep` | `stepWorker.js` + `occt-import-js.wasm` | Native `DBRep_DrawableShape` / `CASCADE Topology` shapes |
| **SolidWorks Part** | `.sldprt` | `solidworksWorker.js` | `DisplayLists` tessellation, FeatureManager tree, custom properties, per-face `COLORREF`, `PreviewPNG` fallback |
| **SolidWorks Assembly** | `.sldasm` | `solidworksWorker.js` + `cad-sibling` | `COMPINSTANCETREE` transforms, mates, virtual and sibling `.SLDPRT` resolution |
| **STL** | `.stl` | `stlWorker.js` + `stlLoader.js` | Binary, padded binary (`<= 512 B`), `"solid "`-header binary, ASCII, VisCAM/Materialise color |
| **3D Manufacturing Format** | `.3mf` | `meshWorker.js` + `fflate` | Compressed OPC package mesh and multi-part colors |
| **Wavefront OBJ** | `.obj` (+ `.mtl`) | `meshWorker.js` | Polygon meshes, groups, sibling material colors |
| **Stanford PLY** | `.ply` | `meshWorker.js` | ASCII and Binary Little-Endian vertex/face meshes |
| **glTF Binary** | `.glb` | `meshWorker.js` | Embedded PBR materials and binary buffers |
| **glTF JSON** | `.gltf` | `meshWorker.js` | Embedded data URI buffers and PBR materials |

---

## Navigation, Touchpad & Keyboard Shortcuts

Two-layer touchpad and mouse support works out of the box: Layer 1 keeps `Alt`/`Shift`+Left-Drag rotate and `ctrlKey` pinch zoom active even in `Mouse` mode, and Layer 2 adds a dedicated **`Mouse | Trackpad`** toggle inside the **`View`** popover for 2-finger rotate, `Shift`+2-finger pan, and pinch zoom.

| Shortcut / Gesture | Action | Description |
| :---: | :--- | :--- |
| **`Spacebar`** | **Preview / Close** | Instant QuickLook preview toggle in Windows Explorer |
| **`Alt` / `Shift` + Drag** | **Trackpad Rotate** | Rotate freely with left-drag in either Mouse or Trackpad mode |
| **`Ctrl` + Wheel / Pinch** | **Cursor Zoom** | Smooth zoom anchored directly at the pointer |
| **`Ctrl+K`** | **Command Palette** | Fuzzy search for tools, display modes (`HLR`, `Matcap`, `Zebra`), views, and units |
| **`1` - `4`** | **Standard Views** | Isometric (`1`), Top/Bottom (`2`), Front/Back (`3`), Right/Left (`4`) |
| **`N`** | **Normal To** | Align camera perpendicular to the selected face or pinned reference plane |
| **`F` / `R`** | **Fit / Reset View** | Auto-fit model or reset to default isometric view |
| **`O` / `U`** | **Projection / Units** | Toggle Orthographic / Perspective (`O`) or Unit selector (`mm`, `cm`, `m`, `in`, `ft`) (`U`) |
| **`E` / `W` / `B`** | **Edges / Wire / Box** | Toggle crease edges (`E`), wireframe (`W`), or 3D bounding envelope (`B`) |
| **`M`** | **Smart Measure v3** | Opens Measure tab and activates tool immediately (2nd press toggles off) |
| **`S`** | **Section Cut** | Opens Section tab and activates tool immediately (`[` / `]` nudge offset) |
| **`X`** | **Exploded View** | Grounded Radial and Axial X/Y/Z assembly explosion with trajectory trails |
| **`T`** | **Model Tree** | Bodies, unified `Features` tree, `Info`, BOM CSV export, Isolate (`I`), Ghost (`G`) |
| **`P` / `A` / `K` / `D`** | **Mass / Analysis / Capture / Blueprint** | Physical Properties (`P`), DFM Analysis (`A`), Capture Studio (`K`), 2D Blueprint Studio (`D`) |
| **`C` / Right-Click** | **Clear Active Tool** | Clear active measurement or dismiss tool highlight |
| **`Esc`** | **Hierarchical Close** | Context Menu -> Popover -> Modal -> Palette -> Highlight -> Ref Plane -> Drawer -> Tool -> Preview |
| **`?`** | **Shortcuts Overlay** | Toggle categorized keyboard shortcuts reference |

---

## Installation

> [!TIP]
> No build tools are required for end users. Download the `.qlplugin` package and open it with QuickLook.

### Method 1: QuickLook One-Click Install (Recommended)
1. **[Download QuickLook.Plugin.StepViewer.qlplugin](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest/download/QuickLook.Plugin.StepViewer.qlplugin)** (and optionally [`QuickLook.Plugin.StepViewer.qlplugin.sha256`](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest/download/QuickLook.Plugin.StepViewer.qlplugin.sha256) to verify integrity).
2. Select `QuickLook.Plugin.StepViewer.qlplugin` in Windows Explorer and press **Spacebar**.
3. Click **Install**, then restart QuickLook from the system tray icon (**Restart**).
4. Select any supported CAD or mesh file and press **Spacebar**.

### Method 2: In-App 1-Click Auto-Updater
When a newer release is published on GitHub:
1. An update pill (`Update to v4.X.X`) appears in the bottom-right HUD (or click the version pill to check manually).
2. Click the info button to inspect release highlights parsed from the release notes.
3. Click the update button to download, verify the out-of-band SHA-256 checksum, validate archive entries against Zip-Slip and Zip-Bomb limits, and apply cleanly with an atomic QuickLook restart.

### Method 3: Manual Installation
1. Download `QuickLook.Plugin.StepViewer.qlplugin` and rename `.qlplugin` to `.zip`.
2. Extract its contents into a folder named `QuickLook.Plugin.StepViewer` inside your QuickLook plugin directory:
   * **Installer / Portable:** `%APPDATA%\pooi.moe\QuickLook\QuickLook.Plugin\QuickLook.Plugin.StepViewer\`
   * **Microsoft Store:** `%LOCALAPPDATA%\Packages\21090PaddyXu.QuickLook_egxr34yet59cg\LocalCache\Roaming\pooi.moe\QuickLook\QuickLook.Plugin\QuickLook.Plugin.StepViewer\`
3. Restart QuickLook.

---

## Architecture & Build from Source

```
                         Windows Explorer (Spacebar)
                                     |
                                     v
                           QuickLook Host Process
                                     |
                                     v
        QuickLook.Plugin.StepViewer (C# .NET Framework 4.8 / WPF)
        |-- StepMetadataParser.cs        (Header, CFBF/OLE2 & PreviewPNG Guardrails)
        |-- WebViewEnvironmentManager.cs (Persistent Profile + CSP + cad-stream.local)
        |-- SnapshotExportService.cs     (SaveFileDialog Guard + Win32 Clipboard DIB/PNG)
        +-- PluginUpdateService.cs       (TLS 1.2/1.3 + SHA-256 + Atomic Staging Swap)
                                     |
         +---------------------------+---------------------------+
         | WebView2 (Chromium Embedded, strict CSP, local-first) |
         |                           |                           |
  [STL / 3MF / OBJ / PLY / GLB]  [SLDPRT / SLDASM]        [STEP / IGES / BREP]
         |                           |                           |
         v                           v                           v
+---------------------+  +-------------------------+  +-------------------------+
| stlWorker.js &      |  | solidworksWorker.js     |  | stepWorker.js           |
| meshWorker.js       |  |  |-- DisplayLists       |  |  |-- occt-import-js.wasm|
|  |-- Zero-Copy      |  |  |-- FeatureManager     |  |  |-- B-Rep Face Colors  |
|  +-- Taubin Arcs    |  |  +-- cad-sibling Stream |  |  +-- Crease HLR Edges   |
+--------+------------+  +------------+------------+  +------------+------------+
         +----------------------------+----------------------------+
                                      v
 +---------------------------------------------------------------------------------+
 | Three.js 0.187.0 ESM + esbuild Studio (Assets/dist/app.bundle.js + lazy chunks) |
 |  |-- cadStore.js, modelCache.js, activeStateRegistry.js, formatProfile.js       |
 |  |-- detectedFeaturesCatalog.js & arcFeatureFitter.js (5-Cat Features + Taubin) |
 |  |-- materialPipeline.js (L0..L5) & referenceGeometryEngine.js (Planes/Origin)  |
 |  |-- realViewEngine.js, reflector.js & ssaoPipeline.js (Dual-Kawase + GTAO)     |
 |  |-- sectionEngine.js (Local-Clip + 4-bit Stencil) & explodedView.js            |
 |  |-- measureEngine.js v3 (Smart Matrix, Snap Filter, Chain Length, Clearance)   |
 |  |-- cadAnalysisEngine.js, wallThicknessEngine.js & materialsEngine.js          |
 |  |-- blueprintSvgEngine.js (ISO-E/ASME-A, Vector PDF 1.4, R12 DXF, 300 DPI PNG) |
 |  +-- captureStudioEngine.js (OBB Safe Auto-Frame, ISO 7200, WebM, Shot Pack)    |
 +---------------------------------------------------------------------------------+
```

### Build & Test Commands
```powershell
npm ci
npm run check                        # tsc --noEmit across src/web/
node scripts/build-web.mjs --prod    # esbuild bundle + lazy chunks + 6 IIFE workers
npm test                             # 58 Node.js test suites
dotnet test tests/QuickLook.Plugin.StepViewer.Tests.csproj --verbosity minimal
dotnet build QuickLook.Plugin.StepViewer.csproj -c Release
powershell -ExecutionPolicy Bypass -File .\pack-plugin.ps1 -Install -RestartQuickLook
```

---

## Security & Verification

* **100% Offline & Local-First:** All CAD parsing, geometry tessellation, HLR projection, QR generation, and snapshot rendering execute locally. CAD file bytes never leave your machine (GitHub API is queried only for version update checks).
* **Strict CSP, Shell Guardrails & Sibling Sandboxing:** `script-src` is locked to `'self' https://step-viewer.local` without `'unsafe-inline'`; Windows shell commands (`OPEN_SAVED_FOLDER`, `REVEAL_CURRENT_FILE`, `OPEN_IN_DEFAULT_APP`) ignore untrusted JS paths and allow only validated CAD/export targets; sibling `.SLDASM` part streaming stays confined to the active assembly directory.
* **Verified Test Coverage:** **555 C# xUnit tests** (`tests/QuickLook.Plugin.StepViewer.Tests.csproj`) and **58 Node.js test suites** (`scripts/run-all-node-tests.mjs`), plus automated release packaging CI on `windows-latest`.

---

## License & Attribution

Open-source under the [MIT License](LICENSE).  
Built by **[Mostafa Azimi](https://github.com/Mostafa214)**.
