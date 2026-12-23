/**
 * QuickLook CAD Studio v4 - 3D Viewport Interactions & Assembly BOM Engine (ES module)
 *
 * Wave 3 fixes (P0 #3):
 * - BOM CSV/TSV bounding envelope handles BOTH array [x, y, z] and object { x, y, z } / { min, max } / { length, width, height }
 *   with THREE.Box3 fallback (never reports 0 x 0 x 0 for array-formatted worker bboxes).
 * - Respects ALL active planes from sectionEngine.getActiveSectionPlanes() in right-click & Alt+Hover raycasting.
 * - Routes SAVE_FILE / COPY_TEXT directly to window.chrome?.webview?.postMessage(...) (Wave 1A IPC).
 * - Right-click pointerup NEVER deselects or closes before Context Menu opens.
 * - Passes cursor position anchor to appearancePopover so it opens cleanly when right drawer is closed.
 */

import * as THREE from 'three';
import { cadStore, convertFromMm, getUnitMeta } from '../core/cadStore.js';
import { neutralizeCsvCell, sanitizeFilename } from '../core/sanitize.js';

export const DRAG_THRESHOLD_PX = 4;
export const HOVER_GHOST_OPACITY = 0.18;
const MENU_ID = 'cad-context-menu';
const VIEWPORT_MARGIN_PX = 8;

/** @type {Readonly<Record<string, string>>} */
const ICONS = Object.freeze({
  normalTo: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M12 3v9"/><polyline points="8.5 6.5 12 3 15.5 6.5"/></svg>',
  setFloor: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19h18"/><rect x="7" y="9" width="10" height="7" rx="1"/><path d="M12 3v4"/><polyline points="9.5 5 12 7.5 14.5 5"/></svg>',
  sectionFace: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="1.5"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="7" y1="15" x2="10" y2="18"/><line x1="12" y1="15" x2="15" y2="18"/></svg>',
  hide: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  isolate: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>',
  ghost: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="12" height="12" rx="1.5" stroke-dasharray="3 2"/></svg>',
  focus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
  appearance: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="9.5" cy="9.5" r="1.2" fill="currentColor"/><circle cx="14.5" cy="9.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="14" r="1.2" fill="currentColor"/><path d="M14 14.5a2 2 0 0 0 2 2h2"/></svg>',
  copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="1.5"/><path d="M5 15H4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h9.5A1.5 1.5 0 0 1 15 4v1"/></svg>',
  anchor: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="6" r="2.5"/><path d="M12 8.5v12"/><path d="M7 11.5h10"/><path d="M5 15a7 7 0 0 0 14 0"/></svg>',
  showAll: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  fitAll: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>',
  resetCam: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/></svg>',
  grid: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="1"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>',
  realView: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3"/><path d="M12 19v3"/><path d="M4.9 4.9l2.1 2.1"/><path d="M17 17l2.1 2.1"/><path d="M2 12h3"/><path d="M19 12h3"/></svg>',
  upAxis: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><polyline points="8 9 12 5 16 9"/><path d="M5 19h14"/></svg>',
  capture: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h4l2-2.5h4L16 7h4a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 7z"/><circle cx="12" cy="13.5" r="3.5"/></svg>',
  drawing: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="13" y1="15" x2="13" y2="20"/><rect x="6" y="7" width="5" height="5"/></svg>'
});

/**
 * Extract [x, y, z] triple from either an array [x, y, z] or object { x, y, z }.
 * @param {any} val
 * @returns {[number, number, number] | null}
 */
function extractVec3(val) {
  if (!val) return null;
  if (Array.isArray(val) && val.length >= 3) {
    const x = Number(val[0]);
    const y = Number(val[1]);
    const z = Number(val[2]);
    if (isFinite(x) && isFinite(y) && isFinite(z)) return [x, y, z];
  } else if (typeof val === 'object') {
    const x = Number(val.x);
    const y = Number(val.y);
    const z = Number(val.z);
    if (isFinite(x) && isFinite(y) && isFinite(z)) return [x, y, z];
  }
  return null;
}

/**
 * Compute body bounding envelope in mm.
 * Handles array [x,y,z], object {x,y,z}, {size}, {min,max} (array or object), {length,width,height},
 * and falls back to THREE.Box3 from body.mesh (including InstancedMesh).
 * @param {any} body
 * @returns {{ length: number, width: number, height: number }}
 */
export function computeBodyEnvelopeMm(body) {
  if (!body) return { length: 0, width: 0, height: 0 };

  const bboxSrc = (body.data && body.data.bbox) || body.bbox || null;
  if (bboxSrc) {
    // 1. Direct array [x, y, z] or object { x, y, z }
    const direct = extractVec3(bboxSrc);
    if (direct && (direct[0] > 0 || direct[1] > 0 || direct[2] > 0)) {
      return { length: Math.abs(direct[0]), width: Math.abs(direct[1]), height: Math.abs(direct[2]) };
    }
    // 2. bbox.size as array [x, y, z] or object { x, y, z }
    const sizeVec = extractVec3(bboxSrc.size);
    if (sizeVec && (sizeVec[0] > 0 || sizeVec[1] > 0 || sizeVec[2] > 0)) {
      return { length: Math.abs(sizeVec[0]), width: Math.abs(sizeVec[1]), height: Math.abs(sizeVec[2]) };
    }
    // 3. bbox.min & bbox.max as array [x, y, z] or object { x, y, z }
    const minVec = extractVec3(bboxSrc.min);
    const maxVec = extractVec3(bboxSrc.max);
    if (minVec && maxVec) {
      const lx = Math.abs(maxVec[0] - minVec[0]);
      const ly = Math.abs(maxVec[1] - minVec[1]);
      const lz = Math.abs(maxVec[2] - minVec[2]);
      if (lx > 0 || ly > 0 || lz > 0) {
        return { length: lx, width: ly, height: lz };
      }
    }
    // 4. Explicit { length, width, height }
    if (isFinite(bboxSrc.length) && isFinite(bboxSrc.width) && isFinite(bboxSrc.height)) {
      return {
        length: Math.abs(Number(bboxSrc.length)),
        width: Math.abs(Number(bboxSrc.width)),
        height: Math.abs(Number(bboxSrc.height))
      };
    }
  }

  // 5. THREE.Box3 fallback from body.mesh
  if (!body.mesh) return { length: 0, width: 0, height: 0 };
  try {
    /** @type {THREE.Box3 | null} */
    let box = null;
    if (body.mesh.isInstancedMesh && typeof body.instanceId === 'number' && body.mesh.geometry) {
      if (!body.mesh.geometry.boundingBox && typeof body.mesh.geometry.computeBoundingBox === 'function') {
        body.mesh.geometry.computeBoundingBox();
      }
      if (body.mesh.geometry.boundingBox) {
        body.mesh.updateWorldMatrix?.(true, false);
        const worldMat = new THREE.Matrix4().copy(body.mesh.matrixWorld);
        if (typeof body.mesh.getMatrixAt === 'function') {
          const instMat = new THREE.Matrix4();
          body.mesh.getMatrixAt(body.instanceId, instMat);
          worldMat.multiply(instMat);
        }
        box = body.mesh.geometry.boundingBox.clone().applyMatrix4(worldMat);
      }
    } else {
      box = new THREE.Box3().setFromObject(body.mesh);
    }

    if (box && !box.isEmpty()) {
      const size = new THREE.Vector3();
      box.getSize(size);
      return {
        length: isFinite(size.x) ? Math.abs(size.x) : 0,
        width: isFinite(size.y) ? Math.abs(size.y) : 0,
        height: isFinite(size.z) ? Math.abs(size.z) : 0
      };
    }
  } catch (_) {
    // ignore malformed mesh
  }
  return { length: 0, width: 0, height: 0 };
}

