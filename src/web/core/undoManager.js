/**
 * Zero-dependency ES2022 Undo/Redo command history stack for CAD workbench actions.
 */

/**
 * @typedef {Object} UndoEntry
 * @property {string} label
 * @property {() => void} undo
 * @property {() => void} redo
 */

/**
 * @typedef {Object} UndoState
 * @property {boolean} canUndo
 * @property {boolean} canRedo
 * @property {string} undoLabel
 * @property {string} redoLabel
 * @property {number} undoCount
 * @property {number} redoCount
 */

/**
 * @typedef {Object} UndoActionResult
 * @property {boolean} ok
 * @property {string} label
 */

/**
 * @typedef {Object} UndoManagerOptions
 * @property {number} [maxDepth=50]
 * @property {((state: UndoState) => void) | null} [onChange=null]
 */

/**
 * Create an isolated Undo/Redo manager with re-entrancy protection during replay.
 * @param {UndoManagerOptions} [options]
 */
export function createUndoManager(options = {}) {
  const rawMaxDepth = Number(options && options.maxDepth);
  const maxDepth = Number.isFinite(rawMaxDepth) && rawMaxDepth >= 1 ? Math.floor(rawMaxDepth) : 50;
  const onChange = options && typeof options.onChange === 'function' ? options.onChange : null;

  /** @type {UndoEntry[]} */
  const undoStack = [];
  /** @type {UndoEntry[]} */
  const redoStack = [];
  let replaying = false;

  /** @returns {UndoState} */
  function getState() {
    const topUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;
    const topRedo = redoStack.length > 0 ? redoStack[redoStack.length - 1] : null;
    return {
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      undoLabel: topUndo ? topUndo.label : '',
      redoLabel: topRedo ? topRedo.label : '',
      undoCount: undoStack.length,
      redoCount: redoStack.length
    };
  }

  function notify() {
    if (onChange) {
      onChange(getState());
    }
  }

  /**
   * Push a reversible action onto the undo stack. Ignored while replaying undo/redo.
   * @param {UndoEntry} entry
   * @returns {boolean}
   */
  function push(entry) {
    if (replaying) return false;
    if (!entry || typeof entry.undo !== 'function' || typeof entry.redo !== 'function') {
      return false;
    }
    const label = typeof entry.label === 'string' ? entry.label : '';
    undoStack.push({
      label,
      undo: entry.undo,
      redo: entry.redo
    });
    redoStack.length = 0;
    while (undoStack.length > maxDepth) {
      undoStack.shift();
    }
    notify();
    return true;
  }

  /**
   * Undo the most recent action and move it onto the redo stack.
   * @returns {UndoActionResult}
   */
  function undo() {
    if (replaying || undoStack.length === 0) {
      return { ok: false, label: '' };
    }
    const entry = undoStack.pop();
    if (!entry) {
      return { ok: false, label: '' };
    }
    replaying = true;
    try {
      entry.undo();
    } finally {
      replaying = false;
    }
    redoStack.push(entry);
    while (redoStack.length > maxDepth) {
      redoStack.shift();
    }
    notify();
    return { ok: true, label: entry.label };
  }

  /**
   * Redo the most recently undone action and move it back onto the undo stack.
   * @returns {UndoActionResult}
   */
  function redo() {
    if (replaying || redoStack.length === 0) {
      return { ok: false, label: '' };
    }
    const entry = redoStack.pop();
    if (!entry) {
      return { ok: false, label: '' };
    }
    replaying = true;
    try {
      entry.redo();
    } finally {
      replaying = false;
    }
    undoStack.push(entry);
    while (undoStack.length > maxDepth) {
      undoStack.shift();
    }
    notify();
    return { ok: true, label: entry.label };
  }

  function canUndo() {
    return undoStack.length > 0;
  }

  function canRedo() {
    return redoStack.length > 0;
  }

  function isReplaying() {
    return replaying;
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    notify();
  }

  return {
    push,
    undo,
    redo,
    canUndo,
    canRedo,
    isReplaying,
    clear,
    getState
  };
}
