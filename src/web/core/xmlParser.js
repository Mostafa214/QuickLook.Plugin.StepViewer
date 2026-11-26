/**
 * Safe finite-state XML parser (ES module).
 * Every loop iteration strictly advances the cursor, so malformed input
 * (stray '/' inside tags, unterminated constructs) can never hang.
 *
 * @typedef {Object} XmlNode
 * @property {string} name
 * @property {Record<string,string>} attrs
 * @property {XmlNode[]} children
 * @property {string} text
 * @property {XmlNode|null} parent
 */

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g;

/** @param {string} str */
export function decodeXmlEntities(str) {
  if (!str || str.indexOf('&') < 0) return str || '';
  return str.replace(ENTITY_RE, (m, e) => {
    switch (e) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
    }
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
    return String.fromCodePoint(cp);
  });
}

/** @param {string} c */
function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r'; }

/**
 * Parse the interior of an opening tag (after '<'). Returns new cursor (always > start)
 * @param {string} s @param {number} start index of first char after '<'
 * @returns {{name:string, attrs:Record<string,string>, selfClose:boolean, end:number}}
 */
function parseOpenTag(s, start) {
  const n = s.length;
  let i = start;
  while (i < n && !isSpace(s[i]) && s[i] !== '>' && s[i] !== '/') i++;
  const name = s.slice(start, i);
  /** @type {Record<string,string>} */
  const attrs = {};
  let selfClose = false;
  while (i < n) {
    const c = s[i];
    if (c === '>') { i++; return { name, attrs, selfClose, end: i }; }
    if (c === '/') {
      // '/>' closes; a stray '/' is skipped (always advances).
      if (s[i + 1] === '>') { selfClose = true; i += 2; return { name, attrs, selfClose, end: i }; }
      i++;
      continue;
    }
    if (isSpace(c)) { i++; continue; }
    const ks = i;
    while (i < n && !isSpace(s[i]) && s[i] !== '=' && s[i] !== '>' && s[i] !== '/') i++;
    const key = s.slice(ks, i);
    while (i < n && isSpace(s[i])) i++;
    let val = '';
    if (s[i] === '=') {
      i++;
      while (i < n && isSpace(s[i])) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, i + 1);
        const stop = close < 0 ? n : close;
        val = s.slice(i + 1, stop);
        i = close < 0 ? n : close + 1;
      } else {
        const vs = i;
        while (i < n && !isSpace(s[i]) && s[i] !== '>') {
          if (s[i] === '/' && s[i + 1] === '>') break;
          i++;
        }
        val = s.slice(vs, i);
      }
    }
    if (key) attrs[key] = decodeXmlEntities(val);
    else if (i === ks) i++; // guarantee progress on unexpected char
  }
  return { name, attrs, selfClose, end: n };
}

/**
 * Parse an XML document into a lightweight tree. Returns a synthetic root node (name '#document').
 * @param {string} xml
 * @returns {XmlNode}
 */
export function parseXml(xml) {
  const s = typeof xml === 'string' ? xml : '';
  const n = s.length;
  /** @type {XmlNode} */
  const root = { name: '#document', attrs: {}, children: [], text: '', parent: null };
  let cur = root;
  let i = 0;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      cur.text += decodeXmlEntities(s.slice(i));
      break;
    }
    if (lt > i) cur.text += decodeXmlEntities(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) {
      const e = s.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const e = s.indexOf(']]>', lt + 9);
      cur.text += s.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
    } else if (s[lt + 1] === '?' || s[lt + 1] === '!') {
      const e = s.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
    } else if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt + 2);
      const name = s.slice(lt + 2, e < 0 ? n : e).trim();
      // Pop to the matching ancestor (tolerates mismatched close tags).
      let p = cur;
      while (p !== root && p.name !== name) p = /** @type {XmlNode} */ (p.parent);
      if (p !== root) cur = /** @type {XmlNode} */ (p.parent);
      i = e < 0 ? n : e + 1;
    } else {
      const tag = parseOpenTag(s, lt + 1);
      if (tag.name) {
        /** @type {XmlNode} */
        const node = { name: tag.name, attrs: tag.attrs, children: [], text: '', parent: cur };
        cur.children.push(node);
        if (!tag.selfClose) cur = node;
      }
      i = Math.max(tag.end, lt + 1);
    }
  }
  return root;
}

/** @param {XmlNode|null|undefined} node @param {string} name */
export function findChild(node, name) {
  if (!node) return null;
  for (const c of node.children) if (c.name === name) return c;
  return null;
}

/** @param {XmlNode|null|undefined} node @param {string} name */
export function findChildren(node, name) {
  return node ? node.children.filter((c) => c.name === name) : [];
}
