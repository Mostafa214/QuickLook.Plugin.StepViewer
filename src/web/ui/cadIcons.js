/**
 * QuickLook CAD Studio - Bespoke Technical CAD Icon Library (ES module)
 * Crisp 16x16 multi-tone inline vector glyphs for FeatureManager & Assembly trees.
 * Uses CSS theme tokens calibrated for Industrial Dark and Studio Light.
 */

/** @typedef {'part'|'assembly'|'subassembly'|'solidBody'|'surfaceBody'|'sketch'|'extrudeBoss'|'extrudeCut'|'revolve'|'sweep'|'loft'|'fillet'|'chamfer'|'holeWizard'|'shell'|'pattern'|'mirror'|'rib'|'draft'|'plane'|'origin'|'mateCoincident'|'mateConcentric'|'mateDistance'|'config'|'suppressed'|'folder'|'holeFeature'|'cylinderFeature'|'material'} CadIconName */

const SVG_ATTRS = 'width="16" height="16" viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

/**
 * Build a complete 16x16 inline SVG string.
 * @param {string} inner
 * @param {number} [size=16]
 * @param {string} [className='']
 * @returns {string}
 */
function wrapSvg(inner, size = 16, className = '') {
  const px = Number.isFinite(size) && size > 0 ? Math.round(size) : 16;
  const cls = className ? ` class="${className}"` : '';
  return `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls}>${inner}</svg>`;
}

