/**
 * Autonomous In-App Auto-Updater & Version Checker (v3.0)
 * 1-click morphing button, single-line highlights drawer, rate-limited GitHub API cache,
 * strict .qlplugin binary asset verification, and CSP-compliant DOM event binding.
 */
(function (rootScope) {
  'use strict';

  function getInitialVersion() {
    if (typeof APP_CURRENT_VERSION === 'string' && APP_CURRENT_VERSION) {
      return APP_CURRENT_VERSION;
    }
    if (typeof window !== 'undefined' && typeof window.APP_CURRENT_VERSION === 'string' && window.APP_CURRENT_VERSION) {
      return window.APP_CURRENT_VERSION;
    }
    return 'v3.0.2';
  }

  function postHostMessage(payload) {
    if (typeof notifyHost === 'function') {
      notifyHost(payload);
      return;
    }
    if (typeof window !== 'undefined' && typeof window.notifyHost === 'function') {
      window.notifyHost(payload);
      return;
    }
    if (typeof window !== 'undefined' && window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
      window.chrome.webview.postMessage(payload);
    }
  }

  function safeGetStorage(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage.getItem(key);
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[AutoUpdater] Storage read skipped:', err && err.message ? err.message : err);
      }
    }
    return null;
  }

  function safeSetStorage(key, value) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(key, value);
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[AutoUpdater] Storage write skipped:', err && err.message ? err.message : err);
      }
    }
  }

  const AutoUpdater = {
    repo: 'Mostafa214/QuickLook.Plugin.StepViewer',
    currentVersion: getInitialVersion(),
    checkIntervalMs: 12 * 60 * 60 * 1000, // 12 hours rate-limit guard
    latestRelease: null,
    updateState: 'idle', // 'idle' | 'available' | 'downloading' | 'completed' | 'restarting' | 'no_binary'
    highlightsVisible: false,

    setCurrentVersion(ver) {
      if (!ver || typeof ver !== 'string') return this.currentVersion;
      const normalized = ver.trim().startsWith('v') ? ver.trim() : ('v' + ver.trim());
      this.currentVersion = normalized;
      if (typeof window !== 'undefined') {
        window.APP_CURRENT_VERSION = normalized;
      }
      if (typeof document !== 'undefined') {
        const verEl = document.getElementById('hint-version-text');
        if (verEl) verEl.innerText = normalized;
      }
      return this.currentVersion;
    },

    // Robust Semantic Version comparator (supports v1.0.1, v1.1.0, v2.0, v3.0.2, etc.)
    isNewer(remoteVer, currentVer) {
      if (!remoteVer || !currentVer) return false;
      const clean = (v) => String(v).replace(/^[^\d]*/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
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
    },

    extractHighlights(release) {
      if (!release) return 'Performance improvements, multi-CAD support & bug fixes.';
      const body = release.body || '';

      const commentMatch = body.match(/<!--\s*(?:highlights?|summary)\s*:\s*([^\r\n>]+)-->/i);
      if (commentMatch && commentMatch[1].trim()) return commentMatch[1].trim();

      const lines = body.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        const m = line.match(/^(?:[\*_\-`#\s]*)(?:Highlights?|What'?s\s*New|Summary|Key\s*Features?)\s*:\s*([^\r\n]+)/i);
        if (m && m[1].trim()) {
          return m[1].replace(/[\*_`]+$/, '').trim();
        }
      }

      if (release.name && release.name.trim() && release.name.trim() !== release.tag_name) {
        return release.name.trim();
      }

      for (const rawLine of lines) {
        const line = rawLine.replace(/^[#\*\-\s>]+/, '').trim();
        if (line.length > 5 && !line.startsWith('![')) {
          return line;
        }
      }

      return 'Performance improvements, multi-CAD support & bug fixes.';
    },

    resolveBinaryAssetUrl(release) {
      if (!release || !Array.isArray(release.assets) || release.assets.length === 0) {
        return null;
      }
      const qlAsset = release.assets.find(a =>
        a && typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.qlplugin') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.trim().length > 0
      );
      return qlAsset ? qlAsset.browser_download_url.trim() : null;
    },

    async checkForUpdates(force = false) {
      if (this.updateState === 'downloading' || this.updateState === 'restarting') return;
      const now = Date.now();
      const lastCheck = parseInt(safeGetStorage('cad_last_update_check') || '0', 10);

      if (!force && (now - lastCheck < this.checkIntervalMs)) {
        const cached = safeGetStorage('cad_cached_release_info');
        if (cached) {
          try {
            const release = JSON.parse(cached);
            if (this.isNewer(release.tag_name, this.currentVersion)) {
              this.latestRelease = release;
              this.showUpdateWidget(release);
            }
          } catch (err) {
            if (typeof console !== 'undefined' && typeof console.warn === 'function') {
              console.warn('[AutoUpdater] Cached release info invalid:', err && err.message ? err.message : err);
            }
          }
        }
        return;
      }

      if (force && typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast('Checking for updates on GitHub...');
      }

      try {
        const resp = await fetch(`https://api.github.com/repos/${this.repo}/releases/latest`, {
          headers: { 'Accept': 'application/vnd.github.v3+json' }
        });
        if (!resp.ok) {
          if (force && typeof window !== 'undefined' && typeof window.showToast === 'function') {
            window.showToast('Unable to connect to GitHub server.');
          }
          return;
        }

        const release = await resp.json();
        safeSetStorage('cad_last_update_check', String(now));
        safeSetStorage('cad_cached_release_info', JSON.stringify(release));

        if (this.isNewer(release.tag_name, this.currentVersion)) {
          this.latestRelease = release;
          this.showUpdateWidget(release);
          if (force && typeof window !== 'undefined' && typeof window.showToast === 'function') {
            window.showToast(`New version ${release.tag_name} is available!`);
          }
        } else if (force && typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(`StepViewer is up to date (${this.currentVersion}).`);
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('AutoUpdate check failed:', err);
        }
        if (force && typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast('Error checking for updates.');
        }
      }
    },

    showUpdateWidget(release) {
      if (typeof document === 'undefined') return;
      const widget = document.getElementById('update-compact-container');
      if (!widget) return;

      const binaryUrl = this.resolveBinaryAssetUrl(release);
      const btn = document.getElementById('btn-update-action');
      const btnText = document.getElementById('btn-update-text');

      if (!binaryUrl) {
        this.updateState = 'no_binary';
        if (btnText) btnText.innerText = 'No binary package attached to release';
        if (btn) {
          btn.disabled = true;
          btn.title = 'Release has no .qlplugin package attached yet';
        }
      } else {
        this.updateState = 'available';
        if (btnText) btnText.innerText = `Update to ${release.tag_name || 'latest'}`;
        if (btn) {
          btn.disabled = false;
          btn.title = 'Click to download and install update';
        }
      }

      const highlightsText = document.getElementById('update-highlights-text');
      if (highlightsText) {
        highlightsText.innerText = this.extractHighlights(release);
      }

      widget.style.display = 'flex';
    },

    toggleHighlights() {
      if (typeof document === 'undefined') return;
      const drawer = document.getElementById('update-highlights-drawer');
      const infoBtn = document.getElementById('btn-update-info');
      if (!drawer) return;
      this.highlightsVisible = !this.highlightsVisible;
      drawer.style.display = this.highlightsVisible ? 'flex' : 'none';
      if (infoBtn && infoBtn.classList) {
        infoBtn.classList.toggle('active', this.highlightsVisible);
      }
    },

    dismiss() {
      if (typeof document === 'undefined') return;
      const widget = document.getElementById('update-compact-container');
      if (widget) widget.style.display = 'none';
      const drawer = document.getElementById('update-highlights-drawer');
      if (drawer) drawer.style.display = 'none';
      this.highlightsVisible = false;
    },

    handleButtonClick() {
      if (this.updateState === 'available') {
        this.startDownload();
      } else if (this.updateState === 'completed') {
        this.applyRestart();
      } else if (this.updateState === 'no_binary') {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast('No binary package attached to release.');
        }
      }
    },

    startDownload() {
      if (!this.latestRelease) return;

      // Strictly require a valid .qlplugin asset; NEVER fall back to release.html_url
      const downloadUrl = this.resolveBinaryAssetUrl(this.latestRelease);
      const btn = typeof document !== 'undefined' ? document.getElementById('btn-update-action') : null;
      const btnText = typeof document !== 'undefined' ? document.getElementById('btn-update-text') : null;
      const pFill = typeof document !== 'undefined' ? document.getElementById('btn-update-progress-fill') : null;

      if (!downloadUrl) {
        this.updateState = 'no_binary';
        if (btnText) btnText.innerText = 'No binary package attached to release';
        if (btn) {
          btn.classList.remove('is-downloading');
          btn.disabled = true;
        }
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast('No binary package attached to release.');
        }
        return false;
      }

      this.updateState = 'downloading';

      if (btn) {
        btn.classList.add('is-downloading');
        btn.style.cursor = 'wait';
      }
      if (pFill) pFill.style.width = '0%';
      if (btnText) btnText.innerText = 'Downloading 0%';

      postHostMessage({
        type: 'START_UPDATE_DOWNLOAD',
        action: 'START_UPDATE_DOWNLOAD',
        downloadUrl: downloadUrl,
        version: this.latestRelease.tag_name
      });
      return true;
    },

    applyRestart() {
      this.updateState = 'restarting';
      const btn = typeof document !== 'undefined' ? document.getElementById('btn-update-action') : null;
      const btnText = typeof document !== 'undefined' ? document.getElementById('btn-update-text') : null;
      if (btn) {
        btn.disabled = true;
        btn.style.opacity = '0.9';
        btn.style.cursor = 'wait';
      }
      if (btnText) {
        btnText.innerHTML = '<span class="spinner" style="display:inline-block;width:11px;height:11px;margin-inline-end:5px;"></span> Restarting...';
      }

      postHostMessage({
        type: 'APPLY_UPDATE_AND_RESTART',
        action: 'APPLY_UPDATE_AND_RESTART'
      });
    },

    bindDomListeners() {
      if (typeof document === 'undefined') return;
      const btnAction = document.getElementById('btn-update-action');
      if (btnAction && !btnAction._autoUpdaterBound) {
        btnAction._autoUpdaterBound = true;
        btnAction.addEventListener('click', () => this.handleButtonClick());
      }

      const btnInfo = document.getElementById('btn-update-info');
      if (btnInfo && !btnInfo._autoUpdaterBound) {
        btnInfo._autoUpdaterBound = true;
        btnInfo.addEventListener('click', () => this.toggleHighlights());
      }

      const btnDismiss = document.getElementById('btn-update-dismiss');
      if (btnDismiss && !btnDismiss._autoUpdaterBound) {
        btnDismiss._autoUpdaterBound = true;
        btnDismiss.addEventListener('click', () => this.dismiss());
      }

      const btnCheck = document.getElementById('btn-check-update');
      if (btnCheck && !btnCheck._autoUpdaterBound) {
        btnCheck._autoUpdaterBound = true;
        btnCheck.addEventListener('click', () => this.checkForUpdates(true));
      }
    }
  };

  function onUpdateDownloadProgress(percent, receivedBytes, totalBytes) {
    if (typeof document === 'undefined') return;
    const pFill = document.getElementById('btn-update-progress-fill');
    const btnText = document.getElementById('btn-update-text');
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    if (pFill) pFill.style.width = pct + '%';
    if (btnText) {
      if (totalBytes && totalBytes > 0) {
        const recMb = (receivedBytes / (1024 * 1024)).toFixed(1);
        const totMb = (totalBytes / (1024 * 1024)).toFixed(1);
        btnText.innerText = `Downloading ${pct}% (${recMb}/${totMb} MB)`;
      } else {
        btnText.innerText = `Downloading ${pct}%`;
      }
    }
  }

  function onUpdateDownloadCompleted() {
    AutoUpdater.updateState = 'completed';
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
      btnText.innerHTML = `
        <svg class="update-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
        </svg>
        <span>Restart QuickLook</span>
      `;
    }
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast('Download complete. Click Restart QuickLook to apply.');
    }
  }

  function onUpdateError(errorMsg) {
    AutoUpdater.updateState = 'available';
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('btn-update-action');
      const btnText = document.getElementById('btn-update-text');
      const pFill = document.getElementById('btn-update-progress-fill');
      if (btn) {
        btn.classList.remove('is-downloading');
        btn.style.cursor = 'pointer';
      }
      if (pFill) pFill.style.width = '0%';
      if (btnText) btnText.innerText = 'Retry Update';
    }
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast('Update failed: ' + (errorMsg || 'Unknown error'));
    }
  }

  if (typeof window !== 'undefined') {
    window.AutoUpdater = AutoUpdater;
    window.onUpdateDownloadProgress = onUpdateDownloadProgress;
    window.onUpdateDownloadCompleted = onUpdateDownloadCompleted;
    window.onUpdateError = onUpdateError;

    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', () => AutoUpdater.bindDomListeners());
      } else {
        AutoUpdater.bindDomListeners();
      }
    }
  } else if (rootScope) {
    rootScope.AutoUpdater = AutoUpdater;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AutoUpdater;
  }
})(typeof self !== 'undefined' ? self : this);
