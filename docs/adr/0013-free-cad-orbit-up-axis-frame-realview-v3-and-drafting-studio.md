# ADR 0013: Free CAD Orbit, Up-Axis Coordinate Frame, RealView v3, and 2D Drafting Studio

## Status
Accepted (STP-Quicklook v4.5.0)

## Context
Four structural constraints limited engineering inspection and presentation workflows in v4.0.0:
1. **Gimbal-Locked Euler Turntable Orbit & Up-Axis Mutation:** Standard `OrbitControls` restricts polar angle (`[0, pi]`) and cannot invert smoothly past `+/-180 deg` around arbitrary poles; meanwhile, baking a `Y`-up vs `Z`-up orientation shift into raw mesh vertices corrupts native CAD `(X, Y, Z)` metrology and section plane coordinates.
2. **Sharp Planar Reflection Artifacts & WebGL2 Rendering Fidelity:** Mirror-sharp planar floor reflections lacked distance-dependent blur, multi-environment studio presets, and screen-space GTAO contact shading.
3. **2D Blueprint Export Fidelity & Capture Automation:** Engineering drawings relied on rasterized/SVG output inside a side pane without interactive pan/zoom, A4/A3/A2 paper sizes, hole diameter callouts, Hybrid RealView isometric insets, true vector PDF 1.4, or layered R12 `.DXF` export; Capture Studio lacked offline QR (`uqr`) passports, 360-degree `.webm` turntables, and multi-view `.zip` client shot packs.
4. **SolidWorks Intelligence, Wall Thickness DFM & Windows Host Ergonomics:** Native `.SLDPRT`/`.SLDASM` inspections needed clean-room FeatureManager tree, mate, configuration, and custom property extraction; DFM inspection lacked mesh-wide wall thickness heatmaps; and the C# `.NET 4.8` host needed multi-format `SAVE_FILE` (`.dxf`, `.zip`, `.webm`, `.pdf`, `.svg`, `.csv`, `.tsv`, `.png`, `.jpg`, `.webp`, `.stl`, `.obj`, `.glb`), remembered export directories, hardened shell commands (`OPEN_SAVED_FOLDER`, `REVEAL_CURRENT_FILE`, `OPEN_IN_DEFAULT_APP`), and large SolidWorks `PreviewPNG` guardrail thumbnails.

## Decision
1. **Free CAD Trackball Orbit & Non-Destructive Up-Axis Frame (`cadOrbitController.js`, `upAxisFrame.js`):**
   - Implement a quaternion trackball orbit controller (`free` mode default + `turntable` toggle) with zoom-to-cursor raycasting and smooth `Normal To` (`N`) face orientation.
   - Apply Up-Axis (`auto` / `Y` / `Z` / `flip`) solely on a visual wrapper group (`modelGroup` rotation/ground alignment) while keeping native mesh vertex coordinates and metrology (`measureEngine.js`, `sectionEngine.js`, `blueprintCore.js`) strictly truthful to source CAD coordinates.
2. **RealView Studio v3 (`realViewEngine.js`, `reflector.js`, `ssaoPipeline.js`):**
   - Provide 5 procedural studio PMREM presets (`studio`, `showroom`, `dark_steel`, `warm_workshop`, `technical_white`), Kawase multi-pass blurred floor reflector with persistent in-place clipping plane updates (zero per-frame shader recompiles), and WebGL2 GTAO / bilateral SSAO compositing.
3. **Dedicated 2D Drafting Studio & Pro Capture (`blueprintCore.js`, `blueprintPdfVector.js`, `blueprintDxfExporter.js`, `captureStudioEngine.js`, `turntableRecorder.js`, `shotPackExporter.js`):**
   - Build a fullscreen 2D Blueprint Studio (`D`) with Pan/Zoom, A4/A3/A2 paper sizes, circle/hole `diameter` detection and centermarks, Hybrid RealView isometric inset, editable ISO 7200 title block + `uqr` QR passport, true vector PDF 1.4 (`blueprintPdfVector.js`), and layered AutoCAD R12 `.DXF` (`blueprintDxfExporter.js`).
   - Add Capture Studio Pro presets, alpha shadow ground isolation, 360-degree `.webm` turntable recording, and `.zip` client shot packs (`fflate`).
4. **Clean-Room SolidWorks Intelligence, Wall Thickness DFM & Hardened C# Host (`solidworksFeatureTree.js`, `solidworksProperties.js`, `wallThicknessEngine.js`, `SnapshotExportService.cs`, `StepViewerControl.xaml.cs`, `StepMetadataParser.cs`):**
   - Decode SolidWorks FeatureManager history, assembly mates, configurations, and summary/custom properties cleanly into a 4-tab Model Tree (`Bodies`, `SW`, `Holes`, `Props`).
   - Compute whole-mesh BVH inward-ray wall thickness heatmaps (`wallThicknessEngine.js`) and dual-plane section snapping/nudging (`[`/`]`).
   - Expand `SAVE_FILE` allowlist and size caps (`.webm` up to 128 MB, binary/DXF up to 64 MB, text up to 16 MB), remember `_lastExportDirectory` in `%LOCALAPPDATA%\QuickLook.Plugin.StepViewer\export_settings.json`, post `FILE_SAVED` for `"Show in Explorer"` toast actions, bind `OPEN_SAVED_FOLDER` / `REVEAL_CURRENT_FILE` / `OPEN_IN_DEFAULT_APP` strictly to host-recorded validated paths, and extract SolidWorks `PreviewPNG` thumbnails (`<= 4 MB`) for the large-file guardrail overlay.

## Consequences
- **Positive:** Gimbal-free 3D inspection, truthful metrology under any up-axis orientation, publication-grade 2D CAD drafting exports (PDF 1.4 + R12 DXF), comprehensive SolidWorks metadata visibility, and secure Windows shell integration without relaxing release security boundaries.
- **Trade-offs:** Adds modular ES chunks (`turntableRecorder.js`, `shotPackExporter.js`, `blueprintPdfVector.js`, `blueprintDxfExporter.js`) and additional C# host validation surface covered by 41 Node.js test suites and 525 C# xUnit tests.
