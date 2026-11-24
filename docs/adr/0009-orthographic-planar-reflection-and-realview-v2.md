# ADR 0009: Orthographic Planar Reflection, Active Viewport Framing, and RealView v2 Studio Pipeline

## Status
Accepted

## Context
STP-Quicklook v3.0 defaults to an `OrthographicCamera` for true 1:1 engineering scale inspection, with a 360 px right-hand Inspector drawer (`#inspector-drawer`) and an interactive cross-section engine. Forensic analysis of v3.0 revealed four graphics and ergonomics limitations:

1. **Broken Left-Tree Camera Offset:** `autoFitCamera()` still contained a legacy left-panel camera-target subtraction (`targetCenter.sub(camRight...)`) from v2.x when the tree was on the left. With the v3.0 unified right-hand Inspector drawer, this pushed the 3D model *toward* the open drawer instead of centering it in the unobstructed canvas, and mutating `controls.target` broke orbiting around the true model center.
2. **Orthographic Planar Reflection Bypass:** Three.js `Reflector.js` relies on Eric Lengyel's oblique near-plane projection matrix modification, which divides by `projectionMatrix.elements[14]`. Because an orthographic projection matrix has `elements[14] === 0`, v3.0 bypassed the reflection pass entirely in Orthographic mode, leaving RealView without its signature SolidWorks planar floor reflection in the default camera mode.
3. **Lack of Studio Presets, Micro-Surface Tactility, and Crevice Depth:** RealView v1 had a single static HDR dome, UV-less STEP/STL/SolidWorks meshes appeared plastically smooth without surface micro-grain, and intricate pockets/fillets lacked screen-space contact occlusion.
4. **Legacy Cyan Arrow/Torus Section Gizmo:** The cross-section manipulator used legacy cyan (`0x38bdf8`) torus collars and center-stabbing arrow shafts that obstructed the model center, lacked dual-plane Quarter-Cut capability, and could not tilt off-axis.

## Decision

### 1. Active Viewport Framing via `camera.setViewOffset`
- Remove the legacy `isTreeActive` target-shift hack in `Assets/js/viewerApp.js`.
- Introduce `setActiveViewportInset(drawerPx)` applying `camera.setViewOffset(w, h, Math.round(drawerPx / 2), 0, w, h)` (and `clearViewOffset()` when `drawerPx <= 0`) to both `orthoCamera` and `perspCamera`.
  - Shifting the projection frustum window right by `+drawerPx / 2` shifts the projected world origin left by `drawerPx / 2` pixels—centering the model dead-center inside `[0, w - drawerPx]` while keeping `controls.target` strictly locked to the geometric center of the model.
  - Smoothly interpolate `_currentViewportInsetPx` over 200 ms inside `animate()` (cubic ease-out) and preserve the inset across `onResize()`, `switchCamera()`, and `autoFitCamera()`.
  - Compute horizontal fit inside `computeSafeCameraDistance()` against `Math.max(240, window.innerWidth - activeDrawerPx)`.
  - Standardize pointer picking on `window.getViewportMouseNDC(clientX, clientY)` using `container.getBoundingClientRect()`, leveraging Three.js `raycaster.setFromCamera()` which automatically unprojects through `camera.projectionMatrixInverse` (including `setViewOffset`).

### 2. True Orthographic + Perspective Planar Reflection (`Reflector.js`)
- Maintain both a `virtualPerspCamera` and a `virtualOrthoCamera` inside `THREE.Reflector`.
- When `camera.isOrthographicCamera`:
  - Mirror camera position, look target, and `up` vector across the reflector plane (`normal`, `reflectorWorldPosition`).
  - Copy `left`, `right`, `top`, `bottom`, `zoom`, `near`, `far`, and active `camera.view` offset (`setViewOffset`) so reflections stay pixel-aligned even when the Inspector drawer is open.
  - Clip below-floor geometry using `renderer.clippingPlanes` (temporarily appending a world-space floor plane inside a `try/finally` block) instead of Lengyel's oblique near-plane matrix division—eliminating `elements[14] === 0` `NaN` failures completely.
- Upgrade `Reflector.ReflectorShader` with `uFadeStart`, `uFadeEnd`, and `uReflectivity` uniforms providing smooth **radial studio fade** plus **vertical distance falloff** with alpha blending (`transparent: true, depthWrite: false`).

