# Developer & AI Agent Handbook (v4.5.0 Continuity & Architectural Guide)

> **FOR FUTURE AI ASSISTANTS & DEVELOPERS:**  
> Read this document, `docs/PROJECT_SPEC.md`, `docs/PROJECT_STATUS.md`, and `GLOSSARY.md` before making architectural changes.

---

## 1. Project Philosophy & Architectural Decisions (The "Why")

### ES Modules + `esbuild` + Three.js 0.187.0 (ADR-0010)
* All browser source code lives in `src/web/` (`core/`, `loaders/`, `render/`, `tools/`, `ui/`, `workers/`, and `main.js`) with `checkJs: true` verified by `npm run check` (`tsc --noEmit`).
* `npm run build` (`scripts/build-web.mjs`) compiles `src/web/main.js` into `Assets/dist/app.bundle.js` with ES module code-splitting (`Assets/dist/chunks/*` for lazy-loaded features like 3D model export) and bundles all 6 standalone IIFE Web Workers into `Assets/dist/workers/`.
* Legacy `Assets/js/`, root `Assets/*Worker.js`, and vendored `Assets/three.min.js` / `OrbitControls.js` have been removed. Only `Assets/viewer.html`, `Assets/css/`, `Assets/occt-import-js.{js,wasm}`, and `Assets/dist/` ship in `.qlplugin`.

### Persistent WebView2 Profile & `ModelCache_v8` (ADR-0011)
* `WebViewEnvironmentManager.cs` uses a single persistent profile at `%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\WebView2_Profile` so IndexedDB `ModelCache_v8` (split `meta` + `payloads` stores, 300 MB / 60-entry LRU cap), OpenCASCADE WASM bytecode cache, and `localStorage` preferences survive across QuickLook restarts.
* `rendererCore.js` persists intact `{ normal, vertexColors }` arrays and metadata to `ModelCache_v8` *before* GPU upload stripping across all 11 supported formats.

### Hierarchical Escape Handshake (ADR-0011)
* `workbenchUiEngine.js` implements a deterministic layered `Esc` dismissal chain (`Context Menu → Popovers → Modals → Command Palette → Inspector Drawer → Active Tools → REQUEST_CLOSE_PREVIEW` to WPF host).
* `Spacebar` immediately closes the preview when no text input is focused (`_isInputFocused` is tracked cleanly on `focusin`/`focusout`).

### Dual-Plane Stencil Bitmasks & SolidWorks Clean-Room Parsing (ADR-0008, ADR-0012)
* `sectionEngine.js` isolates primary (`0x01`) and secondary (`0x02`) section-cap stencil passes so Quarter Cut hatch caps never interfere.
* Native `.SLDPRT`/`.SLDASM` parsing is 100% clean-room MIT JavaScript (`src/web/loaders/solidworksLoader.js`, `solidworksFeatureTree.js`, `solidworksProperties.js`, `src/web/workers/solidworksWorker.js`) using `fflate` and a custom OLE2/CFBF + modern block reader (no `OpenMcdf` dependency).

### Free CAD Orbit, Up-Axis Frame, RealView v3 & Drafting/Capture Pro (ADR-0013)
* `cadOrbitController.js` + `upAxisFrame.js` provide gimbal-free quaternion CAD orbit, zoom-to-cursor, and non-destructive `Y`/`Z` floor alignment while keeping raw CAD metrology intact.
* `realViewEngine.js` + `reflector.js` + `ssaoPipeline.js` drive 5 procedural HDR PMREM studio environments, Kawase floor blur reflections, and WebGL2 GTAO/bilateral SSAO.
* `blueprintCore.js` + `blueprintPdfVector.js` + `blueprintDxfExporter.js` power the fullscreen 2D Blueprint Studio (`D`) with A4/A3/A2 sheets, hole callouts, Hybrid RealView insets, offline `uqr` QR blocks, Vector PDF 1.4, and layered R12 `.DXF` export.
* `captureStudioEngine.js` + `turntableRecorder.js` + `shotPackExporter.js` provide presets, alpha shadow ground isolation, 360 `.webm` turntables, and `.zip` Client Shot Packs backed by `SnapshotExportService.cs` multi-format `SAVE_FILE` and host-bound Explorer/Open-in-CAD IPC.

---

## 2. Build, Test & Release Workflow

### Local Verification Matrix
```powershell
npm ci
npm run check                                                        # tsc --noEmit (0 errors)
npm run build                                                        # esbuild app.bundle + chunks + 6 workers
npm test                                                             # deterministic Node.js ESM & worker suites
dotnet test tests/QuickLook.Plugin.StepViewer.Tests.csproj --verbosity minimal
dotnet build QuickLook.Plugin.StepViewer.csproj -c Release
powershell -ExecutionPolicy Bypass -File .\pack-plugin.ps1           # produces .qlplugin + .qlplugin.sha256
```

### How to Release a New Version
1. Keep versions synchronized across `QuickLook.Plugin.StepViewer.csproj`, `QuickLook.Plugin.Metadata.config`, `package.json`, `src/web/core/cadStore.js`, and `Assets/viewer.html` (verified by `tests/test_version_sync.js` and `pack-plugin.ps1`).
2. Run the full verification matrix above (or `pack-plugin.ps1 -Install -RestartQuickLook` for local smoke testing).
3. Commit and push to `main` (GitHub Actions `.github/workflows/ci.yml` validates the full pipeline on `windows-latest`).
4. Tag `vX.Y.Z` and publish the GitHub Release with both `QuickLook.Plugin.StepViewer.qlplugin` and `QuickLook.Plugin.StepViewer.qlplugin.sha256` attached.

---

## 3. Workspace Discipline & Git Hygiene
1. **Never Commit Build Artifacts:** `bin/`, `obj/`, `*.qlplugin`, `*.qlplugin.sha256`, `dist/`, `node_modules/`, and `Assets/dist/` (generated by `npm run build` / CI) stay clean according to `.gitignore`.
2. **Never Commit Personal CAD Models:** Keep only the minimal test fixtures in `tests/` and `sample_box.step`.
3. **Host Assembly Protection:** `QuickLook.Common.dll` (`<Private>false</Private>`) and `Microsoft.Web.WebView2.WinForms.dll` are stripped by `pack-plugin.ps1`; `WebView2Loader.dll` is packaged strictly inside `runtimes\<rid>\native\`.
