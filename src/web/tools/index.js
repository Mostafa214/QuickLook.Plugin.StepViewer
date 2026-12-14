/**
 * QuickLook CAD Studio v4.5 - Tools Subsystem Barrel (Three.js 0.187.0 ESM)
 * Exports clean factory APIs for Measure, CAD Analysis, Blueprint SVG, 3D Model Export,
 * 360-Degree Turntable Recorder, and Multi-Angle Client Shot Pack Exporter.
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
  buildVectorPdfBytes,
  buildVectorPdfDataUrl
} from './blueprintPdfVector.js';

export {
  buildBlueprintDxf
} from './blueprintDxfExporter.js';

export {
  arrayBufferToBase64,
  extractCleanMaterialDescriptor,
  cloneCleanMaterial,
  buildCleanExportGroup,
  serializeModelDirect,
  createModelExportEngine
} from './modelExportEngine.js';

export {
  TURNTABLE_CODEC_CANDIDATES,
  selectSupportedWebmMimeType,
  blobToBase64DataUrl,
  createTurntableRecorder
} from './turntableRecorder.js';

export {
  CLIENT_SHOT_PACK_VIEWS,
  SHOT_PACK_VIEW_FILENAMES,
  dataUrlToUint8Array,
  uint8ArrayToBase64,
  buildShotPackSpecsReadme,
  exportClientShotPack
} from './shotPackExporter.js';

export {
  WALL_THICKNESS_COLORS,
  WALL_THICKNESS_VERTEX_SHADER,
  WALL_THICKNESS_FRAGMENT_SHADER,
  createWallThicknessEngine
} from './wallThicknessEngine.js';
