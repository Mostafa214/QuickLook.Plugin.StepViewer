/**
 * QuickLook CAD Studio v4 - Render Subsystem Barrel (Three.js 0.187.0 + three-mesh-bvh 0.10.0)
 * Exports clean typed ESM APIs for all Wave 2A rendering engines.
 */

export {
  configureThreeGlobals,
  applyCadMouseNavigation,
  detectCadFormat,
  watchDevicePixelRatio,
  buildIntactCachePayload,
  createRendererCore
} from './rendererCore.js';

export {
  CadOrbitController,
  createCadOrbitController
} from './cadOrbitController.js';

export {
  UP_AXIS_PRESETS,
  buildPresetFromUpVector,
  resolveUpAxisPreset,
  detectOptimalUpAxis,
  computeFloorFrameForBox,
  createUpAxisController
} from './upAxisFrame.js';

export {
  STANDARD_VIEW_DIRECTIONS,
  getViewportDimensions,
  detectActiveDrawerInsetPx,
  applyViewportInsetToCamera,
  computeSafeCameraDistance,
  createCameraFraming
} from './cameraFraming.js';

export {
  SSAO_AUTO_TRIANGLE_THRESHOLD,
  SSAO_FULLSCREEN_VERTEX_SHADER,
  SSAO_OCCLUSION_FRAGMENT_SHADER,
  SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER,
  shouldBypassSsaoForDisplayMode,
  createSsaoPipeline
} from './ssaoPipeline.js';

export {
  Reflector,
  ReflectorShader
} from './reflector.js';

export {
  REALVIEW_SCENE_PRESETS,
  resolveRealViewPreset,
  buildProceduralHdrEquirectData,
  generatePmremFromProceduralDome,
  createRealViewBackdropTexture,
  createFloorFadeTexture,
  updateKeyLightShadowFrustum,
  createRealViewEngine
} from './realViewEngine.js';

export {
  VALID_DISPLAY_MODES,
  resolveThreeColor,
  getMatcapDisplayMaterial,
  getZebraDisplayMaterial,
  getHlrDisplayMaterial,
  disposeDisplayModeMaterials,
  applyBodyColor,
  createDisplayModes
} from './displayModes.js';

export {
  STENCIL_MASK_PRIMARY,
  STENCIL_MASK_SECONDARY,
  SECTION_THEME_PALETTES,
  getOrthogonalSecondaryAxis,
  getTiltTangentAxis,
  rotateVectorAroundAxis,
  clampSectionTilt,
  snapSectionTilt,
  projectBoxOntoDirection,
  createSectionStencilPassMaterial,
  createSectionHatchCapMaterial,
  createSectionEngine
} from './sectionEngine.js';

export {
  EXPLODE_MODES,
  createExplodedView
} from './explodedView.js';

export {
  VIEWCUBE_FACE_NAMES,
  VIEWCUBE_THEME_PALETTES,
  VIEWCUBE_ORIENTATIONS,
  createViewCubeFaceTexture,
  createViewCubeEngine
} from './viewCubeEngine.js';

export {
  STANDARD_MATERIALS,
  TRIPLANAR_SURFACE_CONFIG,
  TRIPLANAR_SURFACE_TYPES,
  computeTriplanarScale,
  getTriplanarMicroSurfaceMaps,
  attachTriplanarMicroSurface,
  updateTriplanarModelScale,
  disposeTriplanarMicroSurfaceCache,
  clampInfill,
  computePhysicalProperties,
  formatWeightValue,
  formatDensityValue,
  formatDim,
  formatAreaValue,
  formatVolumeValue,
  createMaterialsEngine
} from './materialsEngine.js';