/** @type {Record<CadIconName, string>} */
const RAW_ICON_BODIES = {
  part:
    '<polygon points="8,1.75 13.5,4.75 8,7.75 2.5,4.75" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.22" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<polygon points="2.5,4.75 8,7.75 8,14.25 2.5,11.25" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.10" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<polygon points="8,7.75 13.5,4.75 13.5,11.25 8,14.25" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.16" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>',

  assembly:
    '<polygon points="5.5,1.75 9.5,3.75 5.5,5.75 1.5,3.75" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.24" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<path d="M1.5 3.75v5.25l4 2v-5.25" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<polygon points="10.5,6.25 14.5,8.25 10.5,10.25 6.5,8.25" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.26" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<polygon points="6.5,8.25 10.5,10.25 10.5,14.25 6.5,12.25" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.14" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<polygon points="10.5,10.25 14.5,8.25 14.5,12.25 10.5,14.25" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.20" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  subassembly:
    '<rect x="2" y="2.25" width="6.5" height="6.5" rx="1" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.18" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<rect x="7.5" y="7.25" width="6.5" height="6.5" rx="1" fill="var(--token-cad-plane, #93C5FD)" fill-opacity="0.20" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.2"/>' +
    '<path d="M5.25 5.5h3.5v3.5" stroke="var(--token-accent, #EA580C)" stroke-width="1.2"/>',

  solidBody:
    '<polygon points="8,2 13.25,5 8,8 2.75,5" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.28" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<polygon points="2.75,5 8,8 8,14 2.75,11" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.14" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<polygon points="8,8 13.25,5 13.25,11 8,14" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.20" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>',

  surfaceBody:
    '<path d="M2.25 10.75C4 6.5 7 5.5 13.75 3.75c-.75 4.25-2.5 7-5.75 8.5-2.25 1-4.25.25-5.75-1.5Z" fill="var(--token-cad-plane, #93C5FD)" fill-opacity="0.18" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.25"/>' +
    '<path d="M4.25 8.25c2.25-.75 5-1.25 8.25-1.5" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1" stroke-dasharray="1.5 1.5"/>' +
    '<path d="M7.75 5.25c-.25 2.5-.5 4.75-1 7.25" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1"/>',

  sketch:
    '<rect x="2.5" y="4.5" width="7.5" height="9" rx="0.75" fill="var(--token-cad-sketch, #34D399)" fill-opacity="0.12" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.25"/>' +
    '<circle cx="10.25" cy="5.75" r="3.25" fill="var(--token-cad-sketch, #34D399)" fill-opacity="0.16" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.25"/>' +
    '<path d="M6.25 2.5v11.5M1.5 9h11.5" stroke="var(--token-cad-sketch, #34D399)" stroke-width="0.9" stroke-dasharray="1.5 1.5"/>',

  extrudeBoss:
    '<polygon points="3,10.5 8,8 13,10.5 8,13" fill="var(--token-cad-sketch, #34D399)" fill-opacity="0.22" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.15"/>' +
    '<polygon points="4,4.75 8,2.75 12,4.75 8,6.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.28" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<path d="M4 4.75v4.25M12 4.75v4.25M8 6.75v4.25" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<path d="M8 1.5v2.75M6.75 2.75L8 1.5l1.25 1.25" stroke="var(--token-accent, #EA580C)" stroke-width="1.15"/>',

  extrudeCut:
    '<polygon points="2.5,4.25 8,2 13.5,4.25 13.5,11.75 8,14 2.5,11.75" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.14" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<polygon points="5.25,4.25 8,3 10.75,4.25 8,5.5" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.30" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.15"/>' +
    '<path d="M5.25 4.25v4.25l2.75 1.25 2.75-1.25V4.25" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.15" stroke-dasharray="1.5 1.2"/>' +
    '<path d="M8 5.75v3.5M6.75 8L8 9.25 9.25 8" stroke="var(--token-accent, #EA580C)" stroke-width="1.2"/>',

  revolve:
    '<line x1="8" y1="1.75" x2="8" y2="14.25" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.15" stroke-dasharray="2 1.5"/>' +
    '<path d="M10.5 3.5h2.25v9H10.5" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.22" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.25"/>' +
    '<path d="M5.25 4.5C3.5 5.25 2.5 6.5 2.5 8s1 2.75 2.75 3.5" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.25"/>' +
    '<path d="M4.75 10.25L5.5 11.75l-1.5.25" stroke="var(--token-accent, #EA580C)" stroke-width="1.15"/>',

  sweep:
    '<path d="M3 13C3 9.25 6.5 8.5 8 7.5S13 6.25 13 3" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.2" stroke-dasharray="1.75 1.5"/>' +
    '<path d="M2.25 11.25C3.25 7.5 6.75 7 8 6s3.25-1.25 3.75-3.5l2 1C12.75 7.25 9.25 8 8 9s-3.5 1.25-3.75 4.25Z" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.20" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<circle cx="3.25" cy="12.5" r="1.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.35" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.1"/>',

  loft:
    '<ellipse cx="8" cy="3.5" rx="3.25" ry="1.35" fill="var(--token-cad-sketch, #34D399)" fill-opacity="0.22" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.2"/>' +
    '<polygon points="2.25,11.5 5,9.75 11,9.75 13.75,11.5 11,13.5 5,13.5" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.20" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<path d="M4.75 3.75C4 6.5 3.25 8.5 2.25 11.5M11.25 3.75c.75 2.75 1.5 4.75 2.5 7.75" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  fillet:
    '<path d="M2.5 13.5V7.75A5.25 5.25 0 0 1 7.75 2.5h5.75" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.35"/>' +
    '<path d="M2.5 7.75V2.5h5.25" stroke="var(--token-text-muted, #94A3B8)" stroke-width="1" stroke-dasharray="1.5 1.5"/>' +
    '<path d="M8.5 13.5V9.25A1.25 1.25 0 0 1 9.75 8h3.75" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<path d="M4.25 4.25l2.5 2.5" stroke="var(--token-accent, #EA580C)" stroke-width="1.2"/>',

  chamfer:
    '<polygon points="2.5,13.5 2.5,7.25 7.25,2.5 13.5,2.5 13.5,13.5" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.16" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.25"/>' +
    '<line x1="2.5" y1="7.25" x2="7.25" y2="2.5" stroke="var(--token-accent, #EA580C)" stroke-width="1.5"/>' +
    '<path d="M2.5 7.25V2.5h4.75" stroke="var(--token-text-muted, #94A3B8)" stroke-width="1" stroke-dasharray="1.5 1.5"/>',

  holeWizard:
    '<path d="M2 3.5h3.25l1.5 2v6.75h2.5V5.5l1.5-2H14v9.75H2V3.5Z" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.18" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<line x1="8" y1="1.75" x2="8" y2="14.25" stroke="var(--token-accent, #EA580C)" stroke-width="1.15" stroke-dasharray="2 1.4"/>' +
    '<path d="M5.25 3.5h5.5" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.25"/>',

  shell:
    '<polygon points="2.5,3 13.5,3 13.5,13.25 2.5,13.25" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.14" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<polyline points="4.75,3 4.75,11 11.25,11 11.25,3" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.18" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  pattern:
    '<rect x="2.25" y="2.25" width="4.75" height="4.75" rx="0.75" fill="var(--token-accent, #EA580C)" fill-opacity="0.32" stroke="var(--token-accent, #EA580C)" stroke-width="1.25"/>' +
    '<rect x="9" y="2.25" width="4.75" height="4.75" rx="0.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.16" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<rect x="2.25" y="9" width="4.75" height="4.75" rx="0.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.16" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<rect x="9" y="9" width="4.75" height="4.75" rx="0.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.16" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  mirror:
    '<line x1="8" y1="1.75" x2="8" y2="14.25" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.3" stroke-dasharray="2 1.5"/>' +
    '<polygon points="2.25,5.25 6,3.5 6,12.5 2.25,10.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.24" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<polygon points="13.75,5.25 10,3.5 10,12.5 13.75,10.75" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.12" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  rib:
    '<polyline points="2.5,2.5 2.5,13.5 13.5,13.5" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.4"/>' +
    '<polygon points="4.5,11.5 4.5,4.25 11.75,11.5" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.28" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.25"/>',

  draft:
    '<polygon points="4.25,3.25 11.75,3.25 13.5,13.25 2.5,13.25" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.18" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.25"/>' +
    '<line x1="2.5" y1="3.25" x2="2.5" y2="13.25" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1" stroke-dasharray="1.5 1.5"/>' +
    '<path d="M8 10.5V5.25M6.5 6.75L8 5.25l1.5 1.5" stroke="var(--token-accent, #EA580C)" stroke-width="1.2"/>',

  plane:
    '<polygon points="4.5,2.75 13.75,4.25 11.5,13.25 2.25,11.75" fill="var(--token-cad-plane, #93C5FD)" fill-opacity="0.20" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.25"/>' +
    '<circle cx="4.5" cy="2.75" r="0.9" fill="var(--token-accent, #EA580C)"/>' +
    '<circle cx="11.5" cy="13.25" r="0.9" fill="var(--token-accent, #EA580C)"/>',

  origin:
    '<path d="M6.5 9.5V2.75M5.25 4L6.5 2.75 7.75 4" stroke="var(--token-cad-sketch, #34D399)" stroke-width="1.3"/>' +
    '<path d="M6.5 9.5h6.75M12 8.25L13.25 9.5 12 10.75" stroke="var(--token-accent, #EA580C)" stroke-width="1.3"/>' +
    '<path d="M6.5 9.5l-3.75 3.75M2.75 11.5v1.75H4.5" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.3"/>' +
    '<circle cx="6.5" cy="9.5" r="1.4" fill="var(--token-accent, #EA580C)"/>',

  mateCoincident:
    '<rect x="2" y="3.5" width="5" height="9" rx="0.75" fill="var(--token-cad-mate, #A78BFA)" fill-opacity="0.24" stroke="var(--token-cad-mate, #A78BFA)" stroke-width="1.2"/>' +
    '<rect x="9" y="3.5" width="5" height="9" rx="0.75" fill="var(--token-cad-mate, #A78BFA)" fill-opacity="0.14" stroke="var(--token-cad-mate, #A78BFA)" stroke-width="1.2"/>' +
    '<line x1="8" y1="2" x2="8" y2="14" stroke="var(--token-accent, #EA580C)" stroke-width="1.4"/>',

  mateConcentric:
    '<circle cx="8" cy="8" r="5.5" fill="var(--token-cad-mate, #A78BFA)" fill-opacity="0.16" stroke="var(--token-cad-mate, #A78BFA)" stroke-width="1.25"/>' +
    '<circle cx="8" cy="8" r="2.5" fill="var(--token-cad-plane, #93C5FD)" fill-opacity="0.24" stroke="var(--token-accent, #EA580C)" stroke-width="1.25"/>' +
    '<circle cx="8" cy="8" r="0.75" fill="var(--token-accent, #EA580C)"/>',

  mateDistance:
    '<line x1="3" y1="2.75" x2="3" y2="13.25" stroke="var(--token-cad-mate, #A78BFA)" stroke-width="1.5"/>' +
    '<line x1="13" y1="2.75" x2="13" y2="13.25" stroke="var(--token-cad-mate, #A78BFA)" stroke-width="1.5"/>' +
    '<path d="M5 8h6M6.25 6.5L4.75 8l1.5 1.5M9.75 6.5L11.25 8l-1.5 1.5" stroke="var(--token-accent, #EA580C)" stroke-width="1.2"/>',

  config:
    '<rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.25" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.14" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>' +
    '<line x1="2.25" y1="6.25" x2="13.75" y2="6.25" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.1"/>' +
    '<polygon points="8,7.75 10.25,9.75 8,11.75 5.75,9.75" fill="var(--token-accent, #EA580C)" stroke="var(--token-accent, #EA580C)" stroke-width="0.9"/>',

  suppressed:
    '<rect x="3" y="3" width="10" height="10" rx="1.25" stroke="var(--token-text-muted, #94A3B8)" stroke-width="1.2" stroke-dasharray="2 1.6"/>' +
    '<line x1="2.5" y1="13.5" x2="13.5" y2="2.5" stroke="var(--token-text-muted, #94A3B8)" stroke-width="1.35"/>',

  folder:
    '<path d="M2 4.25c0-.55.45-1 1-1h3.25l1.25 1.5H13c.55 0 1 .45 1 1v6.5c0 .55-.45 1-1 1H3c-.55 0-1-.45-1-1v-8Z" fill="var(--token-cad-feature, #FBBF24)" fill-opacity="0.18" stroke="var(--token-cad-feature, #FBBF24)" stroke-width="1.2"/>',

  holeFeature:
    '<circle cx="8" cy="8" r="4.75" fill="var(--token-cad-plane, #93C5FD)" fill-opacity="0.16" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.25"/>' +
    '<path d="M8 1.75v12.5M1.75 8h12.5" stroke="var(--token-accent, #EA580C)" stroke-width="1" stroke-dasharray="1.6 1.4"/>' +
    '<path d="M4.75 11.25l6.5-6.5" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1.1"/>',

  cylinderFeature:
    '<ellipse cx="8" cy="4" rx="4.25" ry="1.75" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.24" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<path d="M3.75 4v8c0 .97 1.9 1.75 4.25 1.75s4.25-.78 4.25-1.75V4" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.12" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.2"/>' +
    '<line x1="8" y1="2.25" x2="8" y2="14.5" stroke="var(--token-cad-plane, #93C5FD)" stroke-width="1" stroke-dasharray="1.6 1.4"/>',

  material:
    '<circle cx="8" cy="8" r="5.5" fill="var(--token-cad-body, #60A5FA)" fill-opacity="0.22" stroke="var(--token-cad-body, #60A5FA)" stroke-width="1.25"/>' +
    '<path d="M4.6 6.2a4 4 0 0 1 4.1-2.4" stroke="var(--token-text-primary, #F8FAFC)" stroke-width="1.2"/>' +
    '<path d="M8 13.5a5.5 5.5 0 0 0 5.5-5.5c-1.8 1.2-3.7 1.8-5.5 1.8S4.3 9.2 2.5 8A5.5 5.5 0 0 0 8 13.5Z" fill="var(--token-accent, #EA580C)" fill-opacity="0.28"/>'
};

