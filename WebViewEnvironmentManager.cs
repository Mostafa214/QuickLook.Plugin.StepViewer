using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Manages CoreWebView2 environment initialization on a persistent user data profile,
    /// multi-architecture WebView2Loader.dll resolution, background legacy profile cleanup,
    /// asset directory resolution, strict CORS/ETag/no-cache headers, and token-isolated HTTP Range file streaming.
    /// </summary>
    public static class WebViewEnvironmentManager
    {
        public const string ViewerOrigin = "https://step-viewer.local";
        public const string StreamOrigin = "https://cad-stream.local";
        public const string PersistentProfileFolderName = "WebView2_Profile_v1";

        public static readonly HashSet<string> AllowedSiblingExtensions =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".sldprt",
                ".sldasm",
                ".mtl",
                ".bin",
                ".png",
                ".jpg",
                ".jpeg",
                ".webp"
            };

        private static readonly object s_envLock = new object();
        private static readonly object s_nativeLoaderLock = new object();
        private static CoreWebView2Environment s_sharedEnvironment;
        private static Task<CoreWebView2Environment> s_initEnvTask;
        private static bool s_nativeLoaderInitialized;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibrary(string lpFileName);

        /// <summary>
        /// Returns the runtime identifier folder name under runtimes/ for the given process architecture.
        /// </summary>
        internal static string GetRuntimeArchIdentifier(Architecture architecture)
        {
            switch (architecture)
            {
                case Architecture.X86:
                    return "win-x86";
                case Architecture.Arm64:
                    return "win-arm64";
                default:
                    return "win-x64";
            }
        }

        /// <summary>
        /// Resolves the architecture-specific native WebView2Loader.dll path under
        /// &lt;pluginBaseDir&gt;\runtimes\win-{x64|x86|arm64}\native\WebView2Loader.dll.
        /// </summary>
        internal static string ResolveNativeWebView2LoaderPath(string pluginBaseDir, Architecture architecture)
        {
            if (string.IsNullOrWhiteSpace(pluginBaseDir))
                return null;

            string rid = GetRuntimeArchIdentifier(architecture);
            return Path.Combine(pluginBaseDir, "runtimes", rid, "native", "WebView2Loader.dll");
        }

        /// <summary>
        /// Pre-loads the matching architecture WebView2Loader.dll from runtimes\win-{arch}\native\
        /// before CoreWebView2Environment.CreateAsync invokes native exports, eliminating any
        /// x64-only root DLL copy.
        /// </summary>
        internal static void EnsureNativeWebView2Loader()
        {
            if (s_nativeLoaderInitialized)
                return;

            lock (s_nativeLoaderLock)
            {
                if (s_nativeLoaderInitialized)
                    return;

                s_nativeLoaderInitialized = true;
                try
                {
                    Architecture arch = RuntimeInformation.ProcessArchitecture;
                    string[] baseDirs =
                    {
                        Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),
                        AppDomain.CurrentDomain.BaseDirectory
                    };

                    foreach (string baseDir in baseDirs)
                    {
                        string loaderPath = ResolveNativeWebView2LoaderPath(baseDir, arch);
                        if (!string.IsNullOrEmpty(loaderPath) && File.Exists(loaderPath))
                        {
                            IntPtr handle = LoadLibrary(loaderPath);
                            if (handle != IntPtr.Zero)
                            {
                                StepViewerControl.Log($"Loaded native WebView2Loader ({GetRuntimeArchIdentifier(arch)}) from: {loaderPath}");
                                return;
                            }

                            int err = Marshal.GetLastWin32Error();
                            StepViewerControl.Log($"LoadLibrary failed for {loaderPath} (Win32 error {err}); falling back to default loader search.");
                        }
                    }
                }
                catch (Exception ex)
                {
                    StepViewerControl.Log($"Native WebView2Loader resolution warning: {ex.Message}");
                }
            }
        }

        /// <summary>
        /// Returns the persistent WebView2 profile path (WebView2_Profile_v1) so localStorage,
        /// ModelCache_v8, and OcctWasmCache persist cleanly across QuickLook restarts.
        /// </summary>
        internal static string GetPersistentProfilePath(string localAppDataRoot = null)
        {
            string root = string.IsNullOrEmpty(localAppDataRoot)
                ? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
                : localAppDataRoot;

            return Path.Combine(root, "pooi.moe", "QuickLook", PersistentProfileFolderName);
        }

        /// <summary>
        /// Returns the shared CoreWebView2Environment singleton, initializing it once on demand.
        /// Safe to pre-warm from Plugin.Init() without blocking the UI thread.
        /// </summary>
        public static async Task<CoreWebView2Environment> GetSharedEnvironmentAsync()
        {
            if (s_sharedEnvironment != null)
                return s_sharedEnvironment;

            Task<CoreWebView2Environment> taskToAwait;
            lock (s_envLock)
            {
                if (s_sharedEnvironment != null)
                    return s_sharedEnvironment;

                if (s_initEnvTask == null)
                {
                    s_initEnvTask = CreateEnvironmentAsync();
                }
                taskToAwait = s_initEnvTask;
            }

            try
            {
                var env = await taskToAwait.ConfigureAwait(false);
                lock (s_envLock)
                {
                    s_sharedEnvironment = env;
                }
                return env;
            }
            catch
            {
                lock (s_envLock)
                {
                    if (ReferenceEquals(s_initEnvTask, taskToAwait))
                    {
                        s_initEnvTask = null;
                    }
                }
                throw;
            }
        }

        /// <summary>
        /// Resets the cached shared environment handle after a fatal browser process exit so
        /// subsequent preview requests can recreate a healthy WebView2 environment.
        /// </summary>
        internal static void ResetSharedEnvironment()
        {
            lock (s_envLock)
            {
                s_sharedEnvironment = null;
                s_initEnvTask = null;
            }
        }

        private static async Task<CoreWebView2Environment> CreateEnvironmentAsync()
        {
            EnsureNativeWebView2Loader();

            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string legacyProfilesDir = Path.Combine(localAppData, "pooi.moe", "QuickLook", "WebView2_Profiles");

                // Offload legacy per-PID profile directory cleanup to a background thread so UI startup never blocks
                _ = Task.Run(() => CleanupOrphanedProfiles(legacyProfilesDir, -1));

                string userDataFolder = GetPersistentProfilePath(localAppData);
                Directory.CreateDirectory(userDataFolder);
                StepViewerControl.Log($"Creating shared persistent WebView2 environment at: {userDataFolder}");
                return await CoreWebView2Environment.CreateAsync(null, userDataFolder).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Persistent environment creation failed: {ex.Message}. Falling back to temp persistent profile...");
                string tempUserDataFolder = Path.Combine(Path.GetTempPath(), "QuickLook_StepViewer_WebView2", PersistentProfileFolderName);
                Directory.CreateDirectory(tempUserDataFolder);
                return await CoreWebView2Environment.CreateAsync(null, tempUserDataFolder).ConfigureAwait(false);
            }
        }

        /// <summary>
        /// Deletes orphaned legacy WebView2 profile folders (pid_*) left behind by terminated
        /// QuickLook processes. Executed asynchronously on a background thread via Task.Run.
        /// </summary>
        internal static void CleanupOrphanedProfiles(string profilesDir, int currentPid)
        {
            try
            {
                if (string.IsNullOrEmpty(profilesDir) || !Directory.Exists(profilesDir))
                    return;

                foreach (var dir in Directory.GetDirectories(profilesDir, "pid_*"))
                {
                    var dirName = Path.GetFileName(dir);
                    if (string.IsNullOrEmpty(dirName) ||
                        !dirName.StartsWith("pid_", StringComparison.OrdinalIgnoreCase) ||
                        !int.TryParse(dirName.Substring(4), out int oldPid) ||
                        (currentPid > 0 && oldPid == currentPid))
                    {
                        continue;
                    }

                    bool isProcessAlive = false;
                    try
                    {
                        using (var proc = Process.GetProcessById(oldPid))
                        {
                            isProcessAlive = !proc.HasExited;
                        }
                    }
                    catch (ArgumentException)
                    {
                        isProcessAlive = false;
                    }
                    catch (InvalidOperationException)
                    {
                        isProcessAlive = false;
                    }

                    if (!isProcessAlive)
                    {
                        try
                        {
                            Directory.Delete(dir, true);
                            StepViewerControl.Log($"Cleaned up legacy profile: {dir}");
                        }
                        catch (Exception deleteEx)
                        {
                            StepViewerControl.Log($"Profile directory delete error ({dir}): {deleteEx.Message}");
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Orphaned profile cleanup scan error: {ex.Message}");
            }
        }

        /// <summary>
        /// Robust discovery of Assets directory across various QuickLook deployment configurations.
        /// </summary>
        public static string LocateAssetsDirectory()
        {
            var candidates = new[]
            {
                Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? string.Empty, "Assets"),
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory ?? string.Empty, "Assets"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"pooi.moe\QuickLook\QuickLook.Plugin\QuickLook.Plugin.StepViewer\Assets"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Packages\21090PaddyXu.QuickLook_egxr34yet59cg\LocalCache\Roaming\pooi.moe\QuickLook\QuickLook.Plugin\QuickLook.Plugin.StepViewer\Assets")
            };

            foreach (var candidate in candidates)
            {
                if (!string.IsNullOrEmpty(candidate) && Directory.Exists(candidate) && File.Exists(Path.Combine(candidate, "viewer.html")))
                {
                    return candidate;
                }
            }

            throw new DirectoryNotFoundException("Could not locate Web CAD Assets directory.");
        }

        /// <summary>
        /// Validates that top-level navigation is strictly confined to the local viewer domain or about:blank.
        /// </summary>
        public static bool IsValidViewerNavigationUrl(string uri)
        {
            if (string.IsNullOrWhiteSpace(uri)) return false;
            string trimmed = uri.Trim();
            if (string.Equals(trimmed, "about:blank", StringComparison.OrdinalIgnoreCase)) return true;
            if (trimmed.StartsWith("https://step-viewer.local/", StringComparison.OrdinalIgnoreCase)) return true;
            if (string.Equals(trimmed, "https://step-viewer.local", StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        /// <summary>
        /// Named static handler for NavigationStarting so ConfigureWebView and UnconfigureWebView
        /// can deterministically subscribe and unsubscribe without memory leaks.
        /// </summary>
        public static void HandleNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e == null) return;
            if (!IsValidViewerNavigationUrl(e.Uri))
            {
                e.Cancel = true;
                StepViewerControl.Log($"[Security] Blocked unauthorized navigation attempt to: {e.Uri}");
            }
        }

        /// <summary>
        /// Named static handler for NewWindowRequested that unconditionally blocks popups.
        /// </summary>
        public static void HandleNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            StepViewerControl.Log($"[Security] Blocked unauthorized popup window request to: {e.Uri}");
        }

        /// <summary>
        /// Named static handler for PermissionRequested that denies browser permission prompts
        /// (camera, microphone, geolocation, clipboard-read, notifications, etc.).
        /// </summary>
        public static void HandlePermissionRequested(object sender, CoreWebView2PermissionRequestedEventArgs e)
        {
            if (e == null) return;
            e.State = CoreWebView2PermissionState.Deny;
            e.Handled = true;
            StepViewerControl.Log($"[Security] Denied WebView2 permission request: {e.PermissionKind} ({e.Uri})");
        }

        /// <summary>
        /// Named static handler for DownloadStarting that cancels unsolicited browser downloads
        /// (all exports must pass through typed C# host IPC dialogs).
        /// </summary>
        public static void HandleDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            if (e == null) return;
            e.Cancel = true;
            e.Handled = true;
            StepViewerControl.Log($"[Security] Cancelled unsolicited WebView2 download: {e.DownloadOperation?.Uri}");
        }

        /// <summary>
        /// Disables unnecessary browser chrome, locks down security boundaries, and registers domain filters.
        /// </summary>
        public static void ConfigureWebView(CoreWebView2 webView)
        {
            if (webView == null) return;
            webView.Settings.IsStatusBarEnabled = false;
            webView.Settings.AreDefaultContextMenusEnabled = false;
            webView.Settings.IsZoomControlEnabled = false;
            webView.Settings.AreDevToolsEnabled = false;

            // Security & UX Hardening (v4.0): Block browser accelerator keys (F5/Ctrl+R/Ctrl+F/Ctrl+P),
            // pinch zoom, swipe navigation, autofill, password autosave, and built-in error pages.
            webView.Settings.AreBrowserAcceleratorKeysEnabled = false;
            webView.Settings.IsPinchZoomEnabled = false;
            webView.Settings.IsSwipeNavigationEnabled = false;
            webView.Settings.IsGeneralAutofillEnabled = false;
            webView.Settings.IsPasswordAutosaveEnabled = false;
            webView.Settings.IsBuiltInErrorPageEnabled = false;

            // Security Hardening (SEC-05): Disable host objects bridge
            webView.Settings.AreHostObjectsAllowed = false;

            // Security Hardening (SEC-05): Restrict navigation strictly to authorized viewer origin
            webView.NavigationStarting += HandleNavigationStarting;

            // Security Hardening (SEC-05): Cancel all popup window, permission, and download requests
            webView.NewWindowRequested += HandleNewWindowRequested;
            webView.PermissionRequested += HandlePermissionRequested;
            webView.DownloadStarting += HandleDownloadStarting;

            webView.AddWebResourceRequestedFilter("https://step-viewer.local/*", CoreWebView2WebResourceContext.All);
            webView.AddWebResourceRequestedFilter("https://cad-stream.local/*", CoreWebView2WebResourceContext.All);
        }

        /// <summary>
        /// Unsubscribes navigation, popup, permission, and download handlers registered by ConfigureWebView.
        /// </summary>
        public static void UnconfigureWebView(CoreWebView2 webView)
        {
            if (webView == null) return;
            webView.NavigationStarting -= HandleNavigationStarting;
            webView.NewWindowRequested -= HandleNewWindowRequested;
            webView.PermissionRequested -= HandlePermissionRequested;
            webView.DownloadStarting -= HandleDownloadStarting;
        }

        /// <summary>
        /// Computes a strong HTTP ETag derived from file modification timestamp and byte length.
        /// </summary>
        public static string ComputeStrongETag(DateTime lastWriteTimeUtc, long length)
        {
            return $"\"{lastWriteTimeUtc.Ticks:x}-{length:x}\"";
        }

        /// <summary>
        /// Builds response headers for static Assets/ resources.
        /// Serves .html, .js, and .css with Cache-Control: no-cache + strong ETag so plugin updates
        /// never serve stale bundles from the persistent profile; keeps immutable caching for .wasm.
        /// </summary>
        public static string BuildStaticAssetHeaders(string contentType)
        {
            return BuildStaticAssetHeaders(contentType, null, null);
        }

        public static string BuildStaticAssetHeaders(string contentType, string fileExtension, string etag = null)
        {
            string ext = (fileExtension ?? string.Empty).ToLowerInvariant();
            string ct = (contentType ?? "application/octet-stream").ToLowerInvariant();

            bool isRevalidatedBundle =
                ext == ".html" || ext == ".js" || ext == ".css" ||
                ct.StartsWith("text/html", StringComparison.Ordinal) ||
                ct.StartsWith("application/javascript", StringComparison.Ordinal) ||
                ct.StartsWith("text/css", StringComparison.Ordinal);

            string cacheControl = isRevalidatedBundle
                ? "no-cache"
                : "public, max-age=31536000, immutable";

            var sb = new StringBuilder();
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: ").Append(ViewerOrigin).Append("\r\n");
            sb.Append("X-Content-Type-Options: nosniff\r\n");
            sb.Append("Cache-Control: ").Append(cacheControl).Append("\r\n");
            if (!string.IsNullOrEmpty(etag))
            {
                sb.Append("ETag: ").Append(etag).Append("\r\n");
            }
            return sb.ToString();
        }

        /// <summary>
        /// Builds response headers for dynamic CAD file streams (never cached, strictly scoped CORS).
        /// </summary>
        public static string BuildDynamicStreamHeaders(
            string contentType = "application/octet-stream",
            long? contentLength = null,
            string contentRange = null)
        {
            var sb = new StringBuilder();
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: ").Append(ViewerOrigin).Append("\r\n");
            sb.Append("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
            sb.Append("Access-Control-Allow-Headers: Content-Type, Range\r\n");
            sb.Append("Accept-Ranges: bytes\r\n");
            sb.Append("X-Content-Type-Options: nosniff\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            if (contentLength.HasValue && contentLength.Value >= 0)
            {
                sb.Append("Content-Length: ").Append(contentLength.Value.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            }
            if (!string.IsNullOrEmpty(contentRange))
            {
                sb.Append("Content-Range: ").Append(contentRange).Append("\r\n");
            }
            return sb.ToString();
        }

        /// <summary>
        /// Builds CORS preflight response headers strictly narrowed to https://step-viewer.local.
        /// </summary>
        public static string BuildCorsPreflightHeaders()
        {
            return $"Access-Control-Allow-Origin: {ViewerOrigin}\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Range\r\nCache-Control: no-store\r\n";
        }

        /// <summary>
        /// Builds plain-text error response headers with strict CORS origin.
        /// </summary>
        public static string BuildErrorHeaders(string extraHeaders = null)
        {
            string baseHeaders = $"Content-Type: text/plain; charset=utf-8\r\nAccess-Control-Allow-Origin: {ViewerOrigin}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\n";
            return string.IsNullOrEmpty(extraHeaders) ? baseHeaders : baseHeaders + extraHeaders;
        }

        /// <summary>
        /// Parses a single HTTP Range header ("bytes=start-end", "bytes=start-", "bytes=-suffix")
        /// against <paramref name="totalLength"/>. Returns false when malformed or unsatisfiable.
        /// </summary>
        internal static bool TryParseByteRange(string rangeHeader, long totalLength, out long start, out long end)
        {
            start = 0;
            end = -1;

            if (string.IsNullOrWhiteSpace(rangeHeader) || totalLength <= 0)
                return false;

            string trimmed = rangeHeader.Trim();
            if (!trimmed.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
                return false;

            string spec = trimmed.Substring("bytes=".Length).Trim();
            // Reject multi-range requests for simplicity and safety
            if (spec.Contains(","))
                return false;

            int dashIdx = spec.IndexOf('-');
            if (dashIdx < 0)
                return false;

            string startStr = spec.Substring(0, dashIdx).Trim();
            string endStr = spec.Substring(dashIdx + 1).Trim();

            if (string.IsNullOrEmpty(startStr))
            {
                // Suffix byte range: bytes=-N
                if (!long.TryParse(endStr, NumberStyles.None, CultureInfo.InvariantCulture, out long suffixLen) || suffixLen <= 0)
                    return false;

                start = Math.Max(0, totalLength - suffixLen);
                end = totalLength - 1;
                return true;
            }

            if (!long.TryParse(startStr, NumberStyles.None, CultureInfo.InvariantCulture, out long parsedStart))
                return false;

            if (parsedStart >= totalLength)
                return false;

            if (string.IsNullOrEmpty(endStr))
            {
                start = parsedStart;
                end = totalLength - 1;
                return true;
            }

            if (!long.TryParse(endStr, NumberStyles.None, CultureInfo.InvariantCulture, out long parsedEnd))
                return false;

            if (parsedEnd < parsedStart)
                return false;

            start = parsedStart;
            end = Math.Min(parsedEnd, totalLength - 1);
            return true;
        }

        /// <summary>
        /// Resolves a static asset request URI strictly inside assetsDir.
        /// Does NOT fall back to Path.GetFileName so broken or traversal paths fail closed with 404.
        /// </summary>
        public static bool TryResolveAssetFilePath(string assetsDir, string requestUri, out string resolvedPath)
        {
            resolvedPath = null;
            if (string.IsNullOrWhiteSpace(assetsDir) || string.IsNullOrWhiteSpace(requestUri))
                return false;

            if (!requestUri.StartsWith("https://step-viewer.local/", StringComparison.OrdinalIgnoreCase))
                return false;

            try
            {
                var uriObj = new Uri(requestUri);
                var rawPath = uriObj.AbsolutePath.TrimStart('/');
                if (string.IsNullOrEmpty(rawPath))
                    rawPath = "viewer.html";

                string decodedPath = Uri.UnescapeDataString(rawPath);
                if (decodedPath.IndexOf('\0') >= 0 || decodedPath.Contains(".."))
                    return false;

                string relPath = decodedPath.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
                if (Path.IsPathRooted(relPath))
                    return false;

                string fullAssetsDir = Path.GetFullPath(assetsDir);
                string baseDirWithSep = fullAssetsDir.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)
                    ? fullAssetsDir
                    : fullAssetsDir + Path.DirectorySeparatorChar;

                string fullLocalPath = Path.GetFullPath(Path.Combine(fullAssetsDir, relPath));
                if (!fullLocalPath.StartsWith(baseDirWithSep, StringComparison.OrdinalIgnoreCase))
                    return false;

                if (!File.Exists(fullLocalPath))
                    return false;

                resolvedPath = fullLocalPath;
                return true;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Asset path resolution rejected ({requestUri}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Resolves a request-token stream URL (https://cad-stream.local/cad-file?id=&lt;guid&gt;)
        /// from an immutable token-to-filepath dictionary so rapid file switches never stream stale files.
        /// </summary>
        public static bool TryResolveStreamTokenPath(
            ConcurrentDictionary<string, string> tokenMap,
            string requestUri,
            out string resolvedPath)
        {
            resolvedPath = null;
            if (tokenMap == null || string.IsNullOrWhiteSpace(requestUri))
                return false;

            string tokenId = ExtractQueryParam(requestUri, "id");
            if (string.IsNullOrWhiteSpace(tokenId))
                return false;

            return tokenMap.TryGetValue(tokenId, out resolvedPath) && !string.IsNullOrWhiteSpace(resolvedPath);
        }

        /// <summary>
        /// Resolves the base CAD file for a /cad-sibling request.
        /// Requires &amp;id=&lt;tokenId&gt;; falls back to activeTokenId ONLY when exactly one token
        /// is active (logging a warning), preventing cross-file leakage during rapid file switches.
        /// </summary>
        internal static bool TryResolveSiblingBaseFilePath(
            ConcurrentDictionary<string, string> streamTokens,
            string requestUri,
            string activeTokenId,
            out string baseFilePath)
        {
            baseFilePath = null;
            if (streamTokens == null || string.IsNullOrWhiteSpace(requestUri))
                return false;

            string tokenId = ExtractQueryParam(requestUri, "id");
            if (!string.IsNullOrWhiteSpace(tokenId))
            {
                return streamTokens.TryGetValue(tokenId, out baseFilePath) && !string.IsNullOrWhiteSpace(baseFilePath);
            }

            // No &id= supplied: only allow fallback when a single active token exists
            if (streamTokens.Count == 1 && !string.IsNullOrEmpty(activeTokenId) &&
                streamTokens.TryGetValue(activeTokenId, out baseFilePath) && !string.IsNullOrWhiteSpace(baseFilePath))
            {
                StepViewerControl.Log($"[Warning] /cad-sibling request missing &id= parameter ({requestUri}); using single-token fallback.");
                return true;
            }

            StepViewerControl.Log($"[Security] Rejected /cad-sibling request without &id= token (active token count: {streamTokens.Count}).");
            return false;
        }

        /// <summary>
        /// Intercepts requests to https://step-viewer.local/ (static assets with ETag/no-cache) and
        /// https://cad-stream.local/cad-file?id=&lt;guid&gt; (token-isolated dynamic CAD streams).
        /// </summary>
        public static void HandleWebResourceRequested(
            CoreWebView2 webView,
            CoreWebView2WebResourceRequestedEventArgs e,
            string assetsDir,
            ConcurrentDictionary<string, string> streamTokens,
            string activeTokenId)
        {
            var uri = e.Request.Uri;
            if (string.IsNullOrEmpty(uri) || webView?.Environment == null) return;

            // 1. Intercept Static Web Assets (HTML, JS, WASM, CSS, Images)
            if (uri.StartsWith("https://step-viewer.local/", StringComparison.OrdinalIgnoreCase))
            {
                FileStream fs = null;
                try
                {
                    if (TryResolveAssetFilePath(assetsDir, uri, out string resolvedPath))
                    {
                        string ext = Path.GetExtension(resolvedPath);
                        string contentType = GetContentTypeForExtension(ext);
                        var fi = new FileInfo(resolvedPath);
                        string etag = ComputeStrongETag(fi.LastWriteTimeUtc, fi.Length);
                        string headers = BuildStaticAssetHeaders(contentType, ext, etag);

                        if (TryGetRequestHeader(e.Request, "If-None-Match", out string ifNoneMatch) &&
                            string.Equals(ifNoneMatch.Trim(), etag, StringComparison.Ordinal))
                        {
                            var emptyMs = new MemoryStream(Array.Empty<byte>());
                            e.Response = webView.Environment.CreateWebResourceResponse(emptyMs, 304, "Not Modified", headers);
                            return;
                        }

                        fs = new FileStream(resolvedPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                        e.Response = webView.Environment.CreateWebResourceResponse(fs, 200, "OK", headers);
                        fs = null; // Ownership transferred to WebView2 response
                        return;
                    }
                }
                catch (Exception ex)
                {
                    fs?.Dispose();
                    StepViewerControl.Log($"Asset streaming error: {ex.Message}");
                }

                var nfBytes = Encoding.UTF8.GetBytes("Asset Not Found");
                var nfMs = new MemoryStream(nfBytes);
                e.Response = webView.Environment.CreateWebResourceResponse(nfMs, 404, "Not Found", BuildErrorHeaders());
                return;
            }

            // 2. Intercept CAD file binary streaming (strictly resolved via request token ID)
            if (uri.StartsWith("https://cad-stream.local/cad-file", StringComparison.OrdinalIgnoreCase))
            {
                if (HandleCorsPreflight(webView, e)) return;

                TryResolveStreamTokenPath(streamTokens, uri, out string tokenFilePath);
                StreamCadFileResponse(webView, e, tokenFilePath, "CAD File Not Found");
                return;
            }

            // 3. Intercept sibling CAD/mesh resource streaming (.sldprt, .sldasm, .mtl, .bin, textures)
            if (uri.StartsWith("https://cad-stream.local/cad-sibling", StringComparison.OrdinalIgnoreCase))
            {
                if (HandleCorsPreflight(webView, e)) return;

                if (!TryResolveSiblingBaseFilePath(streamTokens, uri, activeTokenId, out string baseFilePath))
                {
                    var forbiddenBytes = Encoding.UTF8.GetBytes("Forbidden Sibling CAD Token");
                    var forbiddenStream = new MemoryStream(forbiddenBytes);
                    e.Response = webView.Environment.CreateWebResourceResponse(
                        forbiddenStream,
                        403,
                        "Forbidden",
                        BuildErrorHeaders()
                    );
                    return;
                }

                string requestedName = ExtractQueryParam(uri, "name");
                if (!TryResolveSiblingCadPath(baseFilePath, requestedName, out string targetPath))
                {
                    var forbiddenBytes = Encoding.UTF8.GetBytes("Forbidden Sibling CAD Path");
                    var forbiddenStream = new MemoryStream(forbiddenBytes);
                    e.Response = webView.Environment.CreateWebResourceResponse(
                        forbiddenStream,
                        403,
                        "Forbidden",
                        BuildErrorHeaders()
                    );
                    return;
                }

                StreamCadFileResponse(webView, e, targetPath, "Sibling CAD File Not Found");
            }
        }

        internal static string GetContentTypeForExtension(string ext)
        {
            switch ((ext ?? string.Empty).ToLowerInvariant())
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".wasm": return "application/wasm";
                case ".css": return "text/css; charset=utf-8";
                case ".png": return "image/png";
                case ".webp": return "image/webp";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".svg": return "image/svg+xml";
                case ".json": return "application/json; charset=utf-8";
                case ".woff2": return "font/woff2";
                case ".mtl": return "text/plain; charset=utf-8";
                default: return "application/octet-stream";
            }
        }

        /// <summary>
        /// Resolves a requested sibling CAD/mesh resource path strictly within the parent directory
        /// of <paramref name="baseFilePath"/> (or a safe relative subdirectory) for whitelisted extensions.
        /// </summary>
        public static bool TryResolveSiblingCadPath(string baseFilePath, string requestedName, out string resolvedPath)
        {
            resolvedPath = null;
            if (string.IsNullOrWhiteSpace(baseFilePath) || string.IsNullOrWhiteSpace(requestedName))
                return false;

            string trimmed = requestedName.Trim();
            if (trimmed.IndexOf('\0') >= 0 ||
                trimmed.Contains("..") ||
                trimmed.Contains(":") ||
                trimmed.Contains("\\\\") ||
                trimmed.StartsWith("/", StringComparison.Ordinal) ||
                trimmed.StartsWith("\\", StringComparison.Ordinal))
            {
                return false;
            }

            string normalized = trimmed.Replace('/', Path.DirectorySeparatorChar);
            if (normalized.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || Path.IsPathRooted(normalized))
                return false;

            string ext = Path.GetExtension(normalized);
            if (string.IsNullOrEmpty(ext) || !AllowedSiblingExtensions.Contains(ext))
            {
                return false;
            }

            try
            {
                string baseDir = Path.GetDirectoryName(Path.GetFullPath(baseFilePath));
                if (string.IsNullOrEmpty(baseDir))
                    return false;

                string fullBaseDir = Path.GetFullPath(baseDir);
                string baseDirWithSep = fullBaseDir.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)
                    ? fullBaseDir
                    : fullBaseDir + Path.DirectorySeparatorChar;

                string candidate = Path.GetFullPath(Path.Combine(fullBaseDir, normalized));
                if (!candidate.StartsWith(baseDirWithSep, StringComparison.OrdinalIgnoreCase))
                    return false;

                resolvedPath = candidate;
                return true;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Sibling CAD path resolution failed: {ex.Message}");
                return false;
            }
        }

        private static bool HandleCorsPreflight(CoreWebView2 webView, CoreWebView2WebResourceRequestedEventArgs e)
        {
            if (!string.Equals(e.Request.Method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
                return false;

            var emptyMs = new MemoryStream(Array.Empty<byte>());
            e.Response = webView.Environment.CreateWebResourceResponse(
                emptyMs,
                200,
                "OK",
                BuildCorsPreflightHeaders()
            );
            return true;
        }

        private static bool TryGetRequestHeader(CoreWebView2WebResourceRequest request, string headerName, out string value)
        {
            value = null;
            if (request?.Headers == null || string.IsNullOrEmpty(headerName))
                return false;

            try
            {
                if (request.Headers.Contains(headerName))
                {
                    value = request.Headers.GetHeader(headerName);
                    return !string.IsNullOrEmpty(value);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Request header lookup warning ({headerName}): {ex.Message}");
            }
            return false;
        }

        public static string ExtractQueryParam(string uri, string paramName)
        {
            if (string.IsNullOrWhiteSpace(uri) || string.IsNullOrWhiteSpace(paramName))
                return null;

            try
            {
                var uriObj = new Uri(uri);
                string query = uriObj.Query.TrimStart('?');
                if (string.IsNullOrEmpty(query))
                    return null;

                foreach (string part in query.Split('&'))
                {
                    int eqIdx = part.IndexOf('=');
                    if (eqIdx > 0)
                    {
                        string key = Uri.UnescapeDataString(part.Substring(0, eqIdx));
                        if (string.Equals(key, paramName, StringComparison.OrdinalIgnoreCase))
                        {
                            return Uri.UnescapeDataString(part.Substring(eqIdx + 1));
                        }
                    }
                }
            }
            catch (UriFormatException ex)
            {
                StepViewerControl.Log($"Malformed URI query parse ({uri}): {ex.Message}");
            }
            return null;
        }

        private static void StreamCadFileResponse(
            CoreWebView2 webView,
            CoreWebView2WebResourceRequestedEventArgs e,
            string targetPath,
            string notFoundMessage)
        {
            if (!string.IsNullOrEmpty(targetPath) && File.Exists(targetPath))
            {
                FileStream fs = null;
                Stream responseStream = null;
                try
                {
                    fs = new FileStream(targetPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    long totalLength = fs.Length;
                    string contentType = GetContentTypeForExtension(Path.GetExtension(targetPath));

                    if (TryGetRequestHeader(e.Request, "Range", out string rangeHeader))
                    {
                        if (!TryParseByteRange(rangeHeader, totalLength, out long start, out long end))
                        {
                            fs.Dispose();
                            fs = null;
                            var emptyMs = new MemoryStream(Array.Empty<byte>());
                            e.Response = webView.Environment.CreateWebResourceResponse(
                                emptyMs,
                                416,
                                "Range Not Satisfiable",
                                BuildErrorHeaders($"Content-Range: bytes */{totalLength}\r\n")
                            );
                            return;
                        }

                        long rangeLength = (end - start) + 1;
                        fs.Seek(start, SeekOrigin.Begin);
                        responseStream = new BoundedSubStream(fs, rangeLength);
                        fs = null; // BoundedSubStream now owns fs

                        string contentRange = $"bytes {start}-{end}/{totalLength}";
                        e.Response = webView.Environment.CreateWebResourceResponse(
                            responseStream,
                            206,
                            "Partial Content",
                            BuildDynamicStreamHeaders(contentType, rangeLength, contentRange)
                        );
                        responseStream = null; // Ownership transferred to WebView2
                        return;
                    }

                    e.Response = webView.Environment.CreateWebResourceResponse(
                        fs,
                        200,
                        "OK",
                        BuildDynamicStreamHeaders(contentType, totalLength)
                    );
                    fs = null; // Ownership transferred to WebView2
                    return;
                }
                catch (Exception ex)
                {
                    responseStream?.Dispose();
                    fs?.Dispose();
                    var errBytes = Encoding.UTF8.GetBytes($"File stream error: {ex.Message}");
                    var ms = new MemoryStream(errBytes);
                    e.Response = webView.Environment.CreateWebResourceResponse(
                        ms,
                        500,
                        "Internal Error",
                        BuildErrorHeaders()
                    );
                    return;
                }
            }

            var notFoundBytes = Encoding.UTF8.GetBytes(notFoundMessage);
            var notFoundStream = new MemoryStream(notFoundBytes);
            e.Response = webView.Environment.CreateWebResourceResponse(
                notFoundStream,
                404,
                "Not Found",
                BuildErrorHeaders()
            );
        }

        /// <summary>
        /// Bounded read-only stream wrapper for HTTP 206 Partial Content responses that cleanly
        /// disposes its underlying FileStream when WebView2 finishes reading.
        /// </summary>
        internal sealed class BoundedSubStream : Stream
        {
            private readonly Stream _inner;
            private readonly long _length;
            private long _position;

            public BoundedSubStream(Stream inner, long length)
            {
                _inner = inner ?? throw new ArgumentNullException(nameof(inner));
                _length = Math.Max(0, length);
            }

            public override bool CanRead => true;
            public override bool CanSeek => false;
            public override bool CanWrite => false;
            public override long Length => _length;

            public override long Position
            {
                get => _position;
                set => throw new NotSupportedException();
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                long remaining = _length - _position;
                if (remaining <= 0)
                    return 0;

                int toRead = (int)Math.Min(count, remaining);
                int read = _inner.Read(buffer, offset, toRead);
                _position += read;
                return read;
            }

            public override void Flush() => _inner.Flush();
            public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
            public override void SetLength(long value) => throw new NotSupportedException();
            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    _inner.Dispose();
                }
                base.Dispose(disposing);
            }
        }
    }
}
