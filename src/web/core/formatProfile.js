/**
 * QuickLook CAD Studio v4.6.5 - Format Profile & Capability Resolver
 * Pure zero-DOM module describing format-specific UI and engine capabilities
 * across SolidWorks, B-Rep, unitless/print mesh, and PBR web asset formats.
 */

export const FORMAT_FAMILIES = Object.freeze({
  SOLIDWORKS: 'solidworks',
  BREP: 'brep',
  MESH_PRINT: 'mesh_print',
  PBR_WEB: 'pbr_web'
});

export const UNITLESS_MESH_FORMATS = new Set(['STL', 'OBJ', 'PLY']);

const SOLIDWORKS_FORMATS = new Set(['SLDPRT', 'SLDASM', 'SLDDRW']);
const BREP_FORMATS = new Set(['STEP', 'STP', 'IGES', 'IGS', 'BREP', 'X_T', 'X_B']);
const MESH_PRINT_FORMATS = new Set(['STL', '3MF', 'OBJ', 'PLY', 'OFF', 'AMF']);
const PBR_WEB_FORMATS = new Set(['GLB', 'GLTF', 'FBX', 'DAE', 'USDZ']);

/**
 * Normalize a format string (accepts leading dot or lowercase).
 * @param {unknown} format
 * @returns {string}
 */
function normalizeFormat(format) {
  if (typeof format !== 'string') return 'STEP';
  const cleaned = format.trim().replace(/^\.+/, '').toUpperCase();
  return cleaned || 'STEP';
}

/**
 * Resolve the broad format family for a file format identifier.
 * @param {unknown} format
 * @returns {'solidworks'|'brep'|'mesh_print'|'pbr_web'}
 */
export function resolveFormatFamily(format) {
  const norm = normalizeFormat(format);
  if (SOLIDWORKS_FORMATS.has(norm)) return FORMAT_FAMILIES.SOLIDWORKS;
  if (BREP_FORMATS.has(norm)) return FORMAT_FAMILIES.BREP;
  if (MESH_PRINT_FORMATS.has(norm)) return FORMAT_FAMILIES.MESH_PRINT;
  if (PBR_WEB_FORMATS.has(norm)) return FORMAT_FAMILIES.PBR_WEB;
  return FORMAT_FAMILIES.BREP;
}

/**
 * Build a frozen capability profile for the currently loaded model.
 * @param {Object} [input]
 * @param {string} [input.format]
 * @param {number} [input.bodyCount]
 * @param {boolean} [input.hasBrepFaces]
 * @param {number} [input.analyticFaceCount]
 * @param {number} [input.detectedFeatureCount]
 * @param {boolean} [input.hasSwFeatures]
 * @param {boolean} [input.hasSwMetadata]
 * @param {boolean} [input.hasSwSavedMass]
 * @param {boolean} [input.hasSwConfigs]
 * @param {number} [input.missingSwPartsCount]
 * @param {boolean} [input.isWatertight]
 * @param {number} [input.openEdgeCount]
 * @param {number} [input.invertedNormalEdges]
 * @param {boolean} [input.hasTextures]
 * @param {boolean} [input.hasStepHeaderMeta]
 */
export function buildFormatProfile(input) {
  const src = input && typeof input === 'object' ? input : {};
  const normFormat = normalizeFormat(src.format);
  const family = resolveFormatFamily(normFormat);
  const bodyCount = Math.max(0, Number.isFinite(Number(src.bodyCount)) ? Math.floor(Number(src.bodyCount)) : 0);
  const isAssembly = bodyCount > 1;
  const isWatertight = typeof src.isWatertight === 'boolean'
    ? src.isWatertight
    : (family === FORMAT_FAMILIES.BREP || family === FORMAT_FAMILIES.SOLIDWORKS);
  const openEdgeCount = Math.max(0, Number.isFinite(Number(src.openEdgeCount)) ? Math.floor(Number(src.openEdgeCount)) : 0);
  const invertedNormalEdges = Math.max(0, Number.isFinite(Number(src.invertedNormalEdges)) ? Math.floor(Number(src.invertedNormalEdges)) : 0);
  const analyticFaceCount = Math.max(0, Number.isFinite(Number(src.analyticFaceCount)) ? Math.floor(Number(src.analyticFaceCount)) : 0);
  const detectedFeatureCount = Math.max(0, Number.isFinite(Number(src.detectedFeatureCount)) ? Math.floor(Number(src.detectedFeatureCount)) : 0);
  const missingSwPartsCount = Math.max(0, Number.isFinite(Number(src.missingSwPartsCount)) ? Math.floor(Number(src.missingSwPartsCount)) : 0);

  const capabilities = Object.freeze({
    showExplode: isAssembly,
    showBom: isAssembly,
    showInterference: isAssembly,
    showMinClearance: isAssembly,
    showPerBodyMass: isAssembly,
    showSwFeaturesInInfo: family === FORMAT_FAMILIES.SOLIDWORKS && Boolean(src.hasSwFeatures),
    showSwConfigsInInfo: family === FORMAT_FAMILIES.SOLIDWORKS && Boolean(src.hasSwConfigs),
    showSwSavedMass: family === FORMAT_FAMILIES.SOLIDWORKS && Boolean(src.hasSwSavedMass || src.hasSwMetadata),
    showSwMissingPartsWarning: family === FORMAT_FAMILIES.SOLIDWORKS && missingSwPartsCount > 0,
    showStepHeaderInInfo: family === FORMAT_FAMILIES.BREP && Boolean(src.hasStepHeaderMeta),
    showMeshHealthBadge: family === FORMAT_FAMILIES.MESH_PRINT || isWatertight === false,
    showSourceUnitScale: UNITLESS_MESH_FORMATS.has(normFormat),
    autoExpand3DPrinting: family === FORMAT_FAMILIES.MESH_PRINT,
    defaultMaterialCategory: family === FORMAT_FAMILIES.MESH_PRINT ? '3D Printing' : 'Aluminum',
    showBrepFacesAccordion: Boolean(src.hasBrepFaces || detectedFeatureCount > 0) && (family !== FORMAT_FAMILIES.MESH_PRINT || analyticFaceCount > 0 || detectedFeatureCount > 0),
    showFeaturesSubtab: Boolean(src.hasBrepFaces || analyticFaceCount > 0 || detectedFeatureCount > 0),
    showGltfMaterialsInInfo: family === FORMAT_FAMILIES.PBR_WEB,
    preferRealViewLighting: family === FORMAT_FAMILIES.PBR_WEB,
    hasTextures: Boolean(src.hasTextures),
    originalColorLabel: `Original ${normFormat} Color`
  });

  return Object.freeze({
    format: normFormat,
    family,
    isAssembly,
    bodyCount,
    isWatertight,
    openEdgeCount,
    invertedNormalEdges,
    capabilities
  });
}

export default buildFormatProfile;
