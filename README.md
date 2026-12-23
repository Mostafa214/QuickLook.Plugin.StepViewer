# QuickLook.Plugin.StepViewer (v4.6.5)

> **High-Performance 3D CAD, SolidWorks & Mesh Inspection Studio directly inside Windows Explorer.**  
> Built for [QuickLook](https://github.com/QL-Win/QuickLook): select any supported CAD or mesh file (`.step`, `.stp`, `.p21`, `.iges`, `.igs`, `.brep`, `.sldprt`, `.sldasm`, `.stl`, `.3mf`, `.obj`, `.ply`, `.glb`, `.gltf`) and press **Spacebar** for instant local-first inspection.

[![Version: 4.6.5](https://img.shields.io/badge/Version-4.6.5-EA580C.svg?style=flat-square&logo=github)](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![QuickLook Plugin](https://img.shields.io/badge/QuickLook-Plugin-2ea44f?style=flat-square&logo=windows)](https://github.com/QL-Win/QuickLook)
[![Formats: 11 Families (14 Extensions)](https://img.shields.io/badge/Formats-11%20Families%20(14%20Ext)-0EA5E9.svg?style=flat-square)](#-supported-formats-11-families-14-extensions)
[![Verification: 555 C# + 51 Node Suites](https://img.shields.io/badge/Tests-555%20C%23%20%2B%2051%20Node%20Suites-10B981.svg?style=flat-square&logo=githubactions)](.github/workflows/ci.yml)
[![Core: .NET 4.8 | Three.js 0.187.0 ESM](https://img.shields.io/badge/Core-.NET%204.8%20%7C%20Three.js%200.187.0%20ESM-512BD4.svg?style=flat-square&logo=dotnet)](https://dotnet.microsoft.com/)

---

![QuickLook StepViewer v4.5.1 360-Degree Exploded Turntable & ISO 7200 Overlay](docs/images/v45_turntable_preview.gif)

*Live v4.5.1 capture on a 6-body Planetary Actuator STEP assembly: RealView PBR Studio reflections, Axial-Y Exploded View animation, synchronized telemetry HUD pills, and docked ISO 7200 architectural strip.*  
**720p H.264 Video Demo:** [Watch / Download `v45_turntable_demo.mp4` (360° Turntable & Exploded HUD)](docs/images/v45_turntable_demo.mp4)

---

## What's New in Version 4.6.5

* **Unified 6-Layer `MaterialPipeline` (`L0..L5`):** Eliminates stuck display/analysis modes (`Zebra -> Draft -> Shaded+Edges`), black/disposed meshes, and color-reset `TypeError` failures, with clean `L0+L1` `.GLB` export resolution.
* **True `>= 300°` Feature Classifier & Format-Aware UI:** Rejects partial-arc fillets/notches and `< 12`-sided polygons from Hole counts, determines `isHole` from cylindrical wall normals, and adapts UI panels by file format (`solidworks`, `brep`, `mesh_print`, `pbr_web`) and body count.
* **Local-Clip + 4-Bit Stencil `SectionEngine v2` & Clean Reflections:** Replaces global `renderer.clippingPlanes` with local CAD-only clipping, isolates gizmos/overlays (`userData.isViewportHelper = true`), eliminates hatched floor reflection artifacts, and exposes one synced GTAO switch.
* **`ActiveStateRegistry`, Portal Popovers & Host Accelerator Synergy:** Adds clickable/dismissible `#active-tools-strip` chips, strict 10-step `Esc` unwinding, modal shortcut locking, `<body>` portal popovers layered above `#inspector-drawer`, merged `3D Shaded Sheet 4-View` in 2D Blueprint Studio, non-destructive `Mass` + shell-aware FDM/SLA math, and C# `captureSpace`/`captureArrows` focus synergy plus `stepMetadata` forwarding.

### v4.5.1 Highlights

* **Zero-Overlap ISO 7200 / ISO 128-30 / ASME Y14.3 Capture Sheets:** Deterministic docked `architectural_strip`, `floating_card`, and `clean_studio` sheet modes (`light_paper`, `dark_studio`, `match`), 3 HUD scale tiers (`compact`, `standard`, `large`), calibrated scale bars inside the `TOP` view margin, ISO-E 1st-angle vs ASME-A 3rd-angle symbols, luminance-aware logo backing pills, wrapped multi-material designations, and smart unit mass formatting (`g` / `kg` / `lb`).
* **True ISO-E / ASME-A 4-Up Sheets & Safe-Zone Framing:** Reorders 4-View quadrants automatically to ISO-E (`Front | Left | Top | Isometric`) or ASME-A (`Top | Right | Front | Isometric`), locks shared ISO 5455 orthographic scaling, suppresses floor planes on ortho panels while preserving RealView reflections on Isometric, draws calibrated overall dimensions, and applies `setViewOffset` safe-zone framing for unobstructed Hero PNGs and live `#capture-strip-guide` previews.
* **Synchronized Turntable Video HUD & Multi-View Shot Pack:** Composites real-time angle/explode telemetry pills and the bottom ISO 7200 architectural footer directly into 360-degree `.webm` captures (exported alongside H.264 `.mp4` / `.gif`), forwards layout options across `.zip` Client Shot Packs, and keeps 2D Blueprint Studio's RealView Isometric inset cleanly isolated with live multi-material assembly mass readout.

### v4.5.0 Foundation Highlights
* **Free CAD Trackball Orbit, Zoom-to-Cursor & Non-Destructive Up-Axis Frame:** Gimbal-free quaternion rotation (`Free` / `Turntable`), cursor-anchored zoom, `Normal To` (`N`) face alignment, interactive 3D ViewCube + triad, and `Auto / Y-Up / Z-Up / Flip` floor alignment preserving true raw CAD metrology.
* **RealView Studio v3 & Kawase Blur Reflector:** 5 procedural HDR PMREM environments (`Studio`, `Showroom`, `Dark Steel`, `Warm Workshop`, `Technical White`), environment rotation, Kawase floor blur and reflectivity controls, and WebGL2 GTAO / bilateral SSAO.
* **Dedicated 2D Blueprint Studio (`D`), True Vector PDF 1.4 & Layered R12 `.DXF`:** Fullscreen pan/zoom drawing studio supporting A4/A3/A2 sheets, circular hole `diameter` centermarks and callouts, Hybrid RealView isometric inset, editable ISO 7200 title block with offline `uqr` QR passport, Vector PDF 1.4, and layered AutoCAD R12 `.DXF`.
* **Capture Studio Pro, 360 `.webm` Turntable & `.zip` Client Shot Pack:** Studio/Review/Spec Sheet presets, alpha shadow ground isolation, 360-degree `.webm` turntable recorder, and multi-view `.zip` Client Shot Pack exports.
* **SolidWorks Intelligence, Wall Thickness DFM & 4-Tab Workbench:** Clean-room `.SLDPRT`/`.SLDASM` FeatureManager, mates, configurations, and custom properties; BVH Wall Thickness DFM heatmap; `[` / `]` section nudging; collapsible/resizable right drawer (`320px-480px`); and native Windows host upgrades (`SAVE_FILE` across `.dxf`/`.zip`/`.webm`/`.pdf`, remembered export folder, `"Show in Explorer"` toast action, hardened `"Reveal in Explorer"` / `"Open in CAD"`, and SolidWorks `PreviewPNG` guardrail preview).

---

## Architecture & Highlights (v4.0.0 - v4.5.1)

### 1. Three.js 0.187.0 ESM Architecture, AgX + MSAA SSAO & Persistent WebView2
* **Modular ES2022 + `esbuild` Pipeline (`src/web/`):** Rebuilt the entire viewer from legacy global scripts into JSDoc-checked ES modules (`core/`, `loaders/`, `render/`, `tools/`, `ui/`, `workers/`, and `main.js`) bundled into `Assets/dist/app.bundle.js` with dynamic lazy export chunks (`Assets/dist/chunks/`) and 6 dedicated IIFE Web Workers (`Assets/dist/workers/`).
* **AgX Studio Rendering & Bilateral SSAO:** Upgraded to **Three.js `0.187.0`**, **`three-mesh-bvh@0.10.0`**, and **`fflate@0.8.3`** with `THREE.ColorManagement.enabled = true`, native `THREE.AgXToneMapping`, `THREE.SRGBColorSpace`, and MSAA + depth-aware bilateral Screen-Space Ambient Occlusion.
* **Persistent WebView2 Profile & `ModelCache_v8`:** Uses `%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\WebView2_Profile` to retain OpenCASCADE WASM bytecode compilation, split-store `ModelCache_v8` IndexedDB geometry (`{ normal, vertexColors }` intact), and theme/unit preferences across QuickLook restarts.
* **Instant Viewport & Shadow Synchronization:** Hiding, isolating, ghosting, exploding, or recoloring parts immediately invalidates the shadow map and triggers rendering without moving the camera; removed duplicate sRGB linearization for accurate custom swatches.

![Industrial Dark CAD Workbench with RealView PBR Studio and Model Tree](docs/images/v45_realview_dark_studio.png)

---

### 2. Native SolidWorks Support (`.SLDPRT` & `.SLDASM`) & Grounded Exploded Assemblies
* **Zero-Install SolidWorks Parsing:** Clean-room parser (`solidworksWorker.js`) decodes modern SolidWorks containers and OLE2/`__ZLB` streams, unwinding `DisplayLists` (`uoTempBodyTessData_c` / `uoTempFaceTessData_c`) into 3D meshes with per-body and per-face `COLORREF` appearance colors.
* **Assembly Hierarchy & Sandboxed Sibling Streaming:** Reads `COMPINSTANCETREE` and `swTransform` matrices to load virtual components and external sibling `.SLDPRT` files over a sandboxed same-directory endpoint (`https://cad-stream.local/cad-sibling`), with `PreviewPNG` fallback when cached tessellation is absent.
* **BOM CSV Export & Copy:** One-click `Export BOM CSV` (`SAVE_FILE` with Topmost-safe `SaveFileDialog`) and `Copy BOM` (`COPY_TEXT`) output part counts, dimensions, volumes, and assembly totals with formula-neutralized cells.
* **Grounded, Collision-Free Exploded View (`X`):** Supports 2-stage (`0% -> 25% -> 100%`) Radial and Axial (`X`, `Y`, `Z`) explosion with trajectory guide trails, anchoring the lowest floor-resting component (`minY` invariant) and resolving pairwise AABB overlaps automatically.

![Hero Architectural Strip Capture with Zero-Overlap ISO 7200 Footer and Safe-Zone Framing](docs/images/v45_hero_architectural_strip.png)

---

### 3. Capture-Phase Dual-Plane Quarter-Cut Section (`S`)
* **Direct Whole-Plane & Handle Dragging:** Pointer handlers attach in the `{ capture: true }` phase with relative grab-offset tracking so you can click and drag anywhere on the Primary or Secondary translucent cutting planes (or their top handles) smoothly without fighting `OrbitControls` or causing initial cursor jumps.
* **Disjoint Stencil Bitmasks (`0x01` / `0x02`):** Eliminates cross-plane cap bleeding during Quarter Cuts, paired with `15°` tilt snapping, numeric offset input, and high-contrast Dark & Light handles (Engineering Orange `#F97316` Primary and Electric Sky Blue `#0EA5E9` Secondary).

![Studio Light Workbench with Dual-Plane X+Z Quarter-Cut Section and Per-Body Stencil Caps](docs/images/v45_section_explode_dfm.png)

---

### 4. Smart Measure v2 & 3D Inspection Overhaul (`M`)

* **Single-Click Precision Snapping:** Eliminated duplicate pointer listeners and added `depthTest: false` color-coded 3D snap markers scaled dynamically across `10 mm` to `2000 mm` models (Corner, Midpoint, Cylindrical Hole / Boss Center with rim ring, Edge highlight, Planar Face normal).
* **Live Rubberband & ΔX / ΔY / ΔZ Component Triad:** Moving between Point 1 and Point 2 previews an orange dashed rubberband and viewport-clamped delta readout (`L`, `ΔX`, `ΔY`, `ΔZ`); completed measurements render 3D pins, offset CAD dimension arrows, dashed orthogonal delta triad legs, and persistent camera-tracked `.measure-pin-badge` pills.
* **Pro Inspection Modes:** Includes **Wall Thickness** (BVH inward ray probe), **Min Clearance** (shortest distance between two bodies), **3-Point Angle**, and **Arc / Fillet Radius**.

---

### 5. Draft Analysis (`Pick Face Normal`), Printability & 2D Blueprint Studio (`D`)
* **Draft Angle Heatmap (`Pick Face Normal`):** Click any model face (even when Draft Heatmap is initially off) to set its world normal as the molding pull vector with a 3D pull arrow and Safe (`> 3°`) / Warning (`0° - 3°`) / Undercut (`< 0°`) color shading.
* **BVH Exact Mesh Collision & Volumetric CoM:** Upgrades assembly interference detection to AABB broad-phase + `MeshBVH` narrow-phase triangle intersection, paired with signed-tetrahedron volumetric Center of Mass calculation.
* **3D Printability & Mass/Infill Estimator (`P`):** Overhang heatmap (`15° - 75°`), Open / Non-Manifold boundary edge visualizer, and Mass/Infill presets (`15%`, `20%`, `50%`, `100%`) calculating part mass, 1.75 mm filament length (`m`), UV Resin volume (`mL`), and 1 kg spool usage.
* **2D Blueprint Studio:** Interactive ISO 5457 / ASME Y14.5 4-view drawing preview with BVH-accelerated Hidden Line Removal (dashed hidden edges), First-Angle (`ISO-E`) / Third-Angle (`ASME-A`) toggle, Hybrid RealView 3D shaded inset, live multi-body assembly mass, Metric / Imperial units, and **300 DPI PNG**, **Vector PDF 1.4**, **SVG**, and **Layered R12 DXF** export.

![2D Drafting & Blueprint Studio with ISO-E Projection, RealView 3D Inset & ISO 7200 Title Block](docs/images/v45_blueprint_2d_studio.png)

---

### 6. Capture Studio Pro, 4-Up ISO 7200 Sheets (`K`) & `Ctrl+K` Command Palette
* **3 Dedicated Export Modes & Sheet Styles:** Switch between **Architectural Strip**, **Floating Card**, and **Clean Studio** across **Light Paper**, **Dark Studio**, and **Match Theme** with `1x` / `2x HD` / `4K Ultra` output.
* **ISO-E / ASME-A 4-Up Engineering Sheet & Turntable Video HUD:** Shared ISO 5455 orthographic scaling, overall silhouette dimensions, luminance-aware logo backing pills, QR Part Passport, 360-degree `.webm` turntable overlays, and multi-view `.zip` Client Shot Packs.
* **Reliable Windows Clipboard & Save Dialogs:** File export supports **PNG**, **JPEG**, **WebP**, **WebM**, and **ZIP**, while **Copy Image** automatically converts payloads to PNG for Windows DIB clipboard compatibility and uses a Win32 `CF_DIB` + `PNG` fallback if `OleSetClipboard` returns `0x800401D0`.
* **3D Format Conversion & `Ctrl+K` Launcher:** Convert any loaded model to **Binary STL**, **OBJ**, or **GLB**, or press `Ctrl+K` to search display modes (**Edges**, **Shaded**, **Wireframe**, **HLR**, **Matcap Studio**, **Zebra Stripes**), camera views, and tools.

![4-View ISO-E Engineering Contact Sheet with Zero-Overlap ISO 7200 Title Block & Calibrated Dimensions](docs/images/v45_4view_iso7200_sheet.png)

---

## Supported Formats (11 Families, 14 Extensions)

| Format Family | Extensions | Worker / Parser Pipeline | Capabilities |
| :--- | :--- | :--- | :--- |
| **STEP** | `.step`, `.stp`, `.p21` | `stepWorker.js` + `occt-import-js.wasm` | AP203/AP214/AP242 B-Rep solids, per-face colors, assembly tree, HLR crease edges |
| **IGES** | `.iges`, `.igs` | `stepWorker.js` + `occt-import-js.wasm` | Surface & solid CAD assemblies, multi-body color extraction |
| **OpenCASCADE B-Rep** | `.brep` | `stepWorker.js` + `occt-import-js.wasm` | Native `DBRep_DrawableShape` / `CASCADE Topology` shapes |
| **SolidWorks Part** | `.sldprt` | `solidworksWorker.js` | `DisplayLists` tessellation, per-face `COLORREF` colors, `PreviewPNG` fallback |
| **SolidWorks Assembly** | `.sldasm` | `solidworksWorker.js` + `cad-sibling` | `COMPINSTANCETREE` transforms, virtual & sibling `.SLDPRT` resolution |
| **STL** | `.stl` | `stlWorker.js` + `stlLoader.js` | Binary, padded binary (`<= 512 B`), `"solid "`-header binary, ASCII, VisCAM/Materialise color |
| **3D Manufacturing Format** | `.3mf` | `meshWorker.js` + `fflate` | Compressed OPC package mesh & multi-part colors |
| **Wavefront OBJ** | `.obj` (+ `.mtl`) | `meshWorker.js` | Polygon meshes, groups, sibling material colors |
| **Stanford PLY** | `.ply` | `meshWorker.js` | ASCII and Binary Little-Endian vertex/face meshes |
| **glTF Binary** | `.glb` | `meshWorker.js` | Embedded PBR materials and binary buffers |
| **glTF JSON** | `.gltf` | `meshWorker.js` | Embedded data URI buffers and PBR materials |

---

## Keyboard Shortcuts & Controls

| Shortcut | Action | Description |
| :---: | :--- | :--- |
| **`Spacebar`** | **Preview / Close** | Instant QuickLook preview toggle in Windows Explorer |
| **`Ctrl+K`** | **Command Palette** | Fuzzy search for tools, display modes (`HLR`, `Matcap`, `Zebra`), views, and units |
| **`1` - `4`** | **Standard Views** | Isometric (`1`), Top/Bottom (`2`), Front/Back (`3`), Right/Left (`4`) |
| **`F` / `R`** | **Fit / Reset View** | Auto-fit model or reset to default isometric view |
| **`O` / `U`** | **Projection / Units** | Toggle Orthographic / Perspective (`O`) or Unit selector (`mm`, `cm`, `m`, `in`, `ft`) (`U`) |
| **`E` / `W`** | **Edges / Wireframe** | Toggle crease edges (`E`) or wireframe mesh (`W`) |
| **`B`** | **Bounding Box** | Toggle 3D bounding envelope and axis dimensions |
| **`M`** | **Smart Measure v2** | Snapping, live rubberband, hole diameter, wall thickness, clearance, 3-pt angle, arc R |
| **`S`** | **Section Cut** | Interactive Dual-Plane Quarter-Cut with capture-phase full-plane drag & tilt |
| **`X`** | **Exploded View** | Grounded Radial & Axial X/Y/Z assembly explosion with trajectory trails |
| **`T`** | **Model Tree** | Assembly hierarchy, BOM CSV export, Isolate (`I`), and Ghost X-ray (`G`) |
| **`P` / `A` / `K`** | **Mass / Analysis / Capture** | Physical Properties (`P`), Draft/Overhang/Blueprint (`A`), Capture Studio (`K`) |
| **`C` / Right-Click** | **Clear Active Tool** | Clear active measurement or dismiss tool highlight |
| **`Esc`** | **Hierarchical Close** | Closes Context Menu -> Popover -> Modal -> Palette -> Drawer -> Tool -> Preview |
| **`?`** | **Shortcuts Overlay** | Toggle interactive categorized keyboard shortcuts reference |

---

## Installation

> [!TIP]
> No build tools are required for end users. Download the `.qlplugin` package and open it with QuickLook.

### Method 1: QuickLook One-Click Install (Recommended)
1. **[Download QuickLook.Plugin.StepViewer.qlplugin](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest/download/QuickLook.Plugin.StepViewer.qlplugin)** (and optionally [`QuickLook.Plugin.StepViewer.qlplugin.sha256`](https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest/download/QuickLook.Plugin.StepViewer.qlplugin.sha256) to verify integrity).
2. Select `QuickLook.Plugin.StepViewer.qlplugin` in Windows Explorer and press **Spacebar**.
3. Click **Install**, then restart QuickLook from the system tray icon (**Restart**).
4. Highlight any supported CAD or mesh file and press **Spacebar**.

### Method 2: In-App 1-Click Auto-Updater
When a newer release is published on GitHub:
1. An update pill (`Update to v4.X.X`) appears in the bottom-right HUD (or click the version pill to check manually).
2. Click the info button to inspect release highlights.
3. Click the update button to download, verify the out-of-band SHA-256 checksum, validate archive entries against Zip-Slip/Zip-Bomb limits, and apply with an atomic QuickLook restart.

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
                                     │
                                     ▼
                           QuickLook Host Process
                                     │
                                     ▼
        QuickLook.Plugin.StepViewer (C# .NET Framework 4.8 / WPF)
        ├── StepMetadataParser.cs   (Header & CFBF/OLE2 Validation across 14 extensions)
        ├── WebViewEnvironmentManager.cs (Persistent Profile + CSP + cad-stream.local)
        ├── SnapshotExportService.cs (SaveFileDialog Topmost Guard + Win32 Clipboard DIB/PNG)
        └── PluginUpdateService.cs  (TLS 1.2/1.3 + SHA-256 + Atomic Staging Deployer)
                                     │
         ┌───────────────────────────┼───────────────────────────┐
         │ WebView2 (Chromium Embedded, strict CSP, offline local-first)
         │                           │                           │
  [STL / 3MF / OBJ / PLY / GLB]  [SLDPRT / SLDASM]        [STEP / IGES / BREP]
         │                           │                           │
         ▼                           ▼                           ▼
┌─────────────────────┐  ┌─────────────────────────┐  ┌─────────────────────────┐
│ stlWorker.js &      │  │ solidworksWorker.js     │  │ stepWorker.js           │
│ meshWorker.js       │  │  ├── DisplayLists       │  │  ├── occt-import-js.wasm│
│  ├── Zero-Copy      │  │  ├── COMPINSTANCETREE   │  │  ├── B-Rep Face Colors  │
│  └── Feature Detect │  │  └── PreviewPNG Fallback│  │  └── Crease HLR Edges   │
└────────┬────────────┘  └────────────┬────────────┘  └────────────┬────────────┘
         └────────────────────────────┼────────────────────────────┘
                                      ▼
 ┌─────────────────────────────────────────────────────────────────────────────────┐
 │ Three.js 0.187.0 ESM + esbuild Studio (`Assets/dist/app.bundle.js` + chunks)    │
 │  ├── cadStore.js & modelCache.js (Split-store ModelCache_v8 IndexedDB)          │
 │  ├── rendererCore.js & ssaoPipeline.js (AgX Tone Mapping, Bilateral MSAA SSAO)  │
 │  ├── sectionEngine.js (Capture-phase Dual-Plane Drag + 0x01/0x02 Stencil Caps)  │
 │  ├── explodedView.js (Grounded Lowest-Body Anchor + AABB Collision Separation)  │
 │  ├── measureEngine.js (3D Snaps, Live Rubberband, ΔX/ΔY/ΔZ Triad, Pin Badges)   │
 │  ├── cadAnalysisEngine.js (MeshBVH Collision, Tetrahedron CoM, Draft/Overhang)  │
 │  ├── blueprintSvgEngine.js (BVH HLR Live Studio + 300 DPI PNG / A3 PDF / SVG)   │
 │  └── captureStudioEngine.js & cadInteractionsEngine.js (3-Mode Export, BOM CSV) │
 └─────────────────────────────────────────────────────────────────────────────────┘
```

### Build & Test Commands
```powershell
npm ci
npm run check                        # tsc --noEmit across src/web/
node scripts/build-web.mjs --prod    # esbuild bundle + lazy chunks + 6 IIFE workers
npm test                             # 51 Node.js test suites
dotnet test                          # 555 C# xUnit tests (net48)
powershell -ExecutionPolicy Bypass -File .\pack-plugin.ps1 -Install -RestartQuickLook
```

---

## Security & Verification

* **100% Offline & Local-First:** All CAD parsing, geometry tessellation, HLR projection, QR generation, and snapshot rendering execute locally. No CAD file bytes or telemetry leave your machine (GitHub API is queried only for version update checks).
* **Strict CSP, Shell Guardrails & Sibling Sandboxing:** `script-src` is locked to `'self' https://step-viewer.local` without `'unsafe-inline'`; Windows shell commands (`OPEN_SAVED_FOLDER`, `REVEAL_CURRENT_FILE`, `OPEN_IN_DEFAULT_APP`) ignore untrusted JS paths and allow only validated CAD/export targets; sibling `.SLDASM` part streaming is strictly confined to the active assembly directory.
* **Verified Test Coverage:** **555 C# xUnit tests** (`tests/QuickLook.Plugin.StepViewer.Tests.csproj`) and **51 Node.js ESM/CJS test suites** (`scripts/run-all-node-tests.mjs`), plus automated release packaging CI on `windows-latest`.

---

## License & Attribution

Open-source under the [MIT License](LICENSE).  
Built by **[Mostafa Azimi](https://github.com/Mostafa214)**.