/** @type {Readonly<Record<CadIconName, string>>} */
export const CAD_ICONS = Object.freeze(
  /** @type {Record<CadIconName, string>} */ (
    Object.fromEntries(
      Object.entries(RAW_ICON_BODIES).map(([key, body]) => [key, `<svg ${SVG_ATTRS}>${body}</svg>`])
    )
  )
);

/** @type {readonly CadIconName[]} */
export const CAD_ICON_NAMES = Object.freeze(/** @type {CadIconName[]} */ (Object.keys(RAW_ICON_BODIES)));

/**
 * Render a 16x16 technical CAD icon SVG string.
 * @param {string} name
 * @param {{ size?: number, className?: string, fallback?: CadIconName }} [options]
 * @returns {string}
 */
export function renderCadIcon(name, options = {}) {
  const key = typeof name === 'string' && Object.prototype.hasOwnProperty.call(RAW_ICON_BODIES, name)
    ? /** @type {CadIconName} */ (name)
    : (options.fallback && Object.prototype.hasOwnProperty.call(RAW_ICON_BODIES, options.fallback)
      ? options.fallback
      : 'part');
  const body = RAW_ICON_BODIES[key];
  const size = typeof options.size === 'number' && options.size > 0 ? options.size : 16;
  const className = typeof options.className === 'string' ? options.className.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() : '';
  return wrapSvg(body, size, className);
}
