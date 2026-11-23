using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// App-scoped singleton coordinating autonomous plugin auto-update downloads via hardened HttpClient,
    /// cryptographic SHA-256 verification, Zip Slip defense, and detached hardened PowerShell deployment.
    /// </summary>
    public sealed class PluginUpdateService
    {
        private static readonly Lazy<PluginUpdateService> s_instance =
            new Lazy<PluginUpdateService>(() => new PluginUpdateService());

        private static readonly HttpClient s_httpClient = CreateHardenedHttpClient();

        private readonly object _stateLock = new object();
        private string _preparedUpdatePackagePath;
        private string _preparedUpdaterScriptPath;
        private string _currentPluginDir;
        private string _capturedQuickLookExePath;

        public static PluginUpdateService Instance => s_instance.Value;

        internal PluginUpdateService()
        {
        }

        public bool HasPreparedUpdate
        {
            get
            {
                lock (_stateLock)
                {
                    return !string.IsNullOrEmpty(_preparedUpdatePackagePath) && File.Exists(_preparedUpdatePackagePath) &&
                           !string.IsNullOrEmpty(_preparedUpdaterScriptPath) && File.Exists(_preparedUpdaterScriptPath);
                }
            }
        }

        /// <summary>
        /// Creates a per-handler TLS 1.2 + TLS 1.3 HttpClientHandler without mutating process-wide ServicePointManager.
        /// </summary>
        internal static HttpClientHandler CreateHardenedHttpHandler()
        {
            return new HttpClientHandler
            {
                SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                AllowAutoRedirect = true
            };
        }

        /// <summary>
        /// Returns the SslProtocols configured on a freshly created hardened HttpClientHandler.
        /// </summary>
        public static SslProtocols GetConfiguredSslProtocols()
        {
            using (var handler = CreateHardenedHttpHandler())
            {
                return handler.SslProtocols;
            }
        }

        private static HttpClient CreateHardenedHttpClient()
        {
            var handler = CreateHardenedHttpHandler();
            var client = new HttpClient(handler, disposeHandler: true)
            {
                Timeout = TimeSpan.FromMinutes(5)
            };
            client.DefaultRequestHeaders.UserAgent.Clear();
            client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("QuickLook-StepViewer-AutoUpdater", "3.0"));
            return client;
        }

        public async Task ExecuteAutoUpdateDownloadAsync(
            string downloadUrl,
            string version,
            Func<CoreWebView2> getWebView,
            Func<bool> isDisposed,
            Action<Action> dispatchAction,
            string requestId = null,
            CancellationToken cancellationToken = default)
        {
            if (string.IsNullOrEmpty(downloadUrl))
            {
                NotifyUpdateError(getWebView, isDisposed, dispatchAction, "No download URL provided for update.", requestId);
                return;
            }

            if (!IsTrustedGitHubUpdateUrl(downloadUrl, out Uri validatedUri))
            {
                NotifyUpdateError(getWebView, isDisposed, dispatchAction, "Untrusted or invalid update URL specified. Update packages must originate from official GitHub repository releases.", requestId);
                return;
            }

            string downloadPath = null;
            string scriptPath = null;

            try
            {
                string tempDir = Path.GetTempPath();
                string safeVersion = Regex.Replace(version ?? "latest", @"[^\w\.\-]", "_");
                downloadPath = Path.Combine(tempDir, $"QuickLook_StepViewer_Update_{safeVersion}_{Guid.NewGuid():N}.qlplugin");
                string pluginDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                string hostExePath = CaptureCurrentHostExecutablePath();

                StepViewerControl.Log($"AutoUpdate: Starting download from {validatedUri} to {downloadPath}");

                await DownloadFileWithProgressAsync(
                    validatedUri,
                    downloadPath,
                    (percent, received, total) =>
                    {
                        PostUpdateMessageGuarded(
                            getWebView,
                            isDisposed,
                            dispatchAction,
                            UpdateProgressMessage.Create(percent, received, total, requestId));
                    },
                    cancellationToken).ConfigureAwait(false);

                cancellationToken.ThrowIfCancellationRequested();

                if (!File.Exists(downloadPath) || new FileInfo(downloadPath).Length < 1000)
                {
                    throw new IOException("Downloaded update package is invalid or empty.");
                }

                // 1. Resolve expected SHA-256 out-of-band from official repository release
                string expectedSha256 = await ResolveExpectedSha256Async(validatedUri, version, cancellationToken).ConfigureAwait(false);
                if (string.IsNullOrEmpty(expectedSha256))
                {
                    throw new SecurityException("Update verification aborted: Could not obtain trusted out-of-band SHA-256 checksum from official repository.");
                }

                // 2. Compute actual SHA-256
                string actualSha256 = ComputeFileSha256(downloadPath);
                if (!FixedTimeEquals(actualSha256, expectedSha256))
                {
                    throw new SecurityException($"SHA-256 integrity verification failed! Expected {expectedSha256}, actual {actualSha256}.");
                }
                StepViewerControl.Log($"AutoUpdate: Cryptographic SHA-256 hash verified successfully ({actualSha256}).");

                // 3. Validate zip contents against Zip Slip
                ValidateZipArchiveEntries(downloadPath);

                // 4. Stage updater script only AFTER complete verification
                scriptPath = Path.Combine(tempDir, $"apply_ql_update_{Guid.NewGuid():N}.ps1");
                string scriptContent = GenerateUpdaterScript();
                File.WriteAllText(scriptPath, scriptContent, Encoding.UTF8);

                lock (_stateLock)
                {
                    _currentPluginDir = pluginDir;
                    _capturedQuickLookExePath = hostExePath;
                    _preparedUpdatePackagePath = downloadPath;
                    _preparedUpdaterScriptPath = scriptPath;
                }

                StepViewerControl.Log($"AutoUpdate: Package downloaded, verified, and staged at {downloadPath}");

                PostUpdateMessageGuarded(
                    getWebView,
                    isDisposed,
                    dispatchAction,
                    UpdateReadyMessage.Create(version, requestId));
            }
            catch (OperationCanceledException)
            {
                CleanupTempFiles(downloadPath, scriptPath);
                StepViewerControl.Log("AutoUpdate: Download cancelled.");
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"AutoUpdate Download Error: {ex}");
                CleanupTempFiles(downloadPath, scriptPath);

                lock (_stateLock)
                {
                    _preparedUpdatePackagePath = null;
                    _preparedUpdaterScriptPath = null;
                }

                NotifyUpdateError(getWebView, isDisposed, dispatchAction, ex.Message, requestId);
            }
        }

        private static async Task DownloadFileWithProgressAsync(
            Uri requestUri,
            string destinationPath,
            Action<int, long, long> onProgress,
            CancellationToken cancellationToken)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Get, requestUri))
            using (var response = await s_httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                long totalBytes = response.Content.Headers.ContentLength ?? -1L;

                using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var output = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
                {
                    byte[] buffer = new byte[81920];
                    long totalRead = 0;
                    int lastReportedPercent = -1;

                    int bytesRead;
                    while ((bytesRead = await input.ReadAsync(buffer, 0, buffer.Length, cancellationToken).ConfigureAwait(false)) > 0)
                    {
                        await output.WriteAsync(buffer, 0, bytesRead, cancellationToken).ConfigureAwait(false);
                        totalRead += bytesRead;

                        int percent = totalBytes > 0
                            ? (int)Math.Min(100L, (totalRead * 100L) / totalBytes)
                            : 0;

                        if (percent != lastReportedPercent)
                        {
                            lastReportedPercent = percent;
                            onProgress?.Invoke(percent, totalRead, totalBytes);
                        }
                    }

                    await output.FlushAsync(cancellationToken).ConfigureAwait(false);
                    if (lastReportedPercent < 100)
                    {
                        onProgress?.Invoke(100, totalRead, totalBytes > 0 ? totalBytes : totalRead);
                    }
                }
            }
        }

        public void ApplyUpdateAndRestart(
            Func<CoreWebView2> getWebView,
            Func<bool> isDisposed,
            Action<Action> dispatchAction,
            string requestId = null)
        {
            try
            {
                string scriptPath;
                string packagePath;
                string pluginDir;
                string hostExePath;

                lock (_stateLock)
                {
                    scriptPath = _preparedUpdaterScriptPath;
                    packagePath = _preparedUpdatePackagePath;
                    pluginDir = _currentPluginDir;
                    hostExePath = !string.IsNullOrEmpty(_capturedQuickLookExePath)
                        ? _capturedQuickLookExePath
                        : CaptureCurrentHostExecutablePath();
                }

                if (string.IsNullOrEmpty(packagePath) || !File.Exists(packagePath) ||
                    string.IsNullOrEmpty(scriptPath) || !File.Exists(scriptPath))
                {
                    NotifyUpdateError(getWebView, isDisposed, dispatchAction, "Prepared update package was not found. Please try downloading again.", requestId);
                    return;
                }

                StepViewerControl.Log($"AutoUpdate: Launching detached updater script {scriptPath}");

                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = BuildUpdaterProcessArguments(scriptPath, packagePath, pluginDir, hostExePath),
                    UseShellExecute = true,
                    CreateNoWindow = true
                };

                Process.Start(psi);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"AutoUpdate Restart Error: {ex}");
                NotifyUpdateError(getWebView, isDisposed, dispatchAction, ex.Message, requestId);
            }
        }

        public void NotifyUpdateError(
            Func<CoreWebView2> getWebView,
            Func<bool> isDisposed,
            Action<Action> dispatchAction,
            string errorMsg,
            string requestId = null)
        {
            PostUpdateMessageGuarded(
                getWebView,
                isDisposed,
                dispatchAction,
                UpdateErrorMessage.Create(errorMsg, requestId));
        }

        internal static void PostUpdateMessageGuarded<T>(
            Func<CoreWebView2> getWebView,
            Func<bool> isDisposed,
            Action<Action> dispatchAction,
            T message) where T : OutboundMessageBase
        {
            if (message == null || (isDisposed != null && isDisposed()))
                return;

            Action postAction = () =>
            {
                if (isDisposed != null && isDisposed())
                    return;

                var webView = getWebView?.Invoke();
                if (webView == null)
                    return;

                IpcMessenger.TryPost(webView, message);
            };

            if (dispatchAction != null)
            {
                try
                {
                    dispatchAction(postAction);
                }
                catch (Exception ex)
                {
                    StepViewerControl.Log($"Guarded update IPC dispatch skipped: {ex.Message}");
                }
            }
            else
            {
                postAction();
            }
        }

        /// <summary>
        /// Captures the full executable path of the running host process (e.g. portable QuickLook.exe)
        /// prior to process shutdown so the updater can relaunch portable installations reliably.
        /// </summary>
        public static string CaptureCurrentHostExecutablePath()
        {
            try
            {
                using (var proc = Process.GetCurrentProcess())
                {
                    return proc.MainModule?.FileName ?? string.Empty;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"CaptureCurrentHostExecutablePath warning: {ex.Message}");
                return string.Empty;
            }
        }

        /// <summary>
        /// Escapes PowerShell special characters (` , $ , ") inside double-quoted argument values
        /// to prevent command injection or variable expansion from user profile/portable directory paths.
        /// </summary>
        public static string EscapePowerShellArgument(string value)
        {
            if (string.IsNullOrEmpty(value))
                return string.Empty;

            return value
                .Replace("`", "``")
                .Replace("$", "`$")
                .Replace("\"", "`\"");
        }

        /// <summary>
        /// Builds the hardened powershell.exe command-line argument string with properly escaped paths.
        /// </summary>
        public static string BuildUpdaterProcessArguments(
            string scriptPath,
            string qlPluginPath,
            string currentPluginDir,
            string quickLookExePath)
        {
            string safeScript = EscapePowerShellArgument(scriptPath);
            string safePackage = EscapePowerShellArgument(qlPluginPath);
            string safePluginDir = EscapePowerShellArgument(currentPluginDir);
            string safeExePath = EscapePowerShellArgument(quickLookExePath);

            return $"-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"{safeScript}\" -qlPluginPath \"{safePackage}\" -currentPluginDir \"{safePluginDir}\" -quickLookExePath \"{safeExePath}\"";
        }

        public static string GenerateUpdaterScript()
        {
            return @"
param(
    [string]$qlPluginPath,
    [string]$currentPluginDir,
    [string]$quickLookExePath
)

$ErrorActionPreference = 'Stop'

# 1. Capture running QuickLook executable path (for portable installs) before stopping
$qlProcs = @(Get-Process -Name 'QuickLook' -ErrorAction SilentlyContinue)
if ([string]::IsNullOrWhiteSpace($quickLookExePath) -and $qlProcs.Count -gt 0) {
    try {
        $quickLookExePath = $qlProcs[0].MainModule.FileName
    } catch {
        $quickLookExePath = ''
    }
}

# 2. Stop QuickLook and wait deterministically for full process exit (no fixed sleep race)
if ($qlProcs.Count -gt 0) {
    Stop-Process -Name 'QuickLook' -Force -ErrorAction SilentlyContinue
    $qlProcs | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
}

# 3. Locate QuickLook.Plugin target directories (Store, Roaming, and active portable/custom dir)
$storePluginBase = Join-Path $env:LOCALAPPDATA 'Packages\21090PaddyXu.QuickLook_egxr34yet59cg\LocalCache\Roaming\pooi.moe\QuickLook\QuickLook.Plugin'
$roamingPluginBase = Join-Path $env:APPDATA 'pooi.moe\QuickLook\QuickLook.Plugin'

$targets = @()
if (Test-Path -LiteralPath (Split-Path -Parent $storePluginBase)) {
    if (-not (Test-Path -LiteralPath $storePluginBase)) {
        New-Item -ItemType Directory -Path $storePluginBase -Force | Out-Null
    }
    $targets += (Join-Path $storePluginBase 'QuickLook.Plugin.StepViewer')
}
if (Test-Path -LiteralPath (Split-Path -Parent $roamingPluginBase)) {
    if (-not (Test-Path -LiteralPath $roamingPluginBase)) {
        New-Item -ItemType Directory -Path $roamingPluginBase -Force | Out-Null
    }
    $targets += (Join-Path $roamingPluginBase 'QuickLook.Plugin.StepViewer')
}

# Include currently executing plugin directory if not already covered
if (-not [string]::IsNullOrWhiteSpace($currentPluginDir) -and (Test-Path -LiteralPath $currentPluginDir)) {
    $normalizedCurrent = (Resolve-Path -LiteralPath $currentPluginDir).Path
    $exists = $false
    foreach ($t in $targets) {
        if ((Test-Path -LiteralPath $t) -and ((Resolve-Path -LiteralPath $t).Path -eq $normalizedCurrent)) {
            $exists = $true
            break
        }
    }
    if (-not $exists) {
        $targets += $currentPluginDir
    }
}

# 4. Extract to clean staging folder and deploy with file-lock retry loop
$stage = Join-Path $env:TEMP ('ql_stage_' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage -Force | Out-Null

try {
    Add-Type -AssemblyName 'System.IO.Compression.FileSystem'
    [System.IO.Compression.ZipFile]::ExtractToDirectory($qlPluginPath, $stage)

    foreach ($tgt in $targets) {
        if (-not (Test-Path -LiteralPath $tgt)) {
            New-Item -ItemType Directory -Path $tgt -Force | Out-Null
        }

        $maxRetries = 12
        for ($attempt = 1; $attempt -le $maxRetries; $attempt++) {
            try {
                Get-ChildItem -LiteralPath $stage -Force | ForEach-Object {
                    Copy-Item -LiteralPath $_.FullName -Destination $tgt -Recurse -Force -ErrorAction Stop
                }
                break
            } catch {
                if ($attempt -eq $maxRetries) {
                    throw
                }
                Start-Sleep -Milliseconds 350
            }
        }
    }
} finally {
    if (Test-Path -LiteralPath $stage) {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not [string]::IsNullOrWhiteSpace($qlPluginPath) -and (Test-Path -LiteralPath $qlPluginPath)) {
        Remove-Item -LiteralPath $qlPluginPath -Force -ErrorAction SilentlyContinue
    }
}

# 5. Restart QuickLook cleanly (portable executable first, then Windows Store App, then PATH fallback)
$isStoreExe = (-not [string]::IsNullOrWhiteSpace($quickLookExePath)) -and ($quickLookExePath -like '*\WindowsApps\*')
if (-not [string]::IsNullOrWhiteSpace($quickLookExePath) -and (-not $isStoreExe) -and (Test-Path -LiteralPath $quickLookExePath)) {
    Start-Process -FilePath $quickLookExePath
} elseif (Test-Path -LiteralPath (Split-Path -Parent $storePluginBase)) {
    Start-Process -FilePath 'explorer.exe' -ArgumentList 'shell:AppsFolder\21090PaddyXu.QuickLook_egxr34yet59cg!Main'
} else {
    Start-Process -FilePath 'QuickLook.exe' -ErrorAction SilentlyContinue
}

# 6. Self-delete updater script
if ($MyInvocation.MyCommand.Path -and (Test-Path -LiteralPath $MyInvocation.MyCommand.Path)) {
    Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
";
        }

        private static void CleanupTempFiles(string downloadPath, string scriptPath)
        {
            try
            {
                if (!string.IsNullOrEmpty(downloadPath) && File.Exists(downloadPath))
                {
                    File.Delete(downloadPath);
                    StepViewerControl.Log($"Cleaned up temporary update package: {downloadPath}");
                }
                if (!string.IsNullOrEmpty(scriptPath) && File.Exists(scriptPath))
                {
                    File.Delete(scriptPath);
                }
            }
            catch (Exception cleanupEx)
            {
                StepViewerControl.Log($"Update cleanup error: {cleanupEx.Message}");
            }
        }

        public static bool IsTrustedGitHubUpdateUrl(string url, out Uri validatedUri)
        {
            validatedUri = null;
            if (string.IsNullOrWhiteSpace(url)) return false;

            if (!Uri.TryCreate(url, UriKind.Absolute, out validatedUri))
                return false;

            if (validatedUri.Scheme != Uri.UriSchemeHttps)
                return false;

            if (!string.Equals(validatedUri.Host, "github.com", StringComparison.OrdinalIgnoreCase))
                return false;

            const string requiredPrefix = "/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/";
            if (!validatedUri.AbsolutePath.StartsWith(requiredPrefix, StringComparison.OrdinalIgnoreCase))
                return false;

            if (!validatedUri.AbsolutePath.EndsWith(".qlplugin", StringComparison.OrdinalIgnoreCase))
                return false;

            return true;
        }

        public static string ComputeFileSha256(string filePath)
        {
            using (var sha256 = SHA256.Create())
            using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.SequentialScan))
            {
                byte[] hash = sha256.ComputeHash(fs);
                var sb = new StringBuilder(64);
                for (int i = 0; i < hash.Length; i++)
                {
                    sb.Append(hash[i].ToString("x2"));
                }
                return sb.ToString();
            }
        }

        public static bool FixedTimeEquals(string hashA, string hashB)
        {
            if (string.IsNullOrEmpty(hashA) || string.IsNullOrEmpty(hashB))
                return false;
            if (hashA.Length != 64 || hashB.Length != 64)
                return false;

            int diff = 0;
            for (int i = 0; i < 64; i++)
            {
                diff |= char.ToLowerInvariant(hashA[i]) ^ char.ToLowerInvariant(hashB[i]);
            }
            return diff == 0;
        }

        public static async Task<string> ResolveExpectedSha256Async(
            Uri downloadUri,
            string version,
            CancellationToken cancellationToken = default)
        {
            // Tier 1 (Out-of-band): Companion asset ({downloadUrl}.sha256) on official GitHub release
            try
            {
                string checksumUrl = downloadUri.AbsoluteUri + ".sha256";
                using (var req = new HttpRequestMessage(HttpMethod.Get, checksumUrl))
                using (var resp = await s_httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false))
                {
                    if (resp.IsSuccessStatusCode)
                    {
                        string raw = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        var m = Regex.Match(raw, @"\b([a-fA-F0-9]{64})\b");
                        if (m.Success)
                            return m.Groups[1].Value.ToLowerInvariant();
                    }
                }
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Companion .sha256 fetch skipped: {ex.Message}");
            }

            // Tier 2 (Out-of-band): GitHub Release Notes API for official repository
            try
            {
                string safeVersion = Regex.Replace(version ?? "latest", @"[^\w\.\-]", "");
                string tag = string.IsNullOrWhiteSpace(safeVersion) || safeVersion.Equals("latest", StringComparison.OrdinalIgnoreCase)
                    ? "latest"
                    : $"tags/{safeVersion}";
                string apiUrl = $"https://api.github.com/repos/Mostafa214/QuickLook.Plugin.StepViewer/releases/{tag}";

                using (var req = new HttpRequestMessage(HttpMethod.Get, apiUrl))
                {
                    req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github.v3+json"));
                    using (var resp = await s_httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false))
                    {
                        if (resp.IsSuccessStatusCode)
                        {
                            string releaseJson = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                            var m = Regex.Match(releaseJson, @"(?i)(?:sha[-_]?256|checksum)[\s:=*`]+([a-f0-9]{64})");
                            if (m.Success)
                                return m.Groups[1].Value.ToLowerInvariant();
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"GitHub API release metadata fetch skipped: {ex.Message}");
            }

            return null;
        }

        public static void ValidateZipArchiveEntries(string zipFilePath)
        {
            using (var zip = ZipFile.OpenRead(zipFilePath))
            {
                if (zip.Entries.Count == 0)
                    throw new InvalidDataException("Downloaded package archive contains no files.");

                foreach (var entry in zip.Entries)
                {
                    string normalized = entry.FullName.Replace('\\', '/');
                    if (normalized.Contains("../") || normalized.Contains("/..") || normalized == "..")
                    {
                        throw new SecurityException($"Zip Slip directory traversal detected: {entry.FullName}");
                    }
                    if (Path.IsPathRooted(entry.FullName))
                    {
                        throw new SecurityException($"Absolute path entry detected in zip archive: {entry.FullName}");
                    }
                }
            }
        }
    }
}
