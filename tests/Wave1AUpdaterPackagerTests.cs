using System;
using System.IO;
using System.IO.Compression;
using System.Security;
using System.Text;
using System.Threading.Tasks;
using Xunit;

namespace QuickLook.Plugin.StepViewer.Tests
{
    /// <summary>
    /// Wave 1A tests covering PluginUpdateService hardening (concurrency guard, 150 MB download cap,
    /// Zip-Bomb and Zip-Slip validation, HTTPS redirect host allowlist, sidecar SHA-256 parsing,
    /// hidden PowerShell deployer with msedgewebview2 wait and atomic .new/.bak swap+rollback)
    /// and pack-plugin.ps1 packaging guarantees.
    /// </summary>
    public class Wave1AUpdaterPackagerTests
    {
        #region Zip-Bomb & Zip-Slip Validator

        [Fact]
        public void ValidatePackageArchive_ValidArchive_Passes()
        {
            using (var ms = new MemoryStream())
            {
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
                {
                    var entry = archive.CreateEntry("QuickLook.Plugin.StepViewer.dll");
                    using (var sw = new StreamWriter(entry.Open(), Encoding.UTF8))
                    {
                        sw.Write("payload");
                    }
                }

                ms.Position = 0;
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Read))
                {
                    PluginUpdateService.ValidatePackageArchive(archive);
                }
            }
        }

        [Fact]
        public void ValidatePackageArchive_EmptyArchive_ThrowsInvalidDataException()
        {
            using (var ms = new MemoryStream())
            {
                using (new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
                {
                }

                ms.Position = 0;
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Read))
                {
                    Assert.Throws<InvalidDataException>(() => PluginUpdateService.ValidatePackageArchive(archive));
                }
            }
        }

        [Fact]
        public void ValidatePackageArchive_ExactMaxEntries_Passes_And501Entries_Rejected()
        {
            Assert.Equal(500, PluginUpdateService.MaxArchiveEntries);

            using (var validStream = CreateArchiveWithEmptyEntries(PluginUpdateService.MaxArchiveEntries))
            using (var validArchive = new ZipArchive(validStream, ZipArchiveMode.Read))
            {
                PluginUpdateService.ValidatePackageArchive(validArchive);
            }

            using (var oversizedStream = CreateArchiveWithEmptyEntries(PluginUpdateService.MaxArchiveEntries + 1))
            using (var oversizedArchive = new ZipArchive(oversizedStream, ZipArchiveMode.Read))
            {
                Assert.Throws<InvalidDataException>(() => PluginUpdateService.ValidatePackageArchive(oversizedArchive));
            }
        }

        [Fact]
        public void ValidatePackageArchive_Exceeding250MBUncompressed_Rejected()
        {
            Assert.Equal(250L * 1024L * 1024L, PluginUpdateService.MaxArchiveUncompressedBytes);

            using (var ms = new MemoryStream())
            {
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
                {
                    // Deflate-compressed zero bytes compress to ~250 KB in memory while declaring 251 MB uncompressed.
                    byte[] oneMegabyteZeros = new byte[1024 * 1024];
                    var entry = archive.CreateEntry("bomb.bin", CompressionLevel.Fastest);
                    using (var stream = entry.Open())
                    {
                        for (int i = 0; i < 251; i++)
                        {
                            stream.Write(oneMegabyteZeros, 0, oneMegabyteZeros.Length);
                        }
                    }
                }

                ms.Position = 0;
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Read))
                {
                    Assert.Throws<InvalidDataException>(() => PluginUpdateService.ValidatePackageArchive(archive));
                }
            }
        }

        [Theory]
        [InlineData("../evil.dll")]
        [InlineData("sub/../../evil.dll")]
        [InlineData(@"sub\..\..\evil.dll")]
        [InlineData("/absolute/evil.dll")]
        [InlineData(@"\absolute\evil.dll")]
        [InlineData(@"C:\Windows\System32\evil.dll")]
        [InlineData("file.dll:altstream")]
        public void ValidatePackageArchive_ZipSlipAndAbsolutePaths_Rejected(string maliciousEntryName)
        {
            using (var ms = new MemoryStream())
            {
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
                {
                    var entry = archive.CreateEntry(maliciousEntryName);
                    using (var sw = new StreamWriter(entry.Open(), Encoding.UTF8))
                    {
                        sw.Write("x");
                    }
                }

                ms.Position = 0;
                using (var archive = new ZipArchive(ms, ZipArchiveMode.Read))
                {
                    Assert.Throws<SecurityException>(() => PluginUpdateService.ValidatePackageArchive(archive));
                }
            }
        }

        private static MemoryStream CreateArchiveWithEmptyEntries(int count)
        {
            var ms = new MemoryStream();
            using (var archive = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
            {
                for (int i = 0; i < count; i++)
                {
                    archive.CreateEntry($"assets/file_{i}.txt");
                }
            }

            ms.Position = 0;
            return ms;
        }

        #endregion

        #region Redirect Host Allowlist & Transport Hardening

        [Theory]
        [InlineData("https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v4.0.0/QuickLook.Plugin.StepViewer.qlplugin", true)]
        [InlineData("https://api.github.com/repos/Mostafa214/QuickLook.Plugin.StepViewer/releases/latest", true)]
        [InlineData("https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345", true)]
        [InlineData("https://release-assets.githubusercontent.com/github-production-release-asset/12345", true)]
        [InlineData("https://github-releases.githubusercontent.com/12345/asset", true)]
        [InlineData("http://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v4.0.0/pkg.qlplugin", false)]
        [InlineData("http://objects.githubusercontent.com/asset", false)]
        [InlineData("https://github.com:8443/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v4.0.0/pkg.qlplugin", false)]
        [InlineData("https://user:pass@github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v4.0.0/pkg.qlplugin", false)]
        [InlineData("https://evil.com/QuickLook.Plugin.StepViewer.qlplugin", false)]
        [InlineData("https://github.com.evil.com/QuickLook.Plugin.StepViewer.qlplugin", false)]
        [InlineData("https://notobjects.githubusercontent.com/asset", false)]
        [InlineData("file:///C:/temp/QuickLook.Plugin.StepViewer.qlplugin", false)]
        public void IsAllowedUpdateHost_EnforcesHttpsAndGitHubReleaseAllowlist(string url, bool expectedAllowed)
        {
            var uri = new Uri(url, UriKind.Absolute);
            Assert.Equal(expectedAllowed, PluginUpdateService.IsAllowedUpdateHost(uri));
        }

        [Fact]
        public void IsAllowedUpdateHost_NullOrRelativeUri_Rejected()
        {
            Assert.False(PluginUpdateService.IsAllowedUpdateHost(null));
            Assert.False(PluginUpdateService.IsAllowedUpdateHost(new Uri("/relative/path", UriKind.Relative)));
        }

        [Fact]
        public void HardenedHttpHandler_DisablesAutoRedirectAndSets150MbDownloadCap()
        {
            Assert.Equal(150L * 1024L * 1024L, PluginUpdateService.MaxDownloadBytes);
            Assert.False(PluginUpdateService.GetConfiguredAllowAutoRedirect(), "HttpClientHandler must disable AllowAutoRedirect so every hop is validated.");
        }

        #endregion

        #region Concurrency Guard, SHA-256 Sidecar & Deployer Script

        [Fact]
        public async Task ExecuteAutoUpdateDownloadAsync_SecondConcurrentCall_RejectedWithUpdateError()
        {
            var service = new PluginUpdateService();
            Assert.True(service.TryAcquireDownloadSlot());

            try
            {
                Assert.False(service.TryAcquireDownloadSlot());

                bool errorDispatched = false;
                await service.ExecuteAutoUpdateDownloadAsync(
                    "https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v4.0.0/QuickLook.Plugin.StepViewer.qlplugin",
                    "v4.0.0",
                    () => null,
                    () => false,
                    action =>
                    {
                        errorDispatched = true;
                        action();
                    },
                    requestId: "req-concurrent");

                Assert.True(errorDispatched, "Concurrent download attempt must dispatch an UpdateError notification.");
            }
            finally
            {
                service.ReleaseDownloadSlot();
            }

            // Slot must be re-acquirable after release
            Assert.True(service.TryAcquireDownloadSlot());
            service.ReleaseDownloadSlot();
        }

        [Fact]
        public void ParseSha256Sidecar_ParsesStandardAndBareFormats_AndRejectsMismatchedFileName()
        {
            const string hexUpper = "471FC6F6438A9A084854A4EA071BEB90DE2A4BA005EBC853E33E9CDA2A1F3F5A";
            string hexLower = hexUpper.ToLowerInvariant();
            const string pkgName = "QuickLook.Plugin.StepViewer.qlplugin";

            Assert.Equal(hexLower, PluginUpdateService.ParseSha256Sidecar($"{hexUpper} *{pkgName}\n", pkgName));
            Assert.Equal(hexLower, PluginUpdateService.ParseSha256Sidecar($"{hexLower}  {pkgName}\r\n", pkgName));
            Assert.Equal(hexLower, PluginUpdateService.ParseSha256Sidecar($"{hexLower}\n", pkgName));
            Assert.Null(PluginUpdateService.ParseSha256Sidecar($"{hexLower} *OtherPlugin.qlplugin\n", pkgName));
            Assert.Null(PluginUpdateService.ParseSha256Sidecar("not-a-hash", pkgName));
            Assert.Null(PluginUpdateService.ParseSha256Sidecar(null, pkgName));
        }

        [Fact]
        public void GenerateUpdaterScript_WaitsOnWebView2AndPerformsAtomicStagingSwapWithRollback()
        {
            string script = PluginUpdateService.GenerateUpdaterScript();

            Assert.Contains("msedgewebview2.exe", script);
            Assert.Contains("WebView2_Profile", script);
            Assert.Contains("WebView2_Profiles", script);
            Assert.Contains(".new", script);
            Assert.Contains(".bak", script);
            Assert.Contains("[System.IO.Directory]::Move", script);
            Assert.Contains("rolling back", script, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("$maxEntries", script);
            Assert.Contains("$maxUncompressedBytes", script);

            string serviceSource = File.ReadAllText(LocateRepositoryFile("PluginUpdateService.cs"));
            Assert.Contains("ProcessWindowStyle.Hidden", serviceSource);
            Assert.Contains("CreateNoWindow = true", serviceSource);
        }

        #endregion

        #region pack-plugin.ps1 Static Verification

        [Fact]
        public void PackPluginScript_EnforcesCleanBuildSha256MultiArchRuntimesAndExclusions()
        {
            string scriptPath = LocateRepositoryFile("pack-plugin.ps1");
            string content = File.ReadAllText(scriptPath);

            // Clean bin\Release\net48 before Release build
            Assert.Contains(@"bin\Release\net48", content);
            Assert.Contains("Remove-Item -LiteralPath $binDir -Recurse -Force", content);

            // Packs Assets\dist bundle & workers cleanly (no legacy Assets\js fallback)
            Assert.Contains(@"dist\app.bundle.js", content);
            Assert.Contains(@"dist\workers\stepWorker.js", content);
            Assert.DoesNotContain(@"js\viewerApp.js", content);

            // Excludes QuickLook.Common.dll and Microsoft.Web.WebView2.WinForms.dll
            Assert.Contains("QuickLook.Common.dll", content);
            Assert.Contains("Microsoft.Web.WebView2.WinForms.dll", content);

            // Multi-arch WebView2Loader.dll under runtimes\<rid>\native\ (including win-arm64)
            Assert.Contains("win-x64", content);
            Assert.Contains("win-x86", content);
            Assert.Contains("win-arm64", content);
            Assert.Contains(@"runtimes\$rid\native\WebView2Loader.dll", content);

            // Must NOT copy WebView2Loader.dll into the plugin root
            Assert.DoesNotContain(@"Join-Path $stageDir ""WebView2Loader.dll""", content);
            Assert.DoesNotContain("Copy-Item $nativeLoader", content);

            // Generates .qlplugin.sha256 in "<hex> *<filename>" format and mirrors it to dist\
            Assert.Contains("Get-FileHash", content);
            Assert.Contains("-Algorithm SHA256", content);
            Assert.Contains("$packageSha256 *$packageName", content);
            Assert.Contains("$packageName.sha256", content);
        }

        #endregion

        private static string LocateRepositoryFile(string relativePath)
        {
            string current = Directory.GetCurrentDirectory();
            for (int i = 0; i < 6; i++)
            {
                string candidate = Path.Combine(current, relativePath);
                if (File.Exists(candidate))
                    return Path.GetFullPath(candidate);
                var parent = Directory.GetParent(current);
                if (parent == null) break;
                current = parent.FullName;
            }

            current = AppDomain.CurrentDomain.BaseDirectory;
            for (int i = 0; i < 6; i++)
            {
                string candidate = Path.Combine(current, relativePath);
                if (File.Exists(candidate))
                    return Path.GetFullPath(candidate);
                var parent = Directory.GetParent(current);
                if (parent == null) break;
                current = parent.FullName;
            }

            return Path.GetFullPath(relativePath);
        }
    }
}
