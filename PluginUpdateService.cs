using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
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
    /// cryptographic SHA-256 verification, download-size and Zip-Bomb limits, Zip Slip defense,
    /// host-restricted redirect following, and a detached hidden PowerShell deployer that swaps the
    /// plugin directory atomically with rollback.
    /// </summary>
    public sealed class PluginUpdateService
    {
        /// <summary>Maximum accepted size of the downloaded .qlplugin package (150 MB).</summary>
        internal const long MaxDownloadBytes = 150L * 1024L * 1024L;

        /// <summary>Maximum number of entries accepted inside the update package.</summary>
        internal const int MaxArchiveEntries = 500;

        /// <summary>Maximum total uncompressed size accepted for the update package (250 MB).</summary>
        internal const long MaxArchiveUncompressedBytes = 250L * 1024L * 1024L;

        /// <summary>Maximum number of HTTP redirect hops followed for a single request.</summary>
        internal const int MaxRedirectHops = 5;

        private const int MaxChecksumResponseBytes = 4096;
        private const int MaxReleaseMetadataResponseBytes = 1024 * 1024;

        private static readonly string[] s_allowedUpdateHosts =
        {
            "github.com",
            "api.github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "github-releases.githubusercontent.com"
        };

        private static readonly Regex s_sha256SidecarLine = new Regex(
            @"^\s*(?<hash>[a-fA-F0-9]{64})(?:[ \t]+\*?(?<name>[^\r\n]+?))?[ \t]*\r?$",
            RegexOptions.Multiline | RegexOptions.CultureInvariant);

        private static readonly Lazy<PluginUpdateService> s_instance =
            new Lazy<PluginUpdateService>(() => new PluginUpdateService());

        private static readonly HttpClient s_httpClient = CreateHardenedHttpClient();

        private readonly object _stateLock = new object();
        private int _downloadInProgress;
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
        /// Redirects are followed manually so every hop is validated against the host allowlist.
        /// </summary>
        internal static HttpClientHandler CreateHardenedHttpHandler()
        {
            return new HttpClientHandler
            {
                SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                AllowAutoRedirect = false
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

        /// <summary>
        /// Returns whether automatic redirects are disabled on a freshly created hardened HttpClientHandler.
        /// </summary>
        internal static bool GetConfiguredAllowAutoRedirect()
        {
            using (var handler = CreateHardenedHttpHandler())
            {
                return handler.AllowAutoRedirect;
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
            client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("QuickLook-StepViewer-AutoUpdater", "4.0"));
            return client;
        }

        /// <summary>
        /// Returns true when the URI is HTTPS on the default port, carries no credentials and targets
        /// a GitHub release host (github.com, its API host, or a GitHub release asset CDN host).
        /// </summary>
        internal static bool IsAllowedUpdateHost(Uri uri)
        {
            if (uri == null || !uri.IsAbsoluteUri)
                return false;

            if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                return false;

            if (!uri.IsDefaultPort || !string.IsNullOrEmpty(uri.UserInfo))
                return false;

            foreach (string allowedHost in s_allowedUpdateHosts)
            {
                if (string.Equals(uri.Host, allowedHost, StringComparison.OrdinalIgnoreCase))
                    return true;
            }

            return false;
        }

        internal bool TryAcquireDownloadSlot()
        {
            return Interlocked.CompareExchange(ref _downloadInProgress, 1, 0) == 0;
        }

        internal void ReleaseDownloadSlot()
        {
            Interlocked.Exchange(ref _downloadInProgress, 0);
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
            if (!TryAcquireDownloadSlot())
            {
                NotifyUpdateError(getWebView, isDisposed, dispatchAction, "An update download is already in progress.", requestId);
                return;
            }

            try
            {
                await RunUpdateDownloadAsync(downloadUrl, version, getWebView, isDisposed, dispatchAction, requestId, cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                ReleaseDownloadSlot();
            }
        }

        private async Task RunUpdateDownloadAsync(
            string downloadUrl,
            string version,
            Func<CoreWebView2> getWebView,
            Func<bool> isDisposed,
            Action<Action> dispatchAction,
            string requestId,
            CancellationToken cancellationToken)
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

                // 3. Validate zip contents against Zip Bomb limits and Zip Slip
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

        /// <summary>
        /// Sends a GET request and follows redirects manually. The host allowlist (HTTPS only) is enforced
        /// on the initial URI and on every redirect hop before any request is issued.
        /// </summary>
        private static async Task<HttpResponseMessage> SendWithValidatedRedirectsAsync(
            Uri requestUri,
            string acceptMediaType,
            HttpCompletionOption completionOption,
            CancellationToken cancellationToken)
        {
            Uri current = requestUri;

            for (int hop = 0; hop <= MaxRedirectHops; hop++)
            {
                if (!IsAllowedUpdateHost(current))
                {
                    throw new SecurityException($"Update request blocked: '{current}' is not an allowed HTTPS GitHub release host.");
                }

                using (var request = new HttpRequestMessage(HttpMethod.Get, current))
                {
                    if (!string.IsNullOrEmpty(acceptMediaType))
                    {
                        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(acceptMediaType));
                    }

                    HttpResponseMessage response = await s_httpClient.SendAsync(request, completionOption, cancellationToken).ConfigureAwait(false);

                    if (!IsRedirectStatus(response.StatusCode))
                    {
                        return response;
                    }

                    Uri location = response.Headers.Location;
                    response.Dispose();

                    if (location == null)
                    {
                        throw new HttpRequestException($"Redirect from '{current}' did not provide a Location header.");
                    }

                    current = location.IsAbsoluteUri ? location : new Uri(current, location);
                }
            }

            throw new HttpRequestException($"Update request exceeded the maximum of {MaxRedirectHops} redirects.");
        }

        private static bool IsRedirectStatus(HttpStatusCode statusCode)
        {
            return statusCode == HttpStatusCode.MovedPermanently ||
                   statusCode == HttpStatusCode.Found ||
                   statusCode == HttpStatusCode.SeeOther ||
                   statusCode == HttpStatusCode.TemporaryRedirect ||
                   (int)statusCode == 308;
        }

        private static async Task DownloadFileWithProgressAsync(
            Uri requestUri,
            string destinationPath,
            Action<int, long, long> onProgress,
            CancellationToken cancellationToken)
        {
            using (var response = await SendWithValidatedRedirectsAsync(requestUri, null, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                long totalBytes = response.Content.Headers.ContentLength ?? -1L;

                if (totalBytes > MaxDownloadBytes)
                {
                    throw new InvalidDataException($"Update package is too large ({totalBytes} bytes). Maximum allowed is {MaxDownloadBytes} bytes.");
                }

                using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var output = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
                {
                    byte[] buffer = new byte[81920];
                    long totalRead = 0;
                    int lastReportedPercent = -1;

                    int bytesRead;
                    while ((bytesRead = await input.ReadAsync(buffer, 0, buffer.Length, cancellationToken).ConfigureAwait(false)) > 0)
                    {
                        totalRead += bytesRead;
                        if (totalRead > MaxDownloadBytes)
                        {
                            throw new InvalidDataException($"Update package exceeded the maximum allowed size of {MaxDownloadBytes} bytes while downloading.");
                        }

                        await output.WriteAsync(buffer, 0, bytesRead, cancellationToken).ConfigureAwait(false);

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
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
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

        /// <summary>
        /// Generates the detached PowerShell deployer: stops QuickLook, waits for the plugin's child
        /// msedgewebview2.exe processes, extracts the package under Zip-Bomb/Zip-Slip limits into a staging
        /// folder, then swaps each plugin directory atomically (stage to .new, current to .bak, new to current)
        /// with full rollback on failure, and finally restarts QuickLook.
        /// </summary>
        public static string GenerateUpdaterScript()
        {
            return @"
param(
    [string]$qlPluginPath,
    [string]$currentPluginDir,
    [string]$quickLookExePath
)

$ErrorActionPreference = 'Stop'
$maxEntries = __MAX_ENTRIES__
$maxUncompressedBytes = [long]__MAX_UNCOMPRESSED_BYTES__

# 1. Capture running QuickLook executable path (for portable installs) before stopping
$qlProcs = @(Get-Process -Name 'QuickLook' -ErrorAction SilentlyContinue)
if ([string]::IsNullOrWhiteSpace($quickLookExePath) -and $qlProcs.Count -gt 0) {
    try {
        $quickLookExePath = $qlProcs[0].MainModule.FileName
    } catch {
        Write-Warning ('Could not read QuickLook executable path: ' + $_.Exception.Message)
        $quickLookExePath = ''
    }
}

# 2. Stop QuickLook and wait deterministically for full process exit (no fixed sleep race)
if ($qlProcs.Count -gt 0) {
    Stop-Process -Name 'QuickLook' -Force -ErrorAction SilentlyContinue
    $qlProcs | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
}

# 2b. Wait for child msedgewebview2.exe processes that belong to the QuickLook/plugin WebView2 profile
$profileMarkers = @('WebView2_Profile', 'WebView2_Profiles', 'QuickLook_StepViewer_WebView2')
$webViewIds = @(Get-CimInstance -ClassName Win32_Process -Filter ""Name = 'msedgewebview2.exe'"" | Where-Object {
    $cmd = $_.CommandLine
    $cmd -and (@($profileMarkers | Where-Object { $cmd.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0)
} | ForEach-Object { $_.ProcessId })
if ($webViewIds.Count -gt 0) {
    Get-Process -Id $webViewIds -ErrorAction SilentlyContinue | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    $lingering = @(Get-Process -Id $webViewIds -ErrorAction SilentlyContinue)
    if ($lingering.Count -gt 0) {
        $lingering | Stop-Process -Force -ErrorAction SilentlyContinue
        $lingering | Wait-Process -Timeout 5 -ErrorAction SilentlyContinue
    }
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
        $targets += $normalizedCurrent
    }
}

# 4. Extract to clean staging folder under Zip-Bomb and Zip-Slip limits, then swap each target atomically
$stage = Join-Path $env:TEMP ('ql_stage_' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage -Force | Out-Null
$stagePrefix = [System.IO.Path]::GetFullPath($stage).TrimEnd('\') + '\'
$completed = @()
$deployFailed = $false

try {
    Add-Type -AssemblyName 'System.IO.Compression.FileSystem'
    $zip = [System.IO.Compression.ZipFile]::OpenRead($qlPluginPath)
    try {
        if ($zip.Entries.Count -eq 0 -or $zip.Entries.Count -gt $maxEntries) {
            throw ('Update package entry count ' + $zip.Entries.Count + ' is outside the allowed range 1..' + $maxEntries)
        }
        $totalBytes = [long]0
        $buffer = New-Object byte[] 81920
        foreach ($entry in $zip.Entries) {
            $dest = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($stage, $entry.FullName))
            if (-not $dest.StartsWith($stagePrefix, [StringComparison]::OrdinalIgnoreCase)) {
                throw ('Zip Slip entry rejected: ' + $entry.FullName)
            }
            if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\')) {
                New-Item -ItemType Directory -Path $dest -Force | Out-Null
                continue
            }
            $parent = Split-Path -Parent $dest
            if (-not (Test-Path -LiteralPath $parent)) {
                New-Item -ItemType Directory -Path $parent -Force | Out-Null
            }
            $inStream = $entry.Open()
            try {
                $outStream = [System.IO.File]::Create($dest)
                try {
                    while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                        $totalBytes += $read
                        if ($totalBytes -gt $maxUncompressedBytes) {
                            throw 'Update package exceeds the maximum uncompressed size.'
                        }
                        $outStream.Write($buffer, 0, $read)
                    }
                } finally {
                    $outStream.Dispose()
                }
            } finally {
                $inStream.Dispose()
            }
        }
    } finally {
        $zip.Dispose()
    }

    foreach ($tgt in $targets) {
        $newDir = $tgt + '.new'
        $bakDir = $tgt + '.bak'

        # Recover from an interrupted earlier swap, then clear stale leftovers
        if (-not (Test-Path -LiteralPath $tgt) -and (Test-Path -LiteralPath $bakDir)) {
            [System.IO.Directory]::Move($bakDir, $tgt)
        }
        foreach ($leftover in @($newDir, $bakDir)) {
            if (Test-Path -LiteralPath $leftover) {
                Remove-Item -LiteralPath $leftover -Recurse -Force -ErrorAction Stop
            }
        }

        # Stage the complete new plugin tree next to the target (<plugin>.new)
        New-Item -ItemType Directory -Path $newDir -Force | Out-Null
        Get-ChildItem -LiteralPath $stage -Force | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $newDir -Recurse -Force -ErrorAction Stop
        }

        # Swap: current -> <plugin>.bak, <plugin>.new -> current, with file-lock retry loop
        $hadPrevious = Test-Path -LiteralPath $tgt
        $maxRetries = 12
        for ($attempt = 1; $attempt -le $maxRetries; $attempt++) {
            try {
                if ($hadPrevious) {
                    [System.IO.Directory]::Move($tgt, $bakDir)
                }
                try {
                    [System.IO.Directory]::Move($newDir, $tgt)
                } catch {
                    if ($hadPrevious -and (Test-Path -LiteralPath $bakDir) -and -not (Test-Path -LiteralPath $tgt)) {
                        [System.IO.Directory]::Move($bakDir, $tgt)
                    }
                    throw
                }
                break
            } catch {
                if ($attempt -eq $maxRetries) {
                    throw
                }
                Start-Sleep -Milliseconds 350
            }
        }
        $completed += [pscustomobject]@{ Target = $tgt; Backup = $bakDir; HadPrevious = $hadPrevious }
    }

    # All targets swapped: discard backups
    foreach ($done in $completed) {
        if ($done.HadPrevious -and (Test-Path -LiteralPath $done.Backup)) {
            try {
                Remove-Item -LiteralPath $done.Backup -Recurse -Force -ErrorAction Stop
            } catch {
                Write-Warning ('Could not delete backup ' + $done.Backup + ': ' + $_.Exception.Message)
            }
        }
    }
} catch {
    $deployFailed = $true
    Write-Warning ('Plugin update failed, rolling back: ' + $_.Exception.Message)
    foreach ($done in $completed) {
        try {
            if (Test-Path -LiteralPath $done.Target) {
                Remove-Item -LiteralPath $done.Target -Recurse -Force -ErrorAction Stop
            }
            if ($done.HadPrevious -and (Test-Path -LiteralPath $done.Backup)) {
                [System.IO.Directory]::Move($done.Backup, $done.Target)
            }
        } catch {
            Write-Warning ('Rollback failed for ' + $done.Target + ': ' + $_.Exception.Message)
        }
    }
} finally {
    foreach ($tgt in $targets) {
        $newDir = $tgt + '.new'
        if (Test-Path -LiteralPath $newDir) {
            Remove-Item -LiteralPath $newDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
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
if ($deployFailed) {
    exit 1
}
"
                .Replace("__MAX_ENTRIES__", MaxArchiveEntries.ToString(System.Globalization.CultureInfo.InvariantCulture))
                .Replace("__MAX_UNCOMPRESSED_BYTES__", MaxArchiveUncompressedBytes.ToString(System.Globalization.CultureInfo.InvariantCulture));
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

        /// <summary>
        /// Extracts the lowercase SHA-256 from a <c>.qlplugin.sha256</c> sidecar (<c>&lt;hex&gt; *&lt;file name&gt;</c>
        /// or bare hex). Returns null when no line matches or when the named file differs from the package.
        /// </summary>
        internal static string ParseSha256Sidecar(string raw, string expectedFileName)
        {
            if (string.IsNullOrWhiteSpace(raw))
                return null;

            foreach (Match match in s_sha256SidecarLine.Matches(raw))
            {
                Group nameGroup = match.Groups["name"];
                if (nameGroup.Success &&
                    !string.Equals(nameGroup.Value.Trim(), expectedFileName, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                return match.Groups["hash"].Value.ToLowerInvariant();
            }

            return null;
        }

        public static async Task<string> ResolveExpectedSha256Async(
            Uri downloadUri,
            string version,
            CancellationToken cancellationToken = default)
        {
            // Tier 1 (Out-of-band): optional companion asset ({downloadUrl}.sha256) on official GitHub release
            try
            {
                var checksumUri = new Uri(downloadUri.AbsoluteUri + ".sha256");
                string packageFileName = Uri.UnescapeDataString(Path.GetFileName(downloadUri.AbsolutePath));

                using (var resp = await SendWithValidatedRedirectsAsync(checksumUri, null, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false))
                {
                    if (resp.IsSuccessStatusCode)
                    {
                        await resp.Content.LoadIntoBufferAsync(MaxChecksumResponseBytes).ConfigureAwait(false);
                        string raw = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        string sidecarHash = ParseSha256Sidecar(raw, packageFileName);
                        if (sidecarHash != null)
                            return sidecarHash;
                    }
                    else
                    {
                        StepViewerControl.Log($"Companion .sha256 not published ({(int)resp.StatusCode}); falling back to release metadata.");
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
                var apiUri = new Uri($"https://api.github.com/repos/Mostafa214/QuickLook.Plugin.StepViewer/releases/{tag}");

                using (var resp = await SendWithValidatedRedirectsAsync(apiUri, "application/vnd.github.v3+json", HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false))
                {
                    if (resp.IsSuccessStatusCode)
                    {
                        await resp.Content.LoadIntoBufferAsync(MaxReleaseMetadataResponseBytes).ConfigureAwait(false);
                        string releaseJson = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        var m = Regex.Match(releaseJson, @"(?i)(?:sha[-_]?256|checksum)[\s:=*`]+([a-f0-9]{64})");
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
                StepViewerControl.Log($"GitHub API release metadata fetch skipped: {ex.Message}");
            }

            return null;
        }

        public static void ValidateZipArchiveEntries(string zipFilePath)
        {
            using (var zip = ZipFile.OpenRead(zipFilePath))
            {
                ValidatePackageArchive(zip);
            }
        }

        /// <summary>
        /// Validates an update package against Zip-Bomb limits (entry count and total declared uncompressed
        /// size) and rejects absolute paths, drive/stream separators and directory traversal (Zip Slip).
        /// </summary>
        internal static void ValidatePackageArchive(ZipArchive archive)
        {
            if (archive == null)
                throw new ArgumentNullException(nameof(archive));

            int entryCount = archive.Entries.Count;
            if (entryCount == 0)
                throw new InvalidDataException("Downloaded package archive contains no files.");

            if (entryCount > MaxArchiveEntries)
                throw new InvalidDataException($"Update package contains {entryCount} entries; the maximum allowed is {MaxArchiveEntries}.");

            long totalUncompressed = 0;
            foreach (var entry in archive.Entries)
            {
                ValidatePackageEntryName(entry.FullName);

                totalUncompressed += entry.Length;
                if (totalUncompressed > MaxArchiveUncompressedBytes)
                    throw new InvalidDataException($"Update package expands beyond the maximum allowed size of {MaxArchiveUncompressedBytes} bytes.");
            }
        }

        private static void ValidatePackageEntryName(string entryName)
        {
            if (string.IsNullOrEmpty(entryName) || entryName.IndexOf('\0') >= 0)
                throw new SecurityException("Invalid empty or NUL-containing entry name in zip archive.");

            if (entryName.StartsWith("/", StringComparison.Ordinal) ||
                entryName.StartsWith("\\", StringComparison.Ordinal) ||
                entryName.IndexOf(':') >= 0)
            {
                throw new SecurityException($"Absolute path entry detected in zip archive: {entryName}");
            }

            foreach (string segment in entryName.Replace('\\', '/').Split('/'))
            {
                if (segment == "..")
                    throw new SecurityException($"Zip Slip directory traversal detected: {entryName}");
            }
        }
    }
}