### 3. RealView v2 Studio Pipeline (`viewerApp.js` & `materialsEngine.js`)
- **3 Procedural Float16/Float32 HDRI Presets (`setRealViewScene`):**
  - `sw_studio_light`: SolidWorks 3-Point Faded Light studio gradient, overhead softboxes, crisp light reflection, soft PCF shadow.
  - `industrial_dark`: Industrial graphite backdrop, cool-steel key + engineering rim softboxes, dark glossy floor reflection.
  - `showroom`: Dual warm/cool linear ceiling light strips for high-gloss anodized and automotive surfaces.
  - Cache generated PMREM textures per preset and dispose all cached textures on `__cleanupViewer()`.
- **Procedural Triplanar Micro-Surface Maps (`materialsEngine.js`):**
  - Deterministically generate tileable 128×128 normal + roughness `THREE.DataTexture` pairs in memory (`brushed_metal`, `cast_grain`, `carbon_weave`, `matte_polymer`) using periodic value noise / 2×2 twill weave heightfields and periodic Sobel normal derivation.
  - Attach them via a lightweight object-space `onBeforeCompile` triplanar box-projection hook (`vTriObjPos`, `vTriObjNormal`) so UV-less STEP, STL, and SolidWorks meshes exhibit realistic surface tactility with zero stretching and zero texture swimming during exploded-view animation.
- **Auto-Threshold WebGL2 Crevice SSAO (`setSsaoEnabled`):**
  - Implement a WebGL2 `WebGLRenderTarget` + `THREE.DepthTexture` (`DepthStencilFormat` / `UnsignedInt248Type`, preserving stencil buffer for section capping) 8-tap bilateral crevice AO composite pass supporting both orthographic and perspective depth linearization.
  - Auto-enable in RealView when `totalTriangles < 150,000` and auto-disable on heavier assemblies (`>= 150,000`), with manual override via `window.setSsaoEnabled(true | false | null)` and graceful zero-error fallback in headless/WebGL1 environments.

### 4. Precision Section Frame Manipulator, Dual-Plane Quarter Cut & Tilt (`sectionEngine.js`)
- Replace all legacy `0x38bdf8` cyan materials, torus collars, and center-stabbing shafts/cones with a precision CAD frame manipulator:
  - Subtle translucent glass plane (`#F8FAFC` at `0.035` opacity idle, tinting `#EA580C` on hover/drag), crisp hairline frame (`#94A3B8` -> `#F97316`), and 4 Engineering Orange (`#F97316`) L-shaped corner brackets.
  - Top-center edge-mounted machined graphite CNC slider handle with dual minimal `±normal` chevrons and a generous invisible top-edge hit-proxy box.
  - Live `tabular-nums` screen-space HUD drag offset pill (`#sec-drag-hud-pill`) cleanly created on demand and removed on disposal.
- Add `toggleDualSectionPlane(enable, secondaryAxis)` setting dual orthogonal clipping planes (`renderer.clippingPlanes = [plane1, plane2]`) with synchronized two-stage stencil capping and cross-plane shader discarding (`uOtherClipPlane`) to eliminate quarter-cut parity holes, plus `#F97316` cut contour rim highlights.
- Add `setSectionTilt(degrees, { snap })` (`-45°` to `+45°`, `15°` snap helper) using exact Rodrigues normal rotation around the orthogonal tangent axis.

## Consequences
### Positive
- Default Orthographic mode now renders true real-time SolidWorks-grade planar floor reflections with zero `NaN` matrices and smooth radial/vertical falloff.
- Models remain centered in the unobstructed canvas with zero orbit-pivot drift when the Inspector drawer opens or closes.
- UV-less CAD geometry gains physically grounded brushed metal, cast grain, carbon weave, and matte polymer tactility at negligible memory cost (<1 MB shared procedural textures).
- Cross-section inspection supports Quarter-Cut dual planes and tilted oblique sections without obstructing the center of the part.

### Negative
- Enabling both RealView planar reflection and WebGL2 SSAO adds two offscreen render passes per dirty frame; mitigated by on-demand dirty-frame rendering (`requestRender`) and the automatic `< 150,000` triangle SSAO threshold.