/** @param {number} num @param {number} decimals */
function roundTo(num, decimals) {
  const n = Number(num);
  if (!isFinite(n)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(n * factor) / factor;
}

/** @param {any} body @param {any} [materialsEngine] */
function computeBodyUnitMassG(body, materialsEngine = null) {
  if (!body) return 0;
  if (typeof body.massG === 'number' && isFinite(body.massG) && body.massG >= 0) return body.massG;
  if (body.data && typeof body.data.massG === 'number' && isFinite(body.data.massG) && body.data.massG >= 0) return body.data.massG;
  const volMm3 = (body.data && Number(body.data.volumeMm3)) || Number(body.volumeMm3) || 0;
  let density = Number(body.materialDensity) || (body.data && Number(body.data.materialDensity)) || 0;
  if (!(isFinite(density) && density > 0)) {
    const engine = materialsEngine || cadStore.get('materialsEngine') || null;
    if (engine && typeof engine.getBodyDensity === 'function') {
      const engD = Number(engine.getBodyDensity(body));
      if (isFinite(engD) && engD > 0) density = engD;
    }
  }
  if (!(isFinite(density) && density > 0)) {
    const selD = Number(cadStore.get('selectedMaterialDensity'));
    if (isFinite(selD) && selD > 0) density = selD;
  }
  if (isFinite(volMm3) && volMm3 !== 0 && isFinite(density) && density > 0) {
    return (Math.abs(volMm3) / 1000.0) * density;
  }
  return 0;
}

/** @param {any} body */
function getBodyMaterialLabel(body) {
  if (!body) return 'CAD Native';
  if (body.materialPreset && String(body.materialPreset).trim()) return String(body.materialPreset).trim();
  if (body.data && body.data.material && String(body.data.material).trim()) return String(body.data.material).trim();
  return 'CAD Native';
}

/** @param {any} body */
function isBodyHidden(body) {
  if (!body || !body.mesh) return true;
  if (body.isHidden === true) return true;
  if (body.mesh.visible === false) return true;
  return false;
}

/**
 * Build grouped Assembly BOM rows with multi-unit dimensions via cadStore.
 * @param {{ bodies?: any[], unit?: string, materialsEngine?: any }} [options]
 */
export function buildBomRows(options = {}) {
  const bodies = Array.isArray(options.bodies) ? options.bodies : (cadStore.get('modelBodies') || []);
  const meta = getUnitMeta(options.unit || cadStore.get('currentUnit') || 'mm');
  const activeUnit = meta.id;
  const decimals = meta.decimals;
  const matEngine = options.materialsEngine || cadStore.get('materialsEngine') || null;

  const groupMap = new Map();
  /** @type {any[]} */
  const groupOrder = [];

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b || !b.mesh) continue;

    const name = b.name !== undefined && b.name !== null && String(b.name).trim().length > 0 ? String(b.name).trim() : `Body ${i + 1}`;
    const material = getBodyMaterialLabel(b);
    const visible = !isBodyHidden(b);
    const envMm = computeBodyEnvelopeMm(b);
    const unitMassG = computeBodyUnitMassG(b, matEngine);

    const envKey = `${Math.round(envMm.length * 10)}x${Math.round(envMm.width * 10)}x${Math.round(envMm.height * 10)}`;
    const groupKey = `${name}\u0000${material}\u0000${visible ? '1' : '0'}\u0000${envKey}`;
    let entry = groupMap.get(groupKey);
    if (!entry) {
      entry = {
        name,
        count: 1,
        length: roundTo(convertFromMm(envMm.length, activeUnit), decimals),
        width: roundTo(convertFromMm(envMm.width, activeUnit), decimals),
        height: roundTo(convertFromMm(envMm.height, activeUnit), decimals),
        unit: activeUnit,
        material,
        unitMassG: roundTo(unitMassG, 2),
        rawTotalMassG: unitMassG,
        visible
      };
      groupMap.set(groupKey, entry);
      groupOrder.push(entry);
    } else {
      entry.count += 1;
      entry.rawTotalMassG += unitMassG;
    }
  }

  /** @type {any[]} */
  const rows = [];
  let totalVisibleParts = 0;
  let totalVisibleMassG = 0;

  for (let r = 0; r < groupOrder.length; r++) {
    const g = groupOrder[r];
    rows.push({
      index: r + 1,
      name: g.name,
      count: g.count,
      length: g.length,
      width: g.width,
      height: g.height,
      unit: g.unit,
      material: g.material,
      unitMassG: g.unitMassG,
      totalMassG: roundTo(g.rawTotalMassG, 2),
      visible: g.visible
    });
    if (g.visible) {
      totalVisibleParts += g.count;
      totalVisibleMassG += g.rawTotalMassG;
    }
  }

  rows.push({
    index: 'TOTAL',
    name: 'TOTAL',
    count: totalVisibleParts,
    length: '',
    width: '',
    height: '',
    unit: activeUnit,
    material: '',
    unitMassG: '',
    totalMassG: roundTo(totalVisibleMassG, 2),
    visible: true,
    isTotal: true
  });

  return rows;
}

/** @param {any[]} [rows] */
export function buildBomCsv(rows) {
  const list = Array.isArray(rows) ? rows : buildBomRows();
  const header = ['Index', 'Name', 'Count', 'Length', 'Width', 'Height', 'Unit', 'Material', 'Unit Mass (g)', 'Total Mass (g)', 'Visible'];
  const lines = [header.map((h) => neutralizeCsvCell(h)).join(',')];
  for (const row of list) {
    if (!row) continue;
    const cells = [
      row.index,
      row.name,
      row.count,
      row.length,
      row.width,
      row.height,
      row.unit,
      row.material,
      row.unitMassG,
      row.totalMassG,
      row.isTotal ? '' : row.visible ? 'Yes' : 'No'
    ];
    lines.push(cells.map((c) => neutralizeCsvCell(c)).join(','));
  }
  return lines.join('\r\n');
}

/** @param {any} value */
function sanitizeTsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value).replace(/[\t\r\n]+/g, ' ');
  if (typeof value !== 'number' && /^[=+\-@]/.test(str)) {
    str = "'" + str;
  }
  return str;
}

