/**
 * QuickLook CAD Studio v4 - Tools Subsystem Barrel (Three.js 0.187.0 ESM)
 * Exports clean factory APIs for Measure, CAD Analysis, Blueprint SVG, and 3D Model Export.
 */

export {
  MEASURE_COLORS,
  computeWorldPerPixel,
  closestPointsBetweenSegments,
  createMeasureEngine
} from './measureEngine.js';

export {
  REFERENCE_PLANES,
  DRAFT_VERTEX_SHADER,
  DRAFT_FRAGMENT_SHADER,
  OVERHANG_VERTEX_SHADER,
  OVERHANG_FRAGMENT_SHADER,
  normalizeDensityToKgPerMm3,
  calculateDraftTicks,
  createCadAnalysisEngine
} from './cadAnalysisEngine.js';

export {
  TITLE_BLOCK_VERSION,
  escapeXml,
  parseJpegDimensions,
  jpegToPdfBytes,
  createBlueprintSvgEngine
} from './blueprintSvgEngine.js';

export {
  arrayBufferToBase64,
  extractCleanMaterialDescriptor,
  cloneCleanMaterial,
  buildCleanExportGroup,
  serializeModelDirect,
  createModelExportEngine
} from './modelExportEngine.js';
