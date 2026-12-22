/**
 * QuickLook CAD Studio v4.6.5 - Active State Registry
 *
 * Single source of truth for:
 * - Active viewport tool chips (#active-tools-strip)
 * - Drawer tab active indicator dots
 * - Strict 10-layer single-step Escape handling
 * - Blocking modal detection
 * - Workspace "Reset All" and QuickLook file-switch teardown
 */

/**
 * Lower numeric value means higher Escape dismissal priority.
 */
export const ESC_PRIORITY = Object.freeze({
  RECORDING: 10,
  PICK_MODE: 20,
  CONTEXT_MENU: 30,
  POPOVER: 40,
  MODAL: 50,
  CLEAN_HUD: 60,
  HIGHLIGHT: 70,
  DRAWER: 80,
  VIEWPORT_TOOL: 90
});

/** @type {Record<string, number>} */
const CATEGORY_PRIORITY_MAP = Object.freeze({
  recording: ESC_PRIORITY.RECORDING,
  pick_mode: ESC_PRIORITY.PICK_MODE,
  context_menu: ESC_PRIORITY.CONTEXT_MENU,
  popover: ESC_PRIORITY.POPOVER,
  modal: ESC_PRIORITY.MODAL,
  clean_hud: ESC_PRIORITY.CLEAN_HUD,
  highlight: ESC_PRIORITY.HIGHLIGHT,
  drawer: ESC_PRIORITY.DRAWER,
  viewport_tool: ESC_PRIORITY.VIEWPORT_TOOL
});

/**
 * @typedef {Object} ActiveStateDescriptor
 * @property {string} id
 * @property {string} category
 * @property {number} [escPriority]
 * @property {string | null} [tab]
 * @property {string | null} [subtab]
 * @property {() => boolean} isActive
 * @property {(() => string) | null} [getChipLabel]
 * @property {(() => void) | null} [onNavigate]
 * @property {() => void} onDismiss
 * @property {(() => void) | null} [resetOnNewModel]
 * @property {boolean} [includeInResetAll]
 */

/**
 * @typedef {Object} ActiveChipItem
 * @property {string} id
 * @property {string} label
 * @property {string | null} tab
 * @property {string | null} subtab
 * @property {(() => void) | null} onNavigate
 * @property {() => void} onDismiss
 */

/**
 * @typedef {Object} RegisteredEntry
 * @property {string} id
 * @property {string} category
 * @property {number} escPriority
 * @property {number} order
 * @property {string | null} tab
 * @property {string | null} subtab
 * @property {() => boolean} isActive
 * @property {(() => string) | null} getChipLabel
 * @property {(() => void) | null} onNavigate
 * @property {() => void} onDismiss
 * @property {(() => void) | null} resetOnNewModel
 * @property {boolean} includeInResetAll
 */

/**
 * Create an active viewport state registry.
 * @param {{ store?: any, onChange?: (() => void) | null }} [options]
 */
