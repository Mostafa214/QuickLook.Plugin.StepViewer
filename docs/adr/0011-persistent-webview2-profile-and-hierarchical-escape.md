# ADR 0011: Persistent WebView2 Profile, Cache-Busting Headers, and Hierarchical Escape Handshake

## Status
Accepted (STP-Quicklook v4.0.0 — Wave 1A)

## Context
In STP-Quicklook v3.x, two architectural flaws degraded user experience and plugin reliability:

1. **Per-PID Ephemeral WebView2 Profiles (`WebView2_Profiles\pid_{pid}`):**
   Every QuickLook process restart created a brand-new WebView2 user data folder keyed by the current process ID. Because `localStorage`, IndexedDB (`ModelCache_v8`), and Cache Storage (`OcctWasmCache`) live inside the WebView2 user data folder, user preferences, compiled Open CASCADE WebAssembly bytecode, and tessellated model caches were wiped on every QuickLook restart. Simultaneously, serving `.html`, `.js`, and `.css` with `Cache-Control: public, max-age=31536000, immutable` was only safe because the profile was ephemeral; switching to a persistent profile without cache-busting would serve stale JavaScript after plugin upgrades.

2. **Unconditional Native `VkEscape` Swallowing:**
   `StepViewerControl.ShouldForwardAcceleratorKey` intercepted `VkEscape` at the `CoreWebView2Controller.AcceleratorKeyPressed` layer and immediately forwarded `Key.Escape` to the parent QuickLook window. Pressing `Esc` to dismiss a right-click context menu, appearance popover, shortcut modal, or side drawer abruptly closed the entire QuickLook preview window instead of dismissing the active overlay.

3. **Multi-Architecture Native Loader & Export/IPC Gaps:**
   - Copying the x64 `WebView2Loader.dll` into the plugin root broke x86 and ARM64 QuickLook hosts.
   - `SAVE_FILE` (`.csv`, `.txt`, `.svg`) and `COPY_TEXT` lacked typed C# host IPC contracts, leaving BOM CSV export and clipboard copy broken inside the locked-down WebView2 sandbox.
   - Uncorrelated `MODEL_READY` / `LOAD_ERROR` callbacks could let a stale File A load clear `context.IsBusy` for File B during rapid arrow-key navigation, and overlapping `Plugin` instances could invoke `ResetForPool()` on a newer instance's pooled viewer.

## Decision
1. **Single Persistent WebView2 Profile (`WebView2_Profile_v1`):**
   - `WebViewEnvironmentManager` now uses `%LocalAppData%\pooi.moe\QuickLook\WebView2_Profile_v1` (with a matching temp fallback) so `localStorage`, `ModelCache_v8`, and `OcctWasmCache` persist across QuickLook restarts.
   - Legacy `WebView2_Profiles\pid_*` directories are cleaned up asynchronously on a background thread via `Task.Run`.
   - Static web bundles (`.html`, `.js`, `.css`) are served with `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`, and a strong `ETag` derived from file modification time and byte length (with `304 Not Modified` support on `If-None-Match`). Large immutable `.wasm` binaries retain `Cache-Control: public, max-age=31536000, immutable`.

2. **Hierarchical Escape Handshake (`REQUEST_CLOSE_PREVIEW`):**
   - `StepViewerControl.ShouldForwardAcceleratorKey` no longer intercepts `VkEscape`. Instead, `Escape` reaches the WebView2 JavaScript layer first so the UI can dismiss overlays in order (context menu -> popover -> modal -> drawer -> active tool).
   - When nothing remains to dismiss, JS posts `{ "type": "REQUEST_CLOSE_PREVIEW" }` to the host, which dispatches `Key.Escape` to the parent QuickLook WPF window.
   - `Space` and `Arrow` key forwarding remains native for instant QuickLook file navigation, gated on `Keyboard.Modifiers == ModifierKeys.None && !_isInputFocused`.

3. **Hardened WebView2 Sandbox, Crash Recovery & Multi-Arch Loading:**
   - Disable `AreBrowserAcceleratorKeysEnabled`, `IsPinchZoomEnabled`, `IsSwipeNavigationEnabled`, `IsGeneralAutofillEnabled`, `IsPasswordAutosaveEnabled`, and `IsBuiltInErrorPageEnabled`; deny `PermissionRequested` and cancel unsolicited `DownloadStarting`.
   - Subscribe to `CoreWebView2.ProcessFailed` so GPU/renderer crashes reset initialization flags and allow `Plugin` to automatically dispose and recreate a healthy `StepViewerControl` without leaving a blank window.
   - Guard static `s_pooledViewer` ownership with a monotonic `Interlocked` owner token and correlate `MODEL_READY`/`LOAD_ERROR` against `_activeStreamTokenId`.
   - Resolve `runtimes\win-{x64|x86|arm64}\native\WebView2Loader.dll` dynamically via `RuntimeInformation.ProcessArchitecture` + Win32 `LoadLibrary`, eliminating any x64-only root DLL copy in `pack-plugin.ps1`, and emit `QuickLook.Plugin.StepViewer.qlplugin.sha256`.

## Consequences
- **Positive:** Persistent caching across QuickLook restarts, zero stale JS after plugin updates, intuitive CAD-grade `Esc` dismissal, full x64/x86/ARM64 support, crash resilience, and complete typed IPC for `SAVE_FILE` / `COPY_TEXT` / `REQUEST_CLOSE_PREVIEW`.
- **Trade-offs:** JavaScript must always handle top-level `Escape` and emit `REQUEST_CLOSE_PREVIEW` when no overlay is open; if WebView2 fails to initialize (e.g., error overlay visible), WPF handles `Escape` directly on the parent window.
