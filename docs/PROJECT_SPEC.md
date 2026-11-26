# QuickLook CAD Studio — Master Project Specification (v4.0.0)

## 1. Project Vision & Goals
**QuickLook.Plugin.StepViewer** is an open-source preview plugin for [QuickLook](https://github.com/QL-Win/QuickLook) on Windows. It delivers zero-friction, instant 3D CAD, SolidWorks, and mesh inspection for `.step`, `.stp`, `.iges`, `.igs`, `.brep`, `.sldprt`, `.sldasm`, `.stl`, `.3mf`, `.obj`, `.ply`, `.glb`, and `.gltf` files directly in Windows Explorer by highlighting a file and pressing **Spacebar**.

### Target Audience
Mechanical engineers, CNC machinists, toolmakers, 3D printing specialists, and CAD designers who inspect engineering models without waiting 20–45 seconds to launch heavyweight desktop CAD suites.

---

## 2. System Architecture & Tech Stack (v4.0.0)

```
Windows Explorer (Select CAD/Mesh file and press Spacebar)
       │
       ▼
QuickLook Host Process (QuickLook.exe)
       │
       ▼
QuickLook.Plugin.StepViewer (C# .NET Framework 4.8 / WPF)
       │  ├── Plugin.cs (IViewer lifecycle, Prepare, View, Cleanup)
       │  ├── StepMetadataParser.cs (<2ms header/format parser for STEP/IGES/BREP/STL/SolidWorks/Mesh)
       │  ├── WebViewEnvironmentManager.cs (Persistent WebView2 Profile, Virtual Hosts, cad-stream.local)
       │  ├── SnapshotExportService.cs (Hardened PNG/JPG/SVG/PDF & STL/OBJ/GLB export)
       │  ├── PluginUpdateService.cs (TLS 1.2/1.3, 150 MB cap, SHA-256 sidecar, Zip-Bomb/Slip guard, atomic deployer)
       │  ├── IpcContracts.cs (Strict System.Text.Json DTOs + RequestId correlation)
       │  └── StepViewerControl.xaml / .xaml.cs (WPF WebView2 host)
       │
       ▼ Microsoft Edge WebView2 (https://step-viewer.local/viewer.html, Strict CSP)
┌──────────────────────────────────────────────────────────────────────────┐
│ Assets/dist/app.bundle.js (Bundled from src/web/main.js via esbuild)     │
│  ├── Three.js 0.187.0 (ColorManagement, AgXToneMapping, SRGBColorSpace)  │
│  ├── three-mesh-bvh 0.10.0 + MSAA & Bilateral SSAO + RealView v2 HDRI    │
│  ├── Smart Measure v2 (Hole Pitch, Wall Thickness, Clearance, 3-Pt Angle)│
│  ├── Dual-Plane Quarter Cut Section Engine (0x01 / 0x02 Stencil Masks)   │
│  ├── Radial & Axial (X/Y/Z) Exploded Assembly View with Guide Trails     │
│  ├── Assembly Tree, BOM CSV/TSV Export, Appearance Popover & ViewCube    │
│  ├── CAD Analysis (Draft, Overhang Heatmap, Manifold, BVH Collision, CoM)│
│  ├── Capture Studio WYSIWYG Framing + Lazy Model Export Chunk            │
│  ├── Hierarchical Escape Handshake & Persistent ModelCache_v8            │
│  └── Autonomous 1-Click Auto-Updater Widget                              │
└───────────────────────────────────┬──────────────────────────────────────┘
                                    │ Zero-Copy Transferable Web Workers
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Assets/dist/workers/*.js (6 Standalone IIFE Web Workers)                 │
│  ├── stepWorker.js        (OpenCASCADE.js 7.7 MB WASM: STEP/IGES/BREP)   │
│  ├── stlWorker.js         (Binary/ASCII STL + Single-Pass Feature Detect)│
│  ├── solidworksWorker.js  (Clean-room .SLDPRT/.SLDASM DisplayLists/CFBF) │
│  ├── meshWorker.js        (3MF/OBJ/PLY/GLB/GLTF + sibling resolver)      │
│  ├── blueprintWorker.js   (BVH-Accelerated HLR 2D ISO A3 Blueprints)     │
│  └── exportWorker.js      (Off-thread Binary STL / OBJ / GLB serializer) │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Functional Pillars

### A. Multi-CAD & Mesh Format Support (11 Formats)
* **B-Rep CAD (OpenCASCADE.js WASM):** `.step`, `.stp` (AP203/AP214/AP242 with per-face colors), `.iges`, `.igs`, `.brep`.
* **Native SolidWorks (Clean-Room MIT Parser):** `.sldprt`, `.sldasm` (modern block container & legacy OLE2/CFBF `__ZLB` streams, `DisplayLists`, `VisualStates` per-face colors, `COMPINSTANCETREE` transforms, sibling `.SLDPRT` resolution via `cad-stream.local/cad-sibling`, and `PreviewPNG` fallback).
* **Mesh & Additive Formats:** `.stl` (binary & ASCII), `.3mf`, `.obj` (+ `.mtl`), `.ply` (ASCII & binary), `.glb`, `.gltf`.

### B. Smart Measure v2 (`M` key)
* Intelligent snapping to vertices, edge midpoints, and circular hole centers with live $\varnothing$/$R$, edge length, and face area readouts.
* Multi-dimension pinning, BVH Wall Thickness probing, Minimum Clearance between bodies, 3-Point Angle, and 3-Point Arc/Fillet Radius.
* Instant 1-click Metric (`mm`, `cm`, `m`) and Imperial (`in`, `ft`) unit switching (`U` key) via `cadStore`.

### C. Dual-Plane Section View (`S` key)
* X/Y/Z cutting planes with tilt angle (`-45°` to `+45°`, `15°` snap), numeric offset, and Dual-Plane Quarter Cut using disjoint GPU stencil bitmasks (`STENCIL_MASK_PRIMARY = 0x01`, `STENCIL_MASK_SECONDARY = 0x02`).

### D. Exploded Assembly, Model Tree & BOM (`X` / `T` keys)
* Radial and Axial (`X`, `Y`, `Z`) exploded views with dashed guide trails.
* Hierarchical Model Tree with GPU-safe copied highlight buffers, Isolate (`I`), Ghost (`G`), Alt+Hover X-Ray, and CSV/TSV BOM export.

### E. Engineering Analysis, Blueprints & Capture Studio (`A` / `P` / `K` keys)
* Volumetric signed-tetrahedron Center of Mass, BVH exact mesh collision, Draft Angle shader, 3D Printability Overhang Heatmap, and Open/Non-Manifold Edge diagnostics.
* BVH-accelerated HLR 2D Blueprint Studio (First/Third-Angle projection, SVG / 300 DPI PNG / ISO A3 PDF).
* WYSIWYG Capture Studio framing + lazy-loaded 3D model conversion export (Binary STL / OBJ / GLB).

---

## 4. Engineering & Security Non-Negotiables
1. **Host Collision Defense:** `QuickLook.Common.dll` and `Microsoft.Web.WebView2.WinForms.dll` must NEVER ship in `.qlplugin`; `WebView2Loader.dll` ships exclusively under `runtimes\<rid>\native\` (`win-x64`, `win-x86`, `win-arm64`).
2. **Strict CSP & Input Sanitization:** `Assets/viewer.html` enforces strict Content Security Policy with zero inline scripts; all HTML/XML sinks use `src/web/core/sanitize.js`.
3. **Hierarchical Escape Handshake:** `Esc` dismisses active UI layers in order (`Context Menu → Popovers → Modals → Command Palette → Drawer → Tools`) and posts `REQUEST_CLOSE_PREVIEW` to the host only when clean; `Space` closes immediately when no editable input is focused.
4. **Hardened Auto-Updater:** TLS 1.2/1.3 per-handler `HttpClient`, HTTPS GitHub host allowlist on every redirect hop, 150 MB download cap, SHA-256 sidecar verification, Zip-Bomb/Zip-Slip validation, and atomic `.new`/`.bak` staging swap with rollback.
5. **Automated CI Gate:** Every push/PR runs `.github/workflows/ci.yml` (`npm run check`, `npm run build`, `npm test`, `dotnet test`, Release `net48` build, and `pack-plugin.ps1`).
