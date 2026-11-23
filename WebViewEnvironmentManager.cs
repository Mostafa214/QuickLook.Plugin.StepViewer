using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Manages CoreWebView2 environment initialization, background profile cleanup,
    /// asset directory resolution, strict CORS/caching headers, and token-isolated file streaming.
    /// </summary>
    public static class WebViewEnvironmentManager
    {
        public const string ViewerOrigin = "https://step-viewer.local";
        public const string StreamOrigin = "https://cad-stream.local";

        private static readonly object s_envLock = new object();
        private static CoreWebView2Environment s_sharedEnvironment;
        private static Task<CoreWebView2Environment> s_initEnvTask;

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

        private static async Task<CoreWebView2Environment> CreateEnvironmentAsync()
        {
            int pid = Process.GetCurrentProcess().Id;
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string profilesDir = Path.Combine(localAppData, "pooi.moe", "QuickLook", "WebView2_Profiles");

                // Offload orphaned profile directory cleanup to a background thread so UI startup never blocks
                _ = Task.Run(() => CleanupOrphanedProfiles(profilesDir, pid));

                string userDataFolder = Path.Combine(profilesDir, $"pid_{pid}");
                Directory.CreateDirectory(userDataFolder);
                StepViewerControl.Log($"Creating shared environment at: {userDataFolder}");
                return await CoreWebView2Environment.CreateAsync(null, userDataFolder).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Custom environment creation failed: {ex.Message}. Falling back to temp folder...");
                string tempUserDataFolder = Path.Combine(Path.GetTempPath(), "QuickLook_StepViewer_WebView2", $"pid_{pid}");
                Directory.CreateDirectory(tempUserDataFolder);
                return await CoreWebView2Environment.CreateAsync(null, tempUserDataFolder).ConfigureAwait(false);
            }
        }

        /// <summary>
        /// Deletes orphaned WebView2 profile folders left behind by terminated QuickLook processes.
        /// Executed asynchronously on a background thread via Task.Run.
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
                        oldPid == currentPid)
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
                            StepViewerControl.Log($"Cleaned up old profile: {dir}");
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
        /// Disables unnecessary browser chrome, locks down security boundaries, and registers domain filters.
        /// </summary>
        public static void ConfigureWebView(CoreWebView2 webView)
        {
            if (webView == null) return;
            webView.Settings.IsStatusBarEnabled = false;
            webView.Settings.AreDefaultContextMenusEnabled = false;
            webView.Settings.IsZoomControlEnabled = false;
            webView.Settings.AreDevToolsEnabled = false;

            // Security Hardening (SEC-05): Disable host objects bridge
            webView.Settings.AreHostObjectsAllowed = false;

            // Security Hardening (SEC-05): Restrict navigation strictly to authorized viewer origin
            webView.NavigationStarting += HandleNavigationStarting;

            // Security Hardening (SEC-05): Cancel all popup window and new window requests
            webView.NewWindowRequested += HandleNewWindowRequested;

            webView.AddWebResourceRequestedFilter("https://step-viewer.local/*", CoreWebView2WebResourceContext.All);
            webView.AddWebResourceRequestedFilter("https://cad-stream.local/*", CoreWebView2WebResourceContext.All);
        }

        /// <summary>
        /// Unsubscribes navigation and popup handlers registered by ConfigureWebView.
        /// </summary>
        public static void UnconfigureWebView(CoreWebView2 webView)
        {
            if (webView == null) return;
            webView.NavigationStarting -= HandleNavigationStarting;
            webView.NewWindowRequested -= HandleNewWindowRequested;
        }

        /// <summary>
        /// Builds response headers for immutable static Assets/ resources (JS, WASM, CSS, HTML, fonts).
        /// Enables aggressive WebView2 HTTP caching and narrows CORS strictly to https://step-viewer.local.
        /// </summary>
        public static string BuildStaticAssetHeaders(string contentType)
        {
            return $"Content-Type: {contentType}\r\nAccess-Control-Allow-Origin: {ViewerOrigin}\r\nCache-Control: public, max-age=31536000, immutable\r\n";
        }

        /// <summary>
        /// Builds response headers for dynamic CAD file streams (never cached, strictly scoped CORS).
        /// </summary>
        public static string BuildDynamicStreamHeaders(string contentType = "application/octet-stream")
        {
            return $"Content-Type: {contentType}\r\nAccess-Control-Allow-Origin: {ViewerOrigin}\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\n";
        }

        /// <summary>
        /// Builds CORS preflight response headers strictly narrowed to https://step-viewer.local.
        /// </summary>
        public static string BuildCorsPreflightHeaders()
        {
            return $"Access-Control-Allow-Origin: {ViewerOrigin}\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\n";
        }

        /// <summary>
        /// Builds plain-text error response headers with strict CORS origin.
        /// </summary>
        public static string BuildErrorHeaders()
        {
            return $"Content-Type: text/plain; charset=utf-8\r\nAccess-Control-Allow-Origin: {ViewerOrigin}\r\nCache-Control: no-store\r\n";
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
        /// Intercepts requests to https://step-viewer.local/ (static cached assets) and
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

            // 1. Intercept Static Web Assets (HTML, JS, WASM, CSS, Images) with immutable caching
            if (uri.StartsWith("https://step-viewer.local/", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    if (TryResolveAssetFilePath(assetsDir, uri, out string resolvedPath))
                    {
                        string contentType = GetContentTypeForExtension(Path.GetExtension(resolvedPath));
                        var fs = new FileStream(resolvedPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                        string headers = BuildStaticAssetHeaders(contentType);
                        e.Response = webView.Environment.CreateWebResourceResponse(fs, 200, "OK", headers);
                        return;
                    }
                }
                catch (Exception ex)
                {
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

            // 3. Intercept SolidWorks sibling assembly component streaming
            if (uri.StartsWith("https://cad-stream.local/cad-sibling", StringComparison.OrdinalIgnoreCase))
            {
                if (HandleCorsPreflight(webView, e)) return;

                string baseFilePath = null;
                if (!TryResolveStreamTokenPath(streamTokens, uri, out baseFilePath) &&
                    !string.IsNullOrEmpty(activeTokenId) &&
                    streamTokens != null)
                {
                    streamTokens.TryGetValue(activeTokenId, out baseFilePath);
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
                default: return "application/octet-stream";
            }
        }

        /// <summary>
        /// Resolves a requested sibling CAD component path strictly within the parent directory
        /// of <paramref name="baseFilePath"/> (or a safe relative subdirectory) for .sldprt/.sldasm files.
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
            if (!string.Equals(ext, ".sldprt", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(ext, ".sldasm", StringComparison.OrdinalIgnoreCase))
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
                try
                {
                    var fs = new FileStream(targetPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    e.Response = webView.Environment.CreateWebResourceResponse(
                        fs,
                        200,
                        "OK",
                        BuildDynamicStreamHeaders()
                    );
                    return;
                }
                catch (Exception ex)
                {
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
    }
}