/** @param {any[]} [rows] */
export function buildBomTsv(rows) {
  const list = Array.isArray(rows) ? rows : buildBomRows();
  const header = ['Index', 'Name', 'Count', 'Length', 'Width', 'Height', 'Unit', 'Material', 'Unit Mass (g)', 'Total Mass (g)', 'Visible'];
  const lines = [header.join('\t')];
  for (const row of list) {
    if (!row) continue;
    const cells = [
      row.index,
      row.name,
      row.count,
      row.length,
      row.width,
      row.height,
      row.unit,
      row.material,
      row.unitMassG,
      row.totalMassG,
      row.isTotal ? '' : row.visible ? 'Yes' : 'No'
    ];
    lines.push(cells.map(sanitizeTsvCell).join('\t'));
  }
  return lines.join('\n');
}

/**
 * Create the v4 CAD Interactions & Assembly BOM Engine.
 * @param {Record<string, any>} [deps]
 */
export function createCadInteractions(deps = {}) {
  const store = deps.store || cadStore;

  let isInitialized = false;
  /** @type {HTMLElement | null} */
  let targetContainer = null;
  /** @type {Array<() => void>} */
  const unsubscribers = [];
  /** @type {HTMLElement | null} */
  let menuElement = null;
  let isMenuOpen = false;
  /** @type {'part' | 'canvas' | null} */
  let activeMenuKind = null;
  /** @type {any} */
  let activeContextBody = null;
  /** @type {{ body: any, worldNormal: THREE.Vector3, hitPoint: THREE.Vector3 | null, timestamp: number } | null} */
  let lastHoveredFace = null;

  let isAltHeld = false;
  let isPointerDragging = false;
  /** @type {any} */
  let activeHoverGhostedBody = null;
  const originalMaterialState = new WeakMap();
  const cachedRaycaster = new THREE.Raycaster();
  const _tmpMat4 = new THREE.Matrix4();
  const _tmpInstMat4 = new THREE.Matrix4();
  const _tmpNormalMat3 = new THREE.Matrix3();

  const rightDown = { active: false, hasDown: false, moved: false, x: 0, y: 0 };

  /**
   * Extract world-space face normal and hit point from a raycast hit result.
   * @param {{ body: any, hit: any } | null} hitResult
   * @returns {{ body: any, worldNormal: THREE.Vector3, hitPoint: THREE.Vector3 | null, timestamp: number } | null}
   */
  function extractHitFaceData(hitResult) {
    if (!hitResult || !hitResult.body) return null;
    const hit = hitResult.hit || null;
    const hitPoint = hit && hit.point ? hit.point.clone() : null;
    let worldNormal = null;

    if (hit && hit.face && hit.face.normal) {
      worldNormal = hit.face.normal.clone();
      const obj = hit.object;
      if (obj && obj.matrixWorld) {
        _tmpMat4.copy(obj.matrixWorld);
        if (obj.isInstancedMesh && typeof hit.instanceId === 'number' && typeof obj.getMatrixAt === 'function') {
          obj.getMatrixAt(hit.instanceId, _tmpInstMat4);
          _tmpMat4.multiply(_tmpInstMat4);
        }
        _tmpNormalMat3.getNormalMatrix(_tmpMat4);
        worldNormal.applyMatrix3(_tmpNormalMat3);
      }
      if (worldNormal.lengthSq() > 1e-10) {
        worldNormal.normalize();
      } else {
        worldNormal = null;
      }
    }

    if (!worldNormal && hit && hit.normal) {
      worldNormal = new THREE.Vector3().copy(hit.normal);
      if (worldNormal.lengthSq() > 1e-10) worldNormal.normalize();
      else worldNormal = null;
    }

    if (!worldNormal) {
      const cam = getCamera();
      if (cam && hitPoint) {
        worldNormal = cam.position.clone().sub(hitPoint);
        if (worldNormal.lengthSq() > 1e-10) worldNormal.normalize();
        else worldNormal = new THREE.Vector3(0, 1, 0);
      } else {
        worldNormal = new THREE.Vector3(0, 1, 0);
      }
    }

    return {
      body: hitResult.body,
      worldNormal,
      hitPoint,
      timestamp: Date.now()
    };
  }

  /** @param {{ body?: any, worldNormal?: any, hitPoint?: any } | null} faceData */
  function setLastHoveredFace(faceData) {
    if (!faceData || !faceData.worldNormal) {
      lastHoveredFace = null;
      return null;
    }
    const n = new THREE.Vector3().copy(faceData.worldNormal);
    if (n.lengthSq() < 1e-10) return null;
    n.normalize();
    lastHoveredFace = {
      body: faceData.body || null,
      worldNormal: n,
      hitPoint: faceData.hitPoint ? new THREE.Vector3().copy(faceData.hitPoint) : null,
      timestamp: Date.now()
    };
    return lastHoveredFace;
  }

  function getLastHoveredFace() {
    return lastHoveredFace;
  }

  /** @param {string} msg @param {string} [level] */
  function toast(msg, level) {
    if (typeof deps.showToast === 'function') deps.showToast(msg, level);
  }

  function reqRender(frames = 2) {
    if (typeof deps.requestRender === 'function') deps.requestRender(frames);
    else store.emit('renderRequested', { reason: 'cadInteractions', frames });
  }

  /** @param {Record<string, any>} payload */
  function postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      const res = deps.postHostMessage(payload);
      return res !== false;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
      return true;
    }
    return false;
  }

  function getBodies() {
    const list = deps.getModelBodies?.() || store.get('modelBodies');
    return Array.isArray(list) ? list : [];
  }

  function getCamera() {
    return deps.getCamera?.() || store.get('camera') || null;
  }

  function getActivePlanes() {
    if (deps.sectionEngine && typeof deps.sectionEngine.getActiveSectionPlanes === 'function') {
      const planes = deps.sectionEngine.getActiveSectionPlanes();
      if (Array.isArray(planes)) return planes;
    }
    if (store.get('isSectionActive') && store.get('sectionPlane')) {
      return [store.get('sectionPlane')];
    }
    return [];
  }

  /** @param {any} body */
  function getBodyMaterials(body) {
    if (!body) return [];
    if (body.mesh?.material) return Array.isArray(body.mesh.material) ? body.mesh.material : [body.mesh.material];
    if (body.material) return Array.isArray(body.material) ? body.material : [body.material];
    return [];
  }

  function hasAnyHiddenOrIsolatedBody() {
    if (store.get('isolatedBodyId') !== null && store.get('isolatedBodyId') !== undefined) return true;
    for (const b of getBodies()) {
      if (b && b.mesh && (b.isHidden === true || b.mesh.visible === false)) return true;
    }
    return false;
  }

  /**
   * Raycast visible bodies while respecting ALL active section planes from getActiveSectionPlanes().
   * @param {number} clientX
   * @param {number} clientY
   * @param {HTMLElement | null} [containerEl]
   */
  function raycastVisibleBody(clientX, clientY, containerEl) {
    const camera = getCamera();
    const el = containerEl || targetContainer;
    if (!camera || !el || typeof el.getBoundingClientRect !== 'function') return null;

    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;

    const bodies = getBodies();
    if (bodies.length === 0) return null;

    /** @type {THREE.Object3D[]} */
    const pickableMeshes = [];
    const meshSet = new Set();
    for (const b of bodies) {
      if (!b || !b.mesh || isBodyHidden(b)) continue;
      if (!meshSet.has(b.mesh)) {
        meshSet.add(b.mesh);
        pickableMeshes.push(b.mesh);
      }
    }
    if (pickableMeshes.length === 0) return null;

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    cachedRaycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);

    const hits = cachedRaycaster.intersectObjects(pickableMeshes, false);
    if (!hits || hits.length === 0) return null;

    const activePlanes = getActivePlanes();
    for (const hit of hits) {
      if (!hit || !hit.object) continue;

      // Respect ALL active section clipping planes (primary + secondary dual-plane)
      let clipped = false;
      for (const plane of activePlanes) {
        if (plane && hit.point && typeof plane.distanceToPoint === 'function') {
          if (plane.distanceToPoint(hit.point) < -1e-4) {
            clipped = true;
            break;
          }
        }
      }
      if (clipped) continue;

      let matchedBody = null;
      for (const cand of bodies) {
        if (!cand || cand.mesh !== hit.object || isBodyHidden(cand)) continue;
        if (/** @type {any} */ (hit.object).isInstancedMesh && typeof hit.instanceId === 'number') {
          if (cand.instanceId === hit.instanceId) {
            matchedBody = cand;
            break;
          }
        } else {
          matchedBody = cand;
          break;
        }
      }
      if (matchedBody) return { body: matchedBody, hit };
    }
    return null;
  }

  // =========================================================================
  // 1. Right-Click Context Menu
  // =========================================================================
  function ensureMenuElement() {
    if (typeof document === 'undefined') return null;
    if (menuElement && menuElement.parentNode) return menuElement;
    const existing = document.getElementById(MENU_ID);
    if (existing) {
      menuElement = existing;
      return menuElement;
    }

    const el = document.createElement('div');
    el.id = MENU_ID;
    el.setAttribute('role', 'menu');
    el.setAttribute('tabindex', '-1');
    el.style.cssText = [
      'position:fixed',
      'display:none',
      'z-index:9500',
      'min-width:212px',
      'max-width:280px',
      'padding:4px 0',
      'background:var(--token-bg-panel-elevated, #1C2028)',
      'color:var(--token-text-primary, #F8FAFC)',
      'border:1px solid var(--token-border-medium, #323846)',
      'border-radius:var(--token-radius-md, 5px)',
      'box-shadow:var(--token-shadow-popover, 0 12px 32px rgba(0, 0, 0, 0.65))',
      'font-family:var(--token-font-sans, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
      'font-size:12px',
      'line-height:1.4',
      'user-select:none'
    ].join(';');
    document.body?.appendChild(el);
    menuElement = el;
    return menuElement;
  }

  /** @param {string} actionId @param {string} label @param {string} iconSvg @param {(evt: any) => void} onActivate */
  function createMenuItemElement(actionId, label, iconSvg, onActivate) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('data-action', actionId);
    btn.className = 'cad-ctx-item';
    btn.style.cssText = 'display:flex;align-items:center;gap:8px;width:100%;padding:6px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'cad-ctx-icon';
    iconWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;color:var(--token-icon-stroke, #94A3B8);flex-shrink:0;';
    iconWrap.innerHTML = iconSvg;

    const textSpan = document.createElement('span');
    textSpan.className = 'cad-ctx-label';
    textSpan.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    textSpan.textContent = label;

    btn.appendChild(iconWrap);
    btn.appendChild(textSpan);
    btn.addEventListener('click', (evt) => {
      evt?.stopPropagation?.();
      onActivate(evt);
      closeContextMenu();
    });
    return btn;
  }

  /** @param {string | number} bodyId */
  function zoomToBody(bodyId) {
    const tree = deps.assemblyTree || null;
    if (tree && typeof tree.zoomToBody === 'function') {
      return tree.zoomToBody(bodyId);
    }
    if (tree && typeof tree.selectAndFocusBody === 'function') {
      return tree.selectAndFocusBody(bodyId);
    }
    if (typeof deps.cameraFraming?.focusOnBody === 'function') {
      return deps.cameraFraming.focusOnBody(bodyId);
    }
    return false;
  }

  /** @param {THREE.Vector3} worldNormal @param {THREE.Vector3 | null} hitPoint */
  function invokeAlignNormalToFace(worldNormal, hitPoint) {
    if (!worldNormal) return false;
    if (typeof deps.alignNormalToFace === 'function') {
      return deps.alignNormalToFace(worldNormal, hitPoint, { duration: 350 });
    }
    if (typeof deps.cameraFraming?.alignNormalToFace === 'function') {
      return deps.cameraFraming.alignNormalToFace(worldNormal, hitPoint, { duration: 350 });
    }
    return false;
  }

  /** @param {THREE.Vector3} worldNormal @param {THREE.Vector3 | null} hitPoint */
  function invokeAlignFaceAsFloor(worldNormal, hitPoint) {
    if (!worldNormal) return null;
    let res = null;
    if (typeof deps.alignFaceAsFloor === 'function') {
      res = deps.alignFaceAsFloor(worldNormal, hitPoint);
    } else if (typeof deps.upAxisController?.alignFaceAsFloor === 'function') {
      res = deps.upAxisController.alignFaceAsFloor(worldNormal, hitPoint);
    }
    if (res) {
      toast('Floor aligned to selected face');
      reqRender(3);
    }
    return res;
  }

  /** @param {THREE.Vector3} worldNormal @param {THREE.Vector3 | null} hitPoint */
  function invokeSectionFromFace(worldNormal, hitPoint) {
    const sec = deps.sectionEngine || null;
    if (!sec || !worldNormal) return false;
    if (typeof sec.alignToFace === 'function') {
      sec.alignToFace(worldNormal, hitPoint);
      toast('Section plane aligned to face');
      reqRender(3);
      return true;
    }

    const box = new THREE.Box3();
    for (const b of getBodies()) {
      if (b && b.mesh && !isBodyHidden(b)) {
        box.expandByObject(b.mesh);
      }
    }
    if (!box.isEmpty()) {
      sec.setSectionBox?.(box);
    }

    const ax = Math.abs(worldNormal.x);
    const ay = Math.abs(worldNormal.y);
    const az = Math.abs(worldNormal.z);
    /** @type {'x' | 'y' | 'z'} */
    const domAxis = ax >= ay && ax >= az ? 'x' : (ay >= az ? 'y' : 'z');

    sec.setSectionAxis?.(domAxis);
    const shouldFlip = worldNormal[domAxis] < 0;
    const curState = typeof sec.getState === 'function' ? sec.getState() : null;
    if (!curState || curState.sectionFlipped !== shouldFlip) {
      sec.flipPrimaryPlane?.(shouldFlip);
    }

    let ratio = 0.5;
    if (hitPoint && !box.isEmpty()) {
      const span = Math.max(box.max[domAxis] - box.min[domAxis], 1e-6);
      const raw = (hitPoint[domAxis] - box.min[domAxis]) / span;
      ratio = Math.max(0.02, Math.min(0.98, raw));
    }
    sec.setPrimaryOffset?.(ratio);
    sec.toggleSectionView?.(true);
    toast('Section plane aligned to face');
    reqRender(3);
    return true;
  }

  /** @param {string} text */
  async function copyTextHostFirst(text) {
    const clean = String(text || '');
    if (!clean) return 'empty';
    if (postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: clean })) {
      toast(`Copied "${clean}"`);
      return 'webview';
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(clean);
        toast(`Copied "${clean}"`);
        return 'clipboard';
      } catch (_) {
        // ignore clipboard denial
      }
    }
    toast('Clipboard copy is unavailable in this environment.', 'warning');
    return 'none';
  }

  /** @param {HTMLElement} menu */
  function appendMenuSeparator(menu) {
    const sep = document.createElement('div');
    sep.setAttribute('role', 'separator');
    sep.className = 'cad-ctx-sep';
    sep.style.cssText = 'height:1px;margin:4px 0;background:var(--token-divider, #262B35);';
    menu.appendChild(sep);
  }

  /** @param {HTMLElement} menu @param {number} clientX @param {number} clientY */
  function positionMenuWithinViewport(menu, clientX, clientY) {
    menu.style.display = 'block';
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 720;
    const rect = menu.getBoundingClientRect?.();
    const menuW = menu.offsetWidth || rect?.width || 224;
    const menuH = menu.offsetHeight || rect?.height || 260;
    const cx = Math.max(VIEWPORT_MARGIN_PX, Math.min(Number(clientX) || 0, Math.max(VIEWPORT_MARGIN_PX, vw - menuW - VIEWPORT_MARGIN_PX)));
    const cy = Math.max(VIEWPORT_MARGIN_PX, Math.min(Number(clientY) || 0, Math.max(VIEWPORT_MARGIN_PX, vh - menuH - VIEWPORT_MARGIN_PX)));
    menu.style.left = Math.round(cx) + 'px';
    menu.style.top = Math.round(cy) + 'px';
  }

  /** @param {string} actionId @param {any} body @param {any} _evt @param {{ x: number, y: number }} menuPos @param {{ worldNormal?: THREE.Vector3, hitPoint?: THREE.Vector3 | null } | null} [faceCtx] */
  function invokeBodyAction(actionId, body, _evt, menuPos, faceCtx = null) {
    if (!body) return;
    const tree = deps.assemblyTree || null;
    const normal = faceCtx?.worldNormal || lastHoveredFace?.worldNormal || new THREE.Vector3(0, 1, 0);
    const hitPoint = faceCtx?.hitPoint || lastHoveredFace?.hitPoint || null;

    if (actionId === 'normal-to-face') {
      invokeAlignNormalToFace(normal, hitPoint);
    } else if (actionId === 'set-face-floor') {
      invokeAlignFaceAsFloor(normal, hitPoint);
    } else if (actionId === 'section-from-face') {
      invokeSectionFromFace(normal, hitPoint);
    } else if (actionId === 'hide') {
      if (activeHoverGhostedBody === body) restoreHoverGhost();
      tree?.setBodyVisibility?.(body.id, false);
    } else if (actionId === 'isolate') {
      tree?.isolateBody?.(body.id);
    } else if (actionId === 'ghost') {
      if (activeHoverGhostedBody === body) restoreHoverGhost();
      tree?.setBodyGhostMode?.(body.id, !body.isGhosted);
    } else if (actionId === 'focus') {
      zoomToBody(body.id);
    } else if (actionId === 'appearance') {
      const px = menuPos ? menuPos.x : 120;
      const py = menuPos ? menuPos.y : 120;
      deps.appearancePopover?.openColorPickerPopover?.(body.id, {
        clientX: px,
        clientY: py,
        getBoundingClientRect: () => ({ left: px, top: py, right: px, bottom: py, width: 0, height: 0 })
      });
    } else if (actionId === 'copy-name') {
      copyTextHostFirst(body.name ? String(body.name) : 'Unnamed Part');
    } else if (actionId === 'explode-anchor') {
      if (typeof deps.explodedView?.setAnchorBody === 'function') {
        deps.explodedView.setAnchorBody(body.id);
      } else {
        store.set('explodeAnchorBodyId', body.id);
      }
      toast(`Explode anchor: ${body.name || 'Part ' + body.id}`);
    } else if (actionId === 'show-all') {
      tree?.showAllBodies?.();
    }
  }

  /** @param {string} actionId */
  function invokeCanvasAction(actionId) {
    if (actionId === 'fit-all') {
      if (typeof deps.fitView === 'function') deps.fitView();
      else deps.cameraFraming?.fitView?.();
    } else if (actionId === 'reset-camera') {
      if (typeof deps.resetCamera === 'function') deps.resetCamera();
      else deps.cameraFraming?.resetCamera?.();
    } else if (actionId === 'toggle-grid') {
      if (typeof deps.toggleGrid === 'function') deps.toggleGrid();
      else store.set('gridVisible', !Boolean(store.get('gridVisible')));
    } else if (actionId === 'toggle-realview') {
      if (typeof deps.toggleRealView === 'function') deps.toggleRealView();
      else deps.realView?.toggleRealViewMode?.();
    } else if (actionId === 'switch-up-axis') {
      if (typeof deps.switchUpAxisCycle === 'function') {
        deps.switchUpAxisCycle();
      } else if (typeof deps.upAxisController?.setMode === 'function') {
        const cur = String(deps.upAxisController.getEffectiveAxisId?.() || store.get('effectiveUpAxis') || 'Y');
        deps.upAxisController.setMode(cur.endsWith('Z') ? 'Y' : 'Z');
      } else {
        const cur = String(store.get('effectiveUpAxis') || 'Y');
        store.set('upAxisMode', cur.endsWith('Z') ? 'Y' : 'Z');
      }
    } else if (actionId === 'quick-copy-render') {
      deps.quickCopyStudioRender?.();
    } else if (actionId === 'open-drawing') {
      deps.openBlueprintPreview?.();
    }
  }

  /**
   * Open the upgraded Part / Face Context Menu.
   * @param {any} body
   * @param {number} clientX
   * @param {number} clientY
   * @param {{ worldNormal?: THREE.Vector3, hitPoint?: THREE.Vector3 | null } | null} [hitData]
   */
  function openContextMenu(body, clientX, clientY, hitData = null) {
    if (typeof document === 'undefined' || !body) return null;
    const menu = ensureMenuElement();
    if (!menu) return null;

    while (menu.firstChild) menu.removeChild(menu.firstChild);

    const header = document.createElement('div');
    header.className = 'cad-ctx-header';
    header.style.cssText = 'padding:6px 12px 5px 12px;font-size:11px;font-weight:600;letter-spacing:0.02em;color:var(--token-text-muted, #94A3B8);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    header.textContent = body.name ? String(body.name) : 'Unnamed Part';
    menu.appendChild(header);

    appendMenuSeparator(menu);

    const faceCtx = hitData && hitData.worldNormal
      ? setLastHoveredFace({ body, worldNormal: hitData.worldNormal, hitPoint: hitData.hitPoint || null })
      : (lastHoveredFace && lastHoveredFace.body === body ? lastHoveredFace : null);

    const menuPos = { x: clientX, y: clientY };
    const faceActions = [
      { id: 'normal-to-face', label: 'Normal To Face [N]', icon: ICONS.normalTo },
      { id: 'set-face-floor', label: 'Set Face as Floor', icon: ICONS.setFloor },
      { id: 'section-from-face', label: 'Section From Face', icon: ICONS.sectionFace }
    ];
    for (const act of faceActions) {
      menu.appendChild(createMenuItemElement(act.id, act.label, act.icon, (evt) => invokeBodyAction(act.id, body, evt, menuPos, faceCtx)));
    }

    appendMenuSeparator(menu);

    /** @type {Array<{ id: string, label: string, icon: string }>} */
    const bodyActions = [
      { id: 'hide', label: 'Hide Part', icon: ICONS.hide },
      { id: 'isolate', label: 'Isolate Part', icon: ICONS.isolate },
      { id: 'ghost', label: 'Toggle Transparent', icon: ICONS.ghost },
      { id: 'focus', label: 'Zoom to Part', icon: ICONS.focus },
      { id: 'appearance', label: 'Change Appearance...', icon: ICONS.appearance },
      { id: 'copy-name', label: 'Copy Part Name', icon: ICONS.copy }
    ];
    const fp = store.get('formatProfile');
    const isAsm = fp ? Boolean(fp.isAssembly) : getBodies().length > 1;
    if (isAsm && getBodies().length > 1) {
      bodyActions.push({ id: 'explode-anchor', label: 'Set as Explode Anchor', icon: ICONS.anchor });
    }
    for (const act of bodyActions) {
      menu.appendChild(createMenuItemElement(act.id, act.label, act.icon, (evt) => invokeBodyAction(act.id, body, evt, menuPos, faceCtx)));
    }

    if (hasAnyHiddenOrIsolatedBody()) {
      appendMenuSeparator(menu);
      menu.appendChild(createMenuItemElement('show-all', 'Show All Parts', ICONS.showAll, (evt) => invokeBodyAction('show-all', body, evt, menuPos, faceCtx)));
    }

    positionMenuWithinViewport(menu, clientX, clientY);
    activeContextBody = body;
    activeMenuKind = 'part';
    isMenuOpen = true;
    return menu;
  }

  /**
   * Open the Empty Viewport Canvas Context Menu when right-clicking background space.
   * @param {number} clientX
   * @param {number} clientY
   */
  function openCanvasContextMenu(clientX, clientY) {
    if (typeof document === 'undefined') return null;
    const menu = ensureMenuElement();
    if (!menu) return null;

    while (menu.firstChild) menu.removeChild(menu.firstChild);

    const header = document.createElement('div');
    header.className = 'cad-ctx-header';
    header.style.cssText = 'padding:6px 12px 5px 12px;font-size:11px;font-weight:600;letter-spacing:0.02em;color:var(--token-text-muted, #94A3B8);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    header.textContent = '3D Viewport';
    menu.appendChild(header);

    appendMenuSeparator(menu);

    const canvasActions = [
      { id: 'fit-all', label: 'Fit All [F]', icon: ICONS.fitAll },
      { id: 'reset-camera', label: 'Reset Camera [R]', icon: ICONS.resetCam },
      { id: 'toggle-grid', label: 'Toggle Floor Grid [G]', icon: ICONS.grid },
      { id: 'toggle-realview', label: 'Toggle RealView Studio', icon: ICONS.realView },
      { id: 'switch-up-axis', label: 'Switch Up-Axis (Y / Z)', icon: ICONS.upAxis },
      { id: 'quick-copy-render', label: 'Quick Copy 2x Render [Ctrl+Shift+C]', icon: ICONS.capture },
      { id: 'open-drawing', label: 'Open Drawing Studio [D]', icon: ICONS.drawing }
    ];
    for (const act of canvasActions) {
      menu.appendChild(createMenuItemElement(act.id, act.label, act.icon, () => invokeCanvasAction(act.id)));
    }

    positionMenuWithinViewport(menu, clientX, clientY);
    activeContextBody = null;
    activeMenuKind = 'canvas';
    isMenuOpen = true;
    return menu;
  }

  function closeContextMenu() {
    if (menuElement) menuElement.style.display = 'none';
    activeContextBody = null;
    activeMenuKind = null;
    isMenuOpen = false;
  }

  // =========================================================================
  // 2. Alt + Hover X-Ray Ghost (routes through MaterialPipeline when present)
  // =========================================================================
  /** @param {any} body */
  function applyHoverGhost(body) {
    if (!body || body.isGhosted === true || isBodyHidden(body)) return false;
    const pipe = deps.materialPipeline || deps.getMaterialPipeline?.() || store.get('materialPipeline') || null;
    if (pipe && typeof pipe.setGhostState === 'function') {
      pipe.setGhostState(body.id, true);
      activeHoverGhostedBody = body;
      reqRender(2);
      return true;
    }
    const mats = getBodyMaterials(body);
    if (mats.length === 0) return false;
    for (const mat of mats) {
      if (!mat) continue;
      if (!originalMaterialState.has(mat)) {
        originalMaterialState.set(mat, {
          transparent: Boolean(mat.transparent),
          opacity: mat.opacity !== undefined ? mat.opacity : 1.0,
          depthWrite: mat.depthWrite !== undefined ? Boolean(mat.depthWrite) : true
        });
      }
      mat.transparent = true;
      mat.opacity = HOVER_GHOST_OPACITY;
      mat.depthWrite = false;
      mat.needsUpdate = true;
    }
    activeHoverGhostedBody = body;
    reqRender(2);
    return true;
  }

  function restoreHoverGhost() {
    if (!activeHoverGhostedBody) return false;
    const body = activeHoverGhostedBody;
    activeHoverGhostedBody = null;
    const pipe = deps.materialPipeline || deps.getMaterialPipeline?.() || store.get('materialPipeline') || null;
    if (pipe && typeof pipe.setGhostState === 'function') {
      if (!body.isGhosted) pipe.setGhostState(body.id, false);
      reqRender(2);
      return true;
    }
    const mats = getBodyMaterials(body);
    for (const mat of mats) {
      if (!mat) continue;
      if (!body.isGhosted) {
        const saved = originalMaterialState.get(mat);
        if (saved) {
          mat.transparent = saved.transparent;
          mat.opacity = saved.opacity;
          mat.depthWrite = saved.depthWrite;
          mat.needsUpdate = true;
        }
      }
      originalMaterialState.delete(mat);
    }
    reqRender(2);
    return true;
  }

  /** @param {PointerEvent} e */
  function handleHoverGhostMove(e) {
    if (typeof e.altKey === 'boolean') isAltHeld = e.altKey;
    if (!isAltHeld || isPointerDragging || rightDown.active || store.get('isMeasureActive') || getBodies().length <= 1) {
      if (activeHoverGhostedBody) restoreHoverGhost();
      return;
    }
    const hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
    if (!hitResult || !hitResult.body || hitResult.body.isGhosted === true || isBodyHidden(hitResult.body)) {
      if (activeHoverGhostedBody) restoreHoverGhost();
      return;
    }
    if (hitResult.body === activeHoverGhostedBody) return;
    restoreHoverGhost();
    applyHoverGhost(hitResult.body);
  }

  // =========================================================================
  // 3. BOM CSV / TSV Export via Wave 1A IPC
  // =========================================================================
  /** @param {{ rows?: any[], bodies?: any[], unit?: string, modelName?: string }} [options] */
  function exportBomCsv(options = {}) {
    const rows = Array.isArray(options.rows) ? options.rows : buildBomRows({ materialsEngine: deps.materialsEngine, ...options });
    const hasPartRows = rows.some((r) => r && !r.isTotal);
    if (!hasPartRows) {
      toast('No model bodies loaded to export BOM.', 'warning');
      return { filename: '', csv: '', rows, method: 'empty' };
    }

    const csv = buildBomCsv(rows);
    const rawName = options.modelName || store.get('modelName') || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
    const filename = sanitizeFilename(String(rawName).replace(/\.[^/.]+$/, ''), 'CAD_Model') + '_BOM.csv';

    const sent = postHost({
      type: 'SAVE_FILE',
      action: 'SAVE_FILE',
      format: 'csv',
      mimeType: 'text/csv;charset=utf-8',
      encoding: 'utf8',
      data: csv,
      fileName: filename,
      defaultName: filename
    });
    if (sent === true) {
      toast('Opening Save dialog...');
      return { filename, csv, rows, method: 'webview' };
    }

    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body?.appendChild(a);
        a.click();
        document.body?.removeChild(a);
        URL.revokeObjectURL?.(url);
        toast(`BOM exported (${filename})`);
        return { filename, csv, rows, method: 'download' };
      } catch (err) {
        toast(`BOM export failed: ${err && err.message ? err.message : err}`, 'error');
        return { filename, csv, rows, method: 'error' };
      }
    }
    return { filename, csv, rows, method: 'memory' };
  }

  /** @param {{ rows?: any[], bodies?: any[], unit?: string }} [options] */
  async function copyBomTable(options = {}) {
    const rows = Array.isArray(options.rows) ? options.rows : buildBomRows({ materialsEngine: deps.materialsEngine, ...options });
    const hasPartRows = rows.some((r) => r && !r.isTotal);
    if (!hasPartRows) {
      toast('No model bodies loaded to copy BOM.', 'warning');
      return { tsv: '', rows, method: 'empty' };
    }

    const tsv = buildBomTsv(rows);

    const sent = postHost({
      type: 'COPY_TEXT',
      action: 'COPY_TEXT',
      text: tsv
    });
    if (sent === true) {
      toast('Copying BOM table to clipboard...');
      return { tsv, rows, method: 'webview' };
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(tsv);
        toast('BOM table copied to clipboard');
        return { tsv, rows, method: 'clipboard' };
      } catch (err) {
        toast(`Failed to copy BOM table to clipboard: ${err && err.message ? err.message : err}`, 'error');
        return { tsv, rows, method: 'none' };
      }
    }
    toast('Clipboard copy is unavailable in this environment.', 'warning');
    return { tsv, rows, method: 'none' };
  }

  // =========================================================================
  // 4. Lifecycle: init() & dispose()
  // =========================================================================
  /** @param {any} target @param {string} type @param {Function} handler @param {boolean} [capture=false] */
  function addTrackedListener(target, type, handler, capture = false) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, capture);
    unsubscribers.push(() => target.removeEventListener?.(type, handler, capture));
  }

  /** @param {any} target */
  function isEditableElementTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = String(target.type || 'text').toLowerCase();
      return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color'].includes(type);
    }
    return Boolean(target.isContentEditable);
  }

  /** @param {{ container?: HTMLElement }} [options] */
  function init(options = {}) {
    if (isInitialized) dispose();
    targetContainer =
      options.container ||
      (typeof document !== 'undefined' ? document.getElementById('canvas-container') : null) ||
      deps.getRenderer?.()?.domElement ||
      null;

    if (targetContainer) {
      const leftDown = { active: false, x: 0, y: 0 };
      let lastHoverRaycastTs = 0;

      addTrackedListener(targetContainer, 'pointerdown', (/** @type {PointerEvent} */ e) => {
        if (!e) return;
        if (e.button === 2) {
          rightDown.active = true;
          rightDown.hasDown = true;
          rightDown.moved = false;
          rightDown.x = e.clientX;
          rightDown.y = e.clientY;
          const hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
          if (hitResult) {
            const faceData = extractHitFaceData(hitResult);
            if (faceData) lastHoveredFace = faceData;
          }
        } else {
          isPointerDragging = true;
          if (e.button === 0) {
            leftDown.active = true;
            leftDown.x = e.clientX;
            leftDown.y = e.clientY;
          }
          closeContextMenu();
          if (activeHoverGhostedBody) restoreHoverGhost();
        }
      });

      addTrackedListener(targetContainer, 'pointermove', (/** @type {PointerEvent} */ e) => {
        if (!e) return;
        if (rightDown.active) {
          if (Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) >= DRAG_THRESHOLD_PX) {
            rightDown.moved = true;
            closeContextMenu();
          }
        }
        const now = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
        if (!isPointerDragging && !rightDown.active && !isMenuOpen && !store.get('isMeasureActive') && (now - lastHoverRaycastTs >= 60)) {
          lastHoverRaycastTs = now;
          const hoverHit = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
          if (hoverHit) {
            const faceData = extractHitFaceData(hoverHit);
            if (faceData) lastHoveredFace = faceData;
          }
        }
        handleHoverGhostMove(e);
      });

      // Right-click pointerup MUST NOT deselect or close before contextmenu fires!
      addTrackedListener(targetContainer, 'pointerup', (/** @type {PointerEvent} */ e) => {
        if (!e) return;
        if (e.button === 2) {
          if (rightDown.active) {
            if (Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) >= DRAG_THRESHOLD_PX) {
              rightDown.moved = true;
            }
            rightDown.active = false;
          }
          // Stop propagation so canvas deselection handlers don't clear selection before contextmenu opens
          e.stopPropagation?.();
        } else {
          const wasShortLeft = e.button === 0 && leftDown.active && Math.hypot(e.clientX - leftDown.x, e.clientY - leftDown.y) < DRAG_THRESHOLD_PX;
          leftDown.active = false;
          isPointerDragging = false;
          if (wasShortLeft) {
            const modalBlocked = Boolean(
              deps.activeStateRegistry?.hasBlockingModalOpen?.() ||
              (typeof document !== 'undefined' && (
                document.getElementById('blueprint-preview-modal')?.classList?.contains('open') ||
                document.getElementById('command-palette-modal')?.classList?.contains('open') ||
                document.getElementById('shortcuts-overlay-modal')?.classList?.contains('open')
              ))
            );
            const toolBusy = Boolean(
              modalBlocked ||
              store.get('isMeasureActive') ||
              store.get('isSectionPickMode') ||
              store.get('isDraftPickMode') ||
              store.get('isDraggingSectionGizmo') ||
              store.get('analysisMode')
            );
            if (!toolBusy) {
              const hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
              if (hitResult && hitResult.body) {
                const faceData = extractHitFaceData(hitResult);
                if (faceData) lastHoveredFace = faceData;
                deps.assemblyTree?.selectAndFocusBody?.(hitResult.body.id, { zoom: false });
              } else {
                deps.assemblyTree?.clearAllHighlights?.();
              }
            }
          }
        }
      });

      addTrackedListener(targetContainer, 'pointerleave', () => {
        isPointerDragging = false;
        restoreHoverGhost();
      });

      addTrackedListener(targetContainer, 'dblclick', (/** @type {MouseEvent} */ e) => {
        if (!e) return;
        if (store.get('isMeasureActive') || store.get('analysisMode') || store.get('isDraggingSectionGizmo')) {
          return;
        }
        closeContextMenu();
        const hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
        if (hitResult && hitResult.body) {
          const faceData = extractHitFaceData(hitResult);
          if (faceData) lastHoveredFace = faceData;
          zoomToBody(hitResult.body.id);
        } else if (typeof deps.fitView === 'function') {
          deps.fitView();
        } else {
          deps.cameraFraming?.fitView?.();
        }
      });

      addTrackedListener(targetContainer, 'contextmenu', (/** @type {MouseEvent} */ e) => {
        if (!e) return;
        if (store.get('isMeasureActive')) {
          closeContextMenu();
          rightDown.active = false;
          rightDown.hasDown = false;
          rightDown.moved = false;
          return;
        }
        e.preventDefault?.();

        let wasDragged = false;
        if (rightDown.hasDown) {
          wasDragged = rightDown.moved || Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) >= DRAG_THRESHOLD_PX;
        }
        rightDown.active = false;
        rightDown.hasDown = false;
        rightDown.moved = false;

        if (wasDragged) {
          closeContextMenu();
          return;
        }
        const hitResult = raycastVisibleBody(e.clientX, e.clientY, targetContainer);
        if (!hitResult || !hitResult.body) {
          openCanvasContextMenu(e.clientX, e.clientY);
          return;
        }
        const faceData = extractHitFaceData(hitResult);
        if (faceData) lastHoveredFace = faceData;
        openContextMenu(hitResult.body, e.clientX, e.clientY, faceData);
      });
    }

    if (typeof window !== 'undefined') {
      addTrackedListener(window, 'keydown', (/** @type {KeyboardEvent} */ e) => {
        if (!e) return;
        if (e.key === 'Alt' || e.altKey) isAltHeld = true;

        const isNormalToKey = e.code === 'KeyN' || (!e.code && (e.key === 'n' || e.key === 'N'));
        if (
          isNormalToKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          !store.get('isInputFocused') &&
          !isEditableElementTarget(e.target) &&
          !store.get('selectedFaceInfo') &&
          lastHoveredFace &&
          lastHoveredFace.worldNormal
        ) {
          const cmdOpen = typeof document !== 'undefined' && document.getElementById('command-palette-modal')?.classList?.contains('open');
          const shortOpen = typeof document !== 'undefined' && document.getElementById('shortcuts-overlay-modal')?.classList?.contains('open');
          const bpOpen = typeof document !== 'undefined' && (
            document.getElementById('blueprint-preview-modal')?.classList?.contains('open') ||
            document.getElementById('blueprint-preview-modal')?.style?.display === 'flex'
          );
          const regBlocked = Boolean(deps.activeStateRegistry?.hasBlockingModalOpen?.());
          if (!cmdOpen && !shortOpen && !bpOpen && !regBlocked) {
            if (invokeAlignNormalToFace(lastHoveredFace.worldNormal, lastHoveredFace.hitPoint)) {
              e.preventDefault?.();
              e.stopImmediatePropagation?.();
              toast('Aligned Normal To Face');
            }
          }
        }
      }, true);
      addTrackedListener(window, 'keyup', (/** @type {KeyboardEvent} */ e) => {
        if (e && (e.key === 'Alt' || !e.altKey)) {
          isAltHeld = false;
          restoreHoverGhost();
        }
      });
      addTrackedListener(window, 'blur', () => {
        isAltHeld = false;
        isPointerDragging = false;
        rightDown.active = false;
        rightDown.hasDown = false;
        rightDown.moved = false;
        restoreHoverGhost();
        closeContextMenu();
      });
      addTrackedListener(window, 'resize', () => {
        if (isMenuOpen) closeContextMenu();
      });
    }

    unsubscribers.push(
      store.on('modelLoaded', () => {
        lastHoveredFace = null;
        closeContextMenu();
      })
    );

    if (typeof document !== 'undefined') {
      const handleOutsidePointer = (/** @type {PointerEvent} */ e) => {
        if (!isMenuOpen || !menuElement) return;
        if (e?.target && menuElement.contains?.(/** @type {Node} */ (e.target))) return;
        if (e?.button === 2 && targetContainer?.contains?.(/** @type {Node} */ (e.target))) return;
        closeContextMenu();
      };
      addTrackedListener(document, 'pointerdown', handleOutsidePointer);

      if (typeof document.getElementById === 'function') {
        const btnCsv = /** @type {any} */ (document.getElementById('btn-export-bom-csv'));
        if (btnCsv && !btnCsv._v4Bound) {
          btnCsv._v4Bound = true;
          addTrackedListener(btnCsv, 'click', () => exportBomCsv());
          unsubscribers.push(() => {
            btnCsv._v4Bound = false;
          });
        }
        const btnCopy = /** @type {any} */ (document.getElementById('btn-copy-bom'));
        if (btnCopy && !btnCopy._v4Bound) {
          btnCopy._v4Bound = true;
          addTrackedListener(btnCopy, 'click', () => {
            copyBomTable().catch((err) => {
              toast(`Failed to copy BOM table: ${err && err.message ? err.message : err}`, 'error');
            });
          });
          unsubscribers.push(() => {
            btnCopy._v4Bound = false;
          });
        }
      }
    }

    isInitialized = true;
    return true;
  }

  function dispose() {
    while (unsubscribers.length > 0) {
      try {
        unsubscribers.pop()?.();
      } catch (_) {}
    }
    restoreHoverGhost();
    closeContextMenu();
    if (menuElement?.parentNode) menuElement.parentNode.removeChild(menuElement);
    menuElement = null;
    targetContainer = null;
    lastHoveredFace = null;
    isAltHeld = false;
    isPointerDragging = false;
    rightDown.active = false;
    rightDown.hasDown = false;
    rightDown.moved = false;
    isInitialized = false;
  }

  return {
    DRAG_THRESHOLD_PX,
    HOVER_GHOST_OPACITY,
    init,
    dispose,
    openContextMenu,
    openCanvasContextMenu,
    closeContextMenu,
    isContextMenuOpen: () => isMenuOpen,
    getActiveMenuKind: () => activeMenuKind,
    getActiveContextBody: () => activeContextBody,
    getActiveHoverGhostedBody: () => activeHoverGhostedBody,
    getLastHoveredFace,
    setLastHoveredFace,
    extractHitFaceData,
    zoomToBody,
    restoreHoverGhost,
    raycastVisibleBody,
    computeBodyEnvelopeMm,
    buildBomRows: (opts = {}) => buildBomRows({ materialsEngine: deps.materialsEngine, ...opts }),
    buildBomCsv,
    buildBomTsv,
    exportBomCsv,
    copyBomTable
  };
}
