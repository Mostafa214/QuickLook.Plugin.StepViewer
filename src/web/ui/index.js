/**
 * QuickLook CAD Studio v4 - UI Subsystem Barrel (ES modules)
 */

export { createWorkbenchUI } from './workbenchUiEngine.js';
export { CAD_ICONS, CAD_ICON_NAMES, renderCadIcon } from './cadIcons.js';
export {
  formatBoundingEnvelope,
  computeAssemblyMassAndMaterial,
  resolveCadFormatStandard,
  computeTargetDimensions,
  computeScaleBarSpec,
  createCaptureStudio
} from './captureStudioEngine.js';
export {
  getBodySwatchHex,
  buildFaceHighlightGroupFromBody,
  createAssemblyTree
} from './assemblyTree.js';
export {
  AUTO_COLOR_PALETTE,
  REALVIEW_PBR_DEFAULTS,
  STUDIO_PBR_DEFAULTS,
  MATERIAL_VISUAL_PRESETS,
  linearToSrgbHexString,
  createAppearancePopover
} from './appearancePopover.js';
export {
  DRAG_THRESHOLD_PX,
  HOVER_GHOST_OPACITY,
  computeBodyEnvelopeMm,
  buildBomRows,
  buildBomCsv,
  buildBomTsv,
  createCadInteractions
} from './cadInteractionsEngine.js';
export {
  isNewerVersion,
  extractReleaseHighlights,
  resolveBinaryAssetUrl,
  createAutoUpdater
} from './autoUpdater.js';
