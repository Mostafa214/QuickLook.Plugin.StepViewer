# Project Status Board

## 1. Project Overview & Architecture
- **Repository:** `Mostafa214/QuickLook.Plugin.StepViewer` (Public on GitHub)
- **Current Release:** `v4.6.6` (RealView v4 Optical Reflector & Contact AO, Branchless GTAO, Two-Layer Touchpad, Unified RealView, Divided SW FeatureManager Tree, Interactive 3D Reference Planes, Unified 5-Category `Features` Tree, Capture Safe-Zone Auto-Fit & Complete `MeasureEngine v3` Matrix)
- **Stack:** C# .NET Framework 4.8, WPF, Microsoft Edge WebView2 (Persistent Profile), ES2022 Modules (`src/web/`), `esbuild` 0.28.2, TypeScript 7.0 (`checkJs`), Three.js 0.187.0, `three-mesh-bvh` 0.10.0, `fflate` 0.8.3, OpenCASCADE.js WebAssembly (OCCT 7.7 MB).
- **Core Pattern:** QuickLook Plugin Architecture (`IViewer`), Virtual Host HTTPS Mapping (`https://step-viewer.local/` & `https://cad-stream.local/`), 6 Standalone IIFE Web Workers (`Assets/dist/workers/*.js`), Split-Store IndexedDB Geometry Cache (`ModelCache_v8`) & WASM Bytecode Cache.

---

## 2. Milestone Progress Matrix
| Phase | Slice Name | Status | Key Deliverables | Verified Command | Completed Date |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1–18** | v1.0.0 – v1.1.0 Foundation & Core CAD Tools | DONE | `Plugin.cs`, `StepViewerControl`, Smart Measure, Section, Explode, Model Tree, HLR, Auto-Updater | `pack-plugin.ps1` | 2026-10-19 |
| **19–26** | v2.0.0 Unified Engineering Workbench & Hardening | DONE | `IpcContracts.cs`, C# service decomposition, xUnit harness, Dark Workbench UI | `dotnet test` | 2026-11-10 |
| **27–32** | v3.0.0 – v3.0.2 Multi-Format, SolidWorks & RealView | DONE | `.SLDPRT`/`.SLDASM` clean-room parser, `.3mf`/`.obj`/`.ply`/`.glb`, BVH HLR Blueprints, RealView v2 | `dotnet test` + Node suites | 2026-11-19 |
| **33** | v4.0.0 Wave 1: C# Host Overhaul & Persistent Profile | DONE | Persistent WebView2 Profile, `RequestId` IPC, hardened `PluginUpdateService`, `pack-plugin.ps1` SHA-256 | `dotnet test` | 2026-11-26 |
| **34** | v4.0.0 Wave 1B–2: Core ESM, Loaders, Render & Tools | DONE | `src/web/{core,loaders,render,tools,workers}/*`, Three.js 0.187.0, AgX + MSAA SSAO, Dual-Plane Stencil Bitmasks, `ModelCache_v8` | `npm run check && npm run build` | 2026-11-26 |
| **35** | v4.0.0 Wave 3: ESM Workbench UI & Hierarchical Esc | DONE | `src/web/ui/*`, all 8 toolbar controls & pro tools, Capture Studio framing, strict CSP `Assets/viewer.html` | `node tests/test_v4_ui_wiring.js` | 2026-11-26 |
| **36** | v4.0.0 Wave 4: Unified `main.js`, Legacy Cleanup, CI & Docs | DONE | `src/web/main.js`, deleted `Assets/js/` & root workers, `.github/workflows/ci.yml`, full Node + C# test migration & docs sync | Full CI verification matrix | 2026-11-26 |
| **37–41** | v4.5.0 Waves 1–5: Orbit/Up-Axis, RealView v3, 2D Blueprint Studio, Capture Pro, SW Intelligence, DFM & Host Upgrades | DONE | `cadOrbitController.js`, `upAxisFrame.js`, `realViewEngine.js`, `blueprintPdfVector.js`, `blueprintDxfExporter.js`, `turntableRecorder.js`, `shotPackExporter.js`, `solidworksFeatureTree.js`, `solidworksProperties.js`, `wallThicknessEngine.js`, `SnapshotExportService.cs`, `StepMetadataParser.cs` | 40 Node suites + 525 C# tests + `pack-plugin.ps1` | 2026-12-14 |
| **42** | v4.5.1 Wave 6 (`T16–T19`): Zero-Overlap ISO 7200 Sheets, Turntable Video HUD, ISO-E/ASME-A 4-View Alignment & Live WebGL2 Media | DONE | `captureOverlays.js`, `turntableRecorder.js`, `shotPackExporter.js`, `captureStudioEngine.js`, `blueprintCore.js`, `blueprintSvgEngine.js`, `viewer.html`, `viewer.css`, `docs/images/v45_*` | 41 Node suites + 525 C# tests + `pack-plugin.ps1` | 2026-12-14 |
| **43–47** | v4.6.5 Waves 1–5 (`T20–T30`): `MaterialPipeline`, `>= 300°` Feature Classifier, `SectionEngine v2`, `MeasureEngine v2`, `WallThickness v2`, Unified `Mass`/FDM/SLA, `BrandingStore`/4-View Blueprint, Portal Workbench & C# Host Synergy | DONE | `materialPipeline.js`, `activeStateRegistry.js`, `formatProfile.js`, `brandingStore.js`, `sectionEngine.js`, `measureEngine.js`, `wallThicknessEngine.js`, `materialsEngine.js`, `IpcContracts.cs`, `StepViewerControl.xaml.cs`, `ADR-0014` | 51 Node suites + 555 C# tests + `pack-plugin.ps1` | 2026-12-23 |
| **48–50** | v4.6.6 Waves 1–3 (`T31–T36`): RealView v4 Optical Reflector & Contact AO, Branchless GTAO (zero `X3595`), Two-Layer Touchpad, Unified RealView, SW FeatureManager Tree, `Taubin` Feature Extraction & `MeasureEngine v3` Matrix | DONE | `reflector.js`, `realViewEngine.js`, `ssaoPipeline.js`, `cadOrbitController.js`, `solidworksFeatureTree.js`, `arcFeatureFitter.js`, `meshFeatureDetector.js`, `stepWorker.js`, `measureEngine.js`, `assemblyTree.js`, `workbenchUiEngine.js` | 55 Node suites + 555 C# tests + Live GPU QA + `pack-plugin.ps1` | 2026-12-24 |
| **51–52** | v4.6.6 Waves 4–5 (`T37–T40`): Interactive 3D Reference Geometry, Capture OBB Safe-Zone Auto-Fit, Unified 5-Category `Features` Catalog & UI, Divided SW Tree, Showcase `README.md`, Multi-Feature Media & GitHub Release | DONE | `referenceGeometryEngine.js`, `detectedFeaturesCatalog.js`, `captureStudioEngine.js`, `PluginUpdateService.cs`, `formatProfile.js`, `assemblyTree.js`, `workbenchUiEngine.js`, `main.js`, `docs/images/v466_*.png`, `README.md` | 58 Node suites + 555 C# tests + Live GPU QA + `pack-plugin.ps1` | 2026-12-24 |