export function createActiveStateRegistry(options = {}) {
  const { onChange = null } = options || {};

  /** @type {Map<string, RegisteredEntry>} */
  const entries = new Map();
  let nextOrder = 0;

  function notifyChange() {
    if (typeof onChange !== 'function') return;
    try {
      onChange();
    } catch (err) {
      if (typeof console !== 'undefined') {
        console.error('[ActiveStateRegistry] onChange error:', err);
      }
    }
  }

  /** @param {string} category @param {number | undefined} explicitPriority */
  function resolvePriority(category, explicitPriority) {
    if (typeof explicitPriority === 'number' && Number.isFinite(explicitPriority)) {
      return explicitPriority;
    }
    const mapped = CATEGORY_PRIORITY_MAP[category];
    return mapped !== undefined ? mapped : ESC_PRIORITY.VIEWPORT_TOOL;
  }

  /**
   * Register a controllable state entry.
   * @param {ActiveStateDescriptor} descriptor
   * @returns {() => boolean} unregister function
   */
  function register(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') {
      throw new TypeError('ActiveStateRegistry.register requires a descriptor object.');
    }
    const { id, category, isActive, onDismiss } = descriptor;
    if (typeof id !== 'string' || !id.trim()) {
      throw new TypeError('ActiveStateRegistry.register requires a non-empty string id.');
    }
    if (typeof isActive !== 'function') {
      throw new TypeError('ActiveStateRegistry.register requires an isActive() function for "' + id + '".');
    }
    if (typeof onDismiss !== 'function') {
      throw new TypeError('ActiveStateRegistry.register requires an onDismiss() function for "' + id + '".');
    }

    const cleanCategory = typeof category === 'string' && category.trim()
      ? category.trim()
      : 'viewport_tool';

    /** @type {RegisteredEntry} */
    const entry = {
      id,
      category: cleanCategory,
      escPriority: resolvePriority(cleanCategory, descriptor.escPriority),
      order: nextOrder++,
      tab: typeof descriptor.tab === 'string' && descriptor.tab.length > 0 ? descriptor.tab : null,
      subtab: typeof descriptor.subtab === 'string' && descriptor.subtab.length > 0 ? descriptor.subtab : null,
      isActive,
      getChipLabel: typeof descriptor.getChipLabel === 'function' ? descriptor.getChipLabel : null,
      onNavigate: typeof descriptor.onNavigate === 'function' ? descriptor.onNavigate : null,
      onDismiss,
      resetOnNewModel: typeof descriptor.resetOnNewModel === 'function' ? descriptor.resetOnNewModel : null,
      includeInResetAll: descriptor.includeInResetAll !== false
    };
    entries.set(id, entry);
    return () => unregister(id);
  }

  /**
   * Remove a registered entry by id.
   * @param {string} id
   * @returns {boolean}
   */
  function unregister(id) {
    return entries.delete(id);
  }

  /**
   * Return clickable/dismissible chips for active entries with non-empty labels.
   * @returns {ActiveChipItem[]}
   */
  function getActiveChips() {
    /** @type {ActiveChipItem[]} */
    const chips = [];
    for (const entry of entries.values()) {
      if (!entry.getChipLabel) continue;
      if (!entry.isActive()) continue;
      const raw = entry.getChipLabel();
      if (typeof raw !== 'string') continue;
      const label = raw.trim();
      if (!label) continue;
      chips.push({
        id: entry.id,
        label,
        tab: entry.tab,
        subtab: entry.subtab,
        onNavigate: entry.onNavigate,
        onDismiss: () => {
          entry.onDismiss();
          notifyChange();
        }
      });
    }
    return chips;
  }

  /**
   * Return the set of drawer tab IDs with at least one active entry.
   * @returns {Set<string>}
   */
  function getActiveTabs() {
    /** @type {Set<string>} */
    const tabs = new Set();
    for (const entry of entries.values()) {
      if (!entry.tab) continue;
      if (entry.isActive()) {
        tabs.add(entry.tab);
      }
    }
    return tabs;
  }

  /**
   * True whenever any registered 'modal' entry is currently active.
   * @returns {boolean}
   */
  function hasBlockingModalOpen() {
    for (const entry of entries.values()) {
      if (entry.category === 'modal' && entry.isActive()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Dismiss strictly the single highest-priority active Escape layer.
   * @returns {{ handled: boolean, id: string, category: string }}
   */
  function handleEscape() {
    const sorted = Array.from(entries.values()).sort((a, b) => {
      if (a.escPriority !== b.escPriority) return a.escPriority - b.escPriority;
      return a.order - b.order;
    });

    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i];
      if (entry.isActive()) {
        entry.onDismiss();
        notifyChange();
        return {
          handled: true,
          id: entry.id,
          category: entry.category
        };
      }
    }

    return {
      handled: false,
      id: 'REQUEST_CLOSE_PREVIEW',
      category: 'close_preview'
    };
  }

  /**
   * Dismiss every active entry opted into Reset All (includeInResetAll !== false).
   * @returns {number} count of cleared entries
   */
  function resetAllWorkspaceTools() {
    const snapshot = Array.from(entries.values());
    let cleared = 0;
    for (let i = 0; i < snapshot.length; i++) {
      const entry = snapshot[i];
      if (!entry.includeInResetAll) continue;
      if (entry.isActive()) {
        entry.onDismiss();
        cleared++;
      }
    }
    notifyChange();
    return cleared;
  }

  /**
   * Reset every registered entry unconditionally when switching CAD files.
   */
  function resetForNewModel() {
    const snapshot = Array.from(entries.values());
    for (let i = 0; i < snapshot.length; i++) {
      const entry = snapshot[i];
      if (entry.resetOnNewModel) {
        entry.resetOnNewModel();
      } else {
        entry.onDismiss();
      }
    }
    notifyChange();
  }

  return {
    register,
    unregister,
    notifyChange,
    getActiveChips,
    getActiveTabs,
    hasBlockingModalOpen,
    handleEscape,
    resetAllWorkspaceTools,
    resetForNewModel
  };
}
