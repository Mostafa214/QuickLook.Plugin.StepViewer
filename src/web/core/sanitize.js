/**
 * Shared escaping / sanitization helpers (ES module).
 */

/** @param {unknown} str */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

/** Escape for XML text/attribute and strip characters illegal in XML 1.0. @param {unknown} str */
export function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Produce a safe cross-platform file name (no path separators, control chars, reserved names).
 * @param {unknown} name @param {string} [fallback]
 */
export function sanitizeFilename(name, fallback = 'model') {
  let s = name === null || name === undefined ? '' : String(name);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001F\u007F]/g, '').replace(/[\\/:*?"<>|]/g, '_');
  s = s.replace(/\.{2,}/g, '.').replace(/^[\s.]+|[\s.]+$/g, '');
  if (s.length > 120) s = s.slice(0, 120);
  if (!s || RESERVED_WIN_NAMES.test(s.split('.')[0])) return fallback;
  return s;
}

/**
 * Neutralize a CSV cell: prefix formula triggers with an apostrophe (OWASP) and quote per RFC 4180.
 * @param {unknown} val
 */
export function neutralizeCsvCell(val) {
  if (val === null || val === undefined) return '';
  let s = String(val);
  if (/^[=+\-@\t\r]/.test(s) || /^\s+[=+\-@]/.test(s)) {
    // Plain negative numbers are data, not formulas.
    if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) s = "'" + s;
  }
  if (/[",\r\n]/.test(s) || s !== String(val)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