---

## 3. Current State & Active Context
- **Version Synchronized at `v4.6.6`** across `QuickLook.Plugin.StepViewer.csproj`, `QuickLook.Plugin.Metadata.config`, `package.json`, `src/web/core/cadStore.js`, and `Assets/viewer.html` (enforced by `tests/test_version_sync.js` and `pack-plugin.ps1`).
- **Build & Bundle Layout:**
  - `npm run check`: `tsc --noEmit` over `src/web/**/*.js` (0 errors).
  - `npm run build`: `scripts/build-web.mjs` emits `Assets/dist/app.bundle.js`, lazy chunks (`Assets/dist/chunks/*`), and 6 IIFE workers (`Assets/dist/workers/{step,stl,solidworks,mesh,blueprint,export}Worker.js`).
- **CI/CD:** `.github/workflows/ci.yml` runs on `windows-latest` (Node 22 + .NET 8 SDK targeting `net48`), executing type-check, web build, Node test suites, C# xUnit tests, Release build, and `pack-plugin.ps1` artifact verification.
- **Core Architecture Memory:**
  - `docs/PROJECT_SPEC.md`: Master project specification (`v4.0.0`).
  - `docs/DEVELOPER_HANDBOOK.md`: Architectural guide & release workflow (`v4.0.0`).
  - `docs/adr/`: Architecture Decision Records (`0001` through `0014`).
  - `GLOSSARY.md`: Standard domain language including Persistent WebView2 Profile, Hierarchical Escape Handshake, Dual-Plane Stencil Bitmask, and ES Module Lazy Chunking.

---

## 4. Verification Commands
```powershell
npm run check
npm run build
npm test
dotnet test tests/QuickLook.Plugin.StepViewer.Tests.csproj --verbosity minimal
dotnet build QuickLook.Plugin.StepViewer.csproj -c Release
powershell -ExecutionPolicy Bypass -File .\pack-plugin.ps1
```
