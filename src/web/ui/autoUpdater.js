/**
 * QuickLook CAD Studio v4 - Autonomous In-App Auto-Updater (ES module)
 * 1-click morphing button, single-line highlights drawer, 12h rate-limited GitHub API cache,
 * strict .qlplugin binary asset verification, and CSP-compliant DOM event binding.
 */

import { APP_CURRENT_VERSION } from '../core/cadStore.js';

/**
 * Compare two semantic version strings (e.g. 'v4.0.1' > 'v4.0.0').
 * @param {string} remoteVer
 * @param {string} currentVer
 * @returns {boolean}
 */
export function isNewerVersion(remoteVer, currentVer) {
  if (!remoteVer || !currentVer) return false;
  const clean = (/** @type {string} */ v) =>
    String(v)
      .replace(/^[^\d]*/, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const r = clean(remoteVer);
  const c = clean(currentVer);
  const maxLen = Math.max(r.length, c.length);
  for (let i = 0; i < maxLen; i++) {
    const rPart = r[i] || 0;
    const cPart = c[i] || 0;
    if (rPart > cPart) return true;
    if (rPart < cPart) return false;
  }
  return false;
}

/**
 * Extract a concise highlight summary line from a GitHub release object.
 * @param {{ body?: string, name?: string, tag_name?: string } | null | undefined} release
 * @returns {string}
 */
export function extractReleaseHighlights(release) {
  if (!release) return 'Performance improvements, multi-CAD support & bug fixes.';
  const body = release.body || '';

  const commentMatch = body.match(/<!--\s*(?:highlights?|summary)\s*:\s*([^\r\n>]+)-->/i);
  if (commentMatch && commentMatch[1].trim()) return commentMatch[1].trim();

  const lines = body.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const m = line.match(/^(?:[*_\-`#\s]*)(?:Highlights?|What'?s\s*New|Summary|Key\s*Features?)\s*:\s*([^\r\n]+)/i);
    if (m && m[1].trim()) {
      return m[1].replace(/[*_`]+$/, '').trim();
    }
  }

  if (release.name && release.name.trim() && release.name.trim() !== release.tag_name) {
    return release.name.trim();
  }

  for (const rawLine of lines) {
    const line = rawLine.replace(/^[#*\-\s>]+/, '').trim();
    if (line.length > 5 && !line.startsWith('![')) {
      return line;
    }
  }

  return 'Performance improvements, multi-CAD support & bug fixes.';
}

/**
 * Strictly resolve a downloadable .qlplugin binary asset URL (never falls back to html_url).
 * @param {{ assets?: Array<{ name?: string, browser_download_url?: string }> } | null | undefined} release
 * @returns {string | null}
 */
export function resolveBinaryAssetUrl(release) {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) {
    return null;
  }
  const qlAsset = release.assets.find(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.qlplugin') &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.trim().length > 0
  );
  return qlAsset ? qlAsset.browser_download_url.trim() : null;
}

/**
 * @param {{
 *   repo?: string,
 *   currentVersion?: string,
 *   checkIntervalMs?: number,
 *   showToast?: (msg: string) => void,
 *   postHostMessage?: (payload: Record<string, any>) => void
 * }} [deps]
 */
export function createAutoUpdater(deps = {}) {
  const repo = deps.repo || 'Mostafa214/QuickLook.Plugin.StepViewer';
  let currentVersion = deps.currentVersion || APP_CURRENT_VERSION;
  const checkIntervalMs = deps.checkIntervalMs || 12 * 60 * 60 * 1000;
  /** @type {any} */
  let latestRelease = null;
  /** @type {'idle'|'available'|'downloading'|'completed'|'restarting'|'no_binary'} */
  let updateState = 'idle';
  let highlightsVisible = false;

  /** @param {string} msg */
  function toast(msg) {
    if (typeof deps.showToast === 'function') {
      deps.showToast(msg);
    } else if (typeof window !== 'undefined' && typeof (/** @type {any} */ (window)).showToast === 'function') {
      (/** @type {any} */ (window)).showToast(msg);
    }
  }

  /** @param {Record<string, any>} payload */
  function postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      deps.postHostMessage(payload);
      return;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
    }
  }

  /** @param {string} key */
  function safeGetStorage(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage.getItem(key);
      }
    } catch (_) {
      // ignore restricted storage
    }
    return null;
  }

  /** @param {string} key @param {string} value */
  function safeSetStorage(key, value) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(key, value);
      }
    } catch (_) {
      // ignore restricted storage
    }
  }

  /** @param {string} ver */
  function setCurrentVersion(ver) {
    if (!ver || typeof ver !== 'string') return currentVersion;
    const normalized = ver.trim().startsWith('v') ? ver.trim() : 'v' + ver.trim();
    currentVersion = normalized;
    if (typeof document !== 'undefined') {
      const verEl = document.getElementById('hint-version-text');
      if (verEl) verEl.textContent = normalized;
      const badgeEl = document.getElementById('app-version-badge');
      if (badgeEl) badgeEl.textContent = normalized;
    }
    return currentVersion;
  }

  /** @param {any} release */
  function showUpdateWidget(release) {
    if (typeof document === 'undefined') return;
    const widget = document.getElementById('update-compact-container');
    if (!widget) return;

    const binaryUrl = resolveBinaryAssetUrl(release);
    const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-update-action'));
    const btnText = document.getElementById('btn-update-text');

    if (!binaryUrl) {
      updateState = 'no_binary';
      if (btnText) btnText.textContent = 'No binary package attached to release';
      if (btn) {
        btn.disabled = true;
        btn.title = 'Release has no .qlplugin package attached yet';
      }
    } else {
      updateState = 'available';
      if (btnText) btnText.textContent = `Update to ${release.tag_name || 'latest'}`;
      if (btn) {
        btn.disabled = false;
        btn.title = 'Click to download and install update';
      }
    }

    const highlightsText = document.getElementById('update-highlights-text');
    if (highlightsText) {
      highlightsText.textContent = extractReleaseHighlights(release);
    }

    widget.style.display = 'flex';
  }

  function toggleHighlights() {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('update-highlights-drawer');
    const infoBtn = document.getElementById('btn-update-info');
    if (!drawer) return;
    highlightsVisible = !highlightsVisible;
    drawer.style.display = highlightsVisible ? 'flex' : 'none';
    if (infoBtn && infoBtn.classList) {
      infoBtn.classList.toggle('active', highlightsVisible);
    }
  }

  function dismiss() {
    if (typeof document === 'undefined') return;
    const widget = document.getElementById('update-compact-container');
    if (widget) widget.style.display = 'none';
    const drawer = document.getElementById('update-highlights-drawer');
    if (drawer) drawer.style.display = 'none';
    highlightsVisible = false;
  }

  function startDownload() {
    if (!latestRelease) return false;
    const downloadUrl = resolveBinaryAssetUrl(latestRelease);
    const btn = /** @type {HTMLButtonElement | null} */ (
      typeof document !== 'undefined' ? document.getElementById('btn-update-action') : null
    );
    const btnText = typeof document !== 'undefined' ? document.getElementById('btn-update-text') : null;
    const pFill = typeof document !== 'undefined' ? document.getElementById('btn-update-progress-fill') : null;

    if (!downloadUrl) {
      updateState = 'no_binary';
      if (btnText) btnText.textContent = 'No binary package attached to release';
      if (btn) {
        btn.classList.remove('is-downloading');
        btn.disabled = true;
      }
      toast('No binary package attached to release.');
      return false;
    }

    updateState = 'downloading';
    if (btn) {
      btn.classList.add('is-downloading');
      btn.style.cursor = 'wait';
    }
    if (pFill) pFill.style.width = '0%';
    if (btnText) btnText.textContent = 'Downloading 0%';

    postHost({
      type: 'START_UPDATE_DOWNLOAD',
      action: 'START_UPDATE_DOWNLOAD',
      downloadUrl,
      version: latestRelease.tag_name
    });
    return true;
  }

  function applyRestart() {
    updateState = 'restarting';
    const btn = /** @type {HTMLButtonElement | null} */ (
      typeof document !== 'undefined' ? document.getElementById('btn-update-action') : null
    );
    const btnText = typeof document !== 'undefined' ? document.getElementById('btn-update-text') : null;
    if (btn) {
      btn.disabled = true;
      btn.style.opacity = '0.9';
      btn.style.cursor = 'wait';
    }
    if (btnText) {
      btnText.innerHTML =
        '<span class="spinner" style="display:inline-block;width:11px;height:11px;margin-inline-end:5px;"></span> Restarting...';
    }

    postHost({
      type: 'APPLY_UPDATE_AND_RESTART',
      action: 'APPLY_UPDATE_AND_RESTART'
    });
  }

  function handleButtonClick() {
    if (updateState === 'available') {
      startDownload();
    } else if (updateState === 'completed') {
      applyRestart();
    } else if (updateState === 'no_binary') {
      toast('No binary package attached to release.');
    }
  }

  async function checkForUpdates(force = false) {
    if (updateState === 'downloading' || updateState === 'restarting') return;
    const now = Date.now();
    const lastCheck = parseInt(safeGetStorage('cad_last_update_check') || '0', 10);

    if (!force && now - lastCheck < checkIntervalMs) {
      const cached = safeGetStorage('cad_cached_release_info');
      if (cached) {
        try {
          const release = JSON.parse(cached);
          if (isNewerVersion(release.tag_name, currentVersion)) {
            latestRelease = release;
            showUpdateWidget(release);
          }
        } catch (_) {
          // ignore malformed cache
        }
      }
      return;
    }

    if (force) toast('Checking for updates on GitHub...');

    try {
      const resp = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github.v3+json' }
      });
      if (!resp.ok) {
        if (force) toast('Unable to connect to GitHub server.');
        return;
      }

      const release = await resp.json();
      safeSetStorage('cad_last_update_check', String(now));
      safeSetStorage('cad_cached_release_info', JSON.stringify(release));

      if (isNewerVersion(release.tag_name, currentVersion)) {
        latestRelease = release;
        showUpdateWidget(release);
        if (force) toast(`New version ${release.tag_name} is available!`);
      } else if (force) {
        toast(`StepViewer is up to date (${currentVersion}).`);
      }
    } catch (_) {
      if (force) toast('Error checking for updates.');
    }
  }

  /** @param {number} percent @param {number} [receivedBytes] @param {number} [totalBytes] */
  function onUpdateDownloadProgress(percent, receivedBytes, totalBytes) {
    if (typeof document === 'undefined') return;
    const pFill = document.getElementById('btn-update-progress-fill');
    const btnText = document.getElementById('btn-update-text');
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    if (pFill) pFill.style.width = pct + '%';
    if (btnText) {
      if (totalBytes && totalBytes > 0) {
        const recMb = ((receivedBytes || 0) / (1024 * 1024)).toFixed(1);
        const totMb = (totalBytes / (1024 * 1024)).toFixed(1);
        btnText.textContent = `Downloading ${pct}% (${recMb}/${totMb} MB)`;
      } else {
        btnText.textContent = `Downloading ${pct}%`;
      }
    }
  }

  function onUpdateDownloadCompleted() {
    updateState = 'completed';
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-update-action');
    const btnText = document.getElementById('btn-update-text');
    const pFill = document.getElementById('btn-update-progress-fill');

    if (pFill) pFill.style.width = '100%';
    if (btn) {
      btn.classList.remove('is-downloading');
      btn.classList.add('is-completed');
      btn.style.cursor = 'pointer';
    }
    if (btnText) {
      btnText.innerHTML =
        '<svg class="update-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">' +
        '<path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>' +
        '</svg><span>Restart QuickLook</span>';
    }
    toast('Download complete. Click Restart QuickLook to apply.');
  }

  /** @param {string} [errorMsg] */
  function onUpdateError(errorMsg) {
    updateState = 'available';
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('btn-update-action');
      const btnText = document.getElementById('btn-update-text');
      const pFill = document.getElementById('btn-update-progress-fill');
      if (btn) {
        btn.classList.remove('is-downloading');
        btn.style.cursor = 'pointer';
      }
      if (pFill) pFill.style.width = '0%';
      if (btnText) btnText.textContent = 'Retry Update';
    }
    toast('Update failed: ' + (errorMsg || 'Unknown error'));
  }

  function bindDomListeners() {
    if (typeof document === 'undefined') return;
    const btnAction = /** @type {any} */ (document.getElementById('btn-update-action'));
    if (btnAction && !btnAction._autoUpdaterBound) {
      btnAction._autoUpdaterBound = true;
      btnAction.addEventListener('click', () => handleButtonClick());
    }
    const btnInfo = /** @type {any} */ (document.getElementById('btn-update-info'));
    if (btnInfo && !btnInfo._autoUpdaterBound) {
      btnInfo._autoUpdaterBound = true;
      btnInfo.addEventListener('click', () => toggleHighlights());
    }
    const btnDismiss = /** @type {any} */ (document.getElementById('btn-update-dismiss'));
    if (btnDismiss && !btnDismiss._autoUpdaterBound) {
      btnDismiss._autoUpdaterBound = true;
      btnDismiss.addEventListener('click', () => dismiss());
    }
    const btnCheck = /** @type {any} */ (document.getElementById('btn-check-update'));
    if (btnCheck && !btnCheck._autoUpdaterBound) {
      btnCheck._autoUpdaterBound = true;
      btnCheck.addEventListener('click', () => checkForUpdates(true));
    }
  }

  return {
    repo,
    getCurrentVersion: () => currentVersion,
    getUpdateState: () => updateState,
    getLatestRelease: () => latestRelease,
    setCurrentVersion,
    isNewer: isNewerVersion,
    extractHighlights: extractReleaseHighlights,
    resolveBinaryAssetUrl,
    checkForUpdates,
    showUpdateWidget,
    toggleHighlights,
    dismiss,
    handleButtonClick,
    startDownload,
    applyRestart,
    bindDomListeners,
    onUpdateDownloadProgress,
    onUpdateDownloadCompleted,
    onUpdateError
  };
}
