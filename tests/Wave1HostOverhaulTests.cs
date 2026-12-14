using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using QuickLook.Common.Plugin;
using Xunit;

namespace QuickLook.Plugin.StepViewer.Tests
{
    /// <summary>
    /// Comprehensive Wave 1 regression tests verifying:
    /// - Extension-first 1-open routing in StepMetadataParser
    /// - Token-isolated ConcurrentDictionary CAD streaming
    /// - CORS narrowing, static asset caching, and removal of Path.GetFileName fallback
    /// - Background orphaned WebView2 profile cleanup
    /// - Release targetPath rejection & Capture Studio PNG/WebP/JPEG/SVG/PDF validation
    /// - PluginUpdateService singleton, PowerShell path escaping, Wait-Process, portable exe, and disposed guard
    /// - QuickLook AcceleratorKeyPressed forwarding logic & INPUT_FOCUS_STATE handling
    /// - Plugin WebView2 pooling reuse & IsBusy lifecycle (MODEL_READY/LOAD_ERROR, not VIEWPORT_READY)
    /// - Zero ExecuteScriptAsync / Thread.Sleep / WebClient regressions
    /// </summary>
    public class Wave1HostOverhaulTests : IDisposable
    {
        private readonly string _tempDir;

        public Wave1HostOverhaulTests()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "StepViewer_Wave1Tests_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_tempDir);
        }

        public void Dispose()
        {
            try
            {
                if (Directory.Exists(_tempDir))
                    Directory.Delete(_tempDir, true);
            }
            catch (IOException)
            {
                // Ignore temp cleanup race
            }
        }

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

            return null;
        }

        #region 1. Extension-First 1-Open Routing (StepMetadataParser)

        [Fact]
        public void StepMetadataParser_KnownExtensions_OpenFileExactlyOnce()
        {
            string stepPath = Path.Combine(_tempDir, "part.step");
            File.WriteAllText(stepPath, "ISO-10303-21;\nHEADER;\nFILE_NAME('part.step','2026-01-01',('A'),('O'),'P','SolidWorks','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");

            string objPath = Path.Combine(_tempDir, "mesh.obj");
            File.WriteAllText(objPath, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");

            string plyPath = Path.Combine(_tempDir, "cloud.ply");
            File.WriteAllText(plyPath, "ply\nformat ascii 1.0\nelement vertex 3\nend_header\n");

            string gltfPath = Path.Combine(_tempDir, "scene.gltf");
            File.WriteAllText(gltfPath, "{\"asset\":{\"version\":\"2.0\"},\"scenes\":[]}");

            string glbPath = Path.Combine(_tempDir, "scene.glb");
            byte[] glb = new byte[12];
            glb[0] = 0x67; glb[1] = 0x6C; glb[2] = 0x54; glb[3] = 0x46;
            glb[4] = 2; glb[8] = 12;
            File.WriteAllBytes(glbPath, glb);

            string asciiStlPath = Path.Combine(_tempDir, "ascii.stl");
            File.WriteAllText(asciiStlPath, "solid demo\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid demo\n");

            string binStlPath = Path.Combine(_tempDir, "bin.stl");
            byte[] binStl = new byte[134];
            binStl[80] = 1;
            File.WriteAllBytes(binStlPath, binStl);

            string swPath = Path.Combine(_tempDir, "housing.sldprt");
            byte[] swGen2 = new byte[128];
            swGen2[7] = 0x04;
            swGen2[32] = 0x14; swGen2[33] = 0x00; swGen2[34] = 0x06; swGen2[35] = 0x00; swGen2[36] = 0x08; swGen2[37] = 0x00;
            File.WriteAllBytes(swPath, swGen2);

            string brepPath = Path.Combine(_tempDir, "shape.brep");
            File.WriteAllText(brepPath, "DBRep_DrawableShape\nCASCADE Topology V1\n");

            string igesPath = Path.Combine(_tempDir, "model.iges");
            string igesLine = "IGES Start Section".PadRight(72) + "S      1\r\n";
            File.WriteAllText(igesPath, igesLine);

            string threeMfPath = Path.Combine(_tempDir, "part.3mf");
            using (var fs = File.Create(threeMfPath))
            using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
            {
                var entry = zip.CreateEntry("3D/3dmodel.model");
                using (var sw = new StreamWriter(entry.Open(), Encoding.UTF8))
                    sw.Write("<model unit=\"millimeter\"><resources/></model>");
            }

            var cases = new[]
            {
                (Path: stepPath, ExpectedFormat: "STEP"),
                (Path: objPath, ExpectedFormat: "OBJ"),
                (Path: plyPath, ExpectedFormat: "PLY"),
                (Path: gltfPath, ExpectedFormat: "GLTF"),
                (Path: glbPath, ExpectedFormat: "GLB"),
                (Path: asciiStlPath, ExpectedFormat: "STL"),
                (Path: binStlPath, ExpectedFormat: "STL"),
                (Path: swPath, ExpectedFormat: "SLDPRT"),
                (Path: brepPath, ExpectedFormat: "BREP"),
                (Path: igesPath, ExpectedFormat: "IGES"),
                (Path: threeMfPath, ExpectedFormat: "3MF")
            };

            foreach (var tc in cases)
            {
                int validateOpens = 0;
                int metadataOpens = 0;

                try
                {
                    StepMetadataParser.FileOpenObserver = _ => validateOpens++;
                    bool valid = StepMetadataParser.IsValidCadFile(tc.Path);
                    Assert.True(valid, $"Expected IsValidCadFile=true for {tc.Path}");
                    Assert.Equal(1, validateOpens);

                    StepMetadataParser.FileOpenObserver = _ => metadataOpens++;
                    var meta = StepMetadataParser.ExtractMetadata(tc.Path);
                    Assert.Equal(tc.ExpectedFormat, meta.Format);
                    Assert.Equal(1, metadataOpens);
                }
                finally
                {
                    StepMetadataParser.FileOpenObserver = null;
                }
            }
        }

        [Fact]
        public void StepMetadataParser_UnknownExtension_FallsBackToSequentialProbing()
        {
            string unknownExtObj = Path.Combine(_tempDir, "renamed_mesh.cadunknown");
            File.WriteAllText(unknownExtObj, "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");

            int opens = 0;
            try
            {
                StepMetadataParser.FileOpenObserver = _ => opens++;
                Assert.True(StepMetadataParser.IsValidCadFile(unknownExtObj));
                Assert.True(opens > 1, "Unknown extension must fall back to sequential magic probing.");

                var meta = StepMetadataParser.ExtractMetadata(unknownExtObj);
                Assert.Equal("OBJ", meta.Format);
            }
            finally
            {
                StepMetadataParser.FileOpenObserver = null;
            }
        }

        #endregion

        #region 2. Token-Isolated Streaming, CORS Narrowing & Static Caching (WebViewEnvironmentManager)

        [Fact]
        public void TokenStreamIsolation_RapidFileSwitches_ResolveExactFileWithoutCrossContamination()
        {
            var tokenMap = new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string fileA = Path.Combine(_tempDir, "partA.step");
            string fileB = Path.Combine(_tempDir, "partB.stl");
            string fileC = Path.Combine(_tempDir, "partC.sldprt");

            string tokenA = Guid.NewGuid().ToString("N");
            string tokenB = Guid.NewGuid().ToString("N");
            string tokenC = Guid.NewGuid().ToString("N");

            tokenMap[tokenA] = fileA;
            tokenMap[tokenB] = fileB;
            tokenMap[tokenC] = fileC;

            Assert.True(WebViewEnvironmentManager.TryResolveStreamTokenPath(tokenMap, $"https://cad-stream.local/cad-file?id={tokenA}", out string resolvedA));
            Assert.True(WebViewEnvironmentManager.TryResolveStreamTokenPath(tokenMap, $"https://cad-stream.local/cad-file?id={tokenB}", out string resolvedB));
            Assert.True(WebViewEnvironmentManager.TryResolveStreamTokenPath(tokenMap, $"https://cad-stream.local/cad-file?id={tokenC}", out string resolvedC));

            Assert.Equal(fileA, resolvedA);
            Assert.Equal(fileB, resolvedB);
            Assert.Equal(fileC, resolvedC);

            // Missing or unknown token must fail closed (never stream stale mutable file)
            Assert.False(WebViewEnvironmentManager.TryResolveStreamTokenPath(tokenMap, "https://cad-stream.local/cad-file", out _));
            Assert.False(WebViewEnvironmentManager.TryResolveStreamTokenPath(tokenMap, "https://cad-stream.local/cad-file?id=nonexistent", out _));
        }

        [Fact]
        public void CorsAndCachingHeaders_NarrowOriginToViewerAndCacheStaticAssetsOnly()
        {
            string staticHeaders = WebViewEnvironmentManager.BuildStaticAssetHeaders("application/wasm");
            string dynamicHeaders = WebViewEnvironmentManager.BuildDynamicStreamHeaders();
            string preflightHeaders = WebViewEnvironmentManager.BuildCorsPreflightHeaders();
            string errorHeaders = WebViewEnvironmentManager.BuildErrorHeaders();

            foreach (string h in new[] { staticHeaders, dynamicHeaders, preflightHeaders, errorHeaders })
            {
                Assert.Contains("Access-Control-Allow-Origin: https://step-viewer.local", h);
                Assert.DoesNotContain("Access-Control-Allow-Origin: *", h);
            }

            Assert.Contains("Cache-Control: public, max-age=31536000, immutable", staticHeaders);
            Assert.Contains("Cache-Control: no-store", dynamicHeaders);
            Assert.Contains("Cache-Control: no-store", errorHeaders);
        }

        [Fact]
        public void TryResolveAssetFilePath_RemovesGetFileNameFallbackAndBlocksTraversal()
        {
            string assetsDir = Path.Combine(_tempDir, "Assets");
            string jsDir = Path.Combine(assetsDir, "js");
            Directory.CreateDirectory(jsDir);

            string viewerHtml = Path.Combine(assetsDir, "viewer.html");
            string appJs = Path.Combine(jsDir, "viewerApp.js");
            string outsideSecret = Path.Combine(_tempDir, "secret.txt");
            File.WriteAllText(viewerHtml, "<html></html>");
            File.WriteAllText(appJs, "// app");
            File.WriteAllText(outsideSecret, "secret");

            // Valid direct and nested assets resolve accurately
            Assert.True(WebViewEnvironmentManager.TryResolveAssetFilePath(assetsDir, "https://step-viewer.local/viewer.html", out string resolvedHtml));
            Assert.Equal(Path.GetFullPath(viewerHtml), resolvedHtml);

            Assert.True(WebViewEnvironmentManager.TryResolveAssetFilePath(assetsDir, "https://step-viewer.local/js/viewerApp.js", out string resolvedJs));
            Assert.Equal(Path.GetFullPath(appJs), resolvedJs);

            // Broken nested path must NOT fall back to root viewer.html via Path.GetFileName
            Assert.False(WebViewEnvironmentManager.TryResolveAssetFilePath(assetsDir, "https://step-viewer.local/broken/dir/viewer.html", out _));

            // Traversal outside assetsDir must be blocked
            Assert.False(WebViewEnvironmentManager.TryResolveAssetFilePath(assetsDir, "https://step-viewer.local/../secret.txt", out _));
            Assert.False(WebViewEnvironmentManager.TryResolveAssetFilePath(assetsDir, "https://step-viewer.local/%2e%2e/secret.txt", out _));
        }

        [Fact]
        public void CleanupOrphanedProfiles_DeletesDeadProcessFoldersAndPreservesCurrentPid()
        {
            string profilesRoot = Path.Combine(_tempDir, "WebView2_Profiles");
            int currentPid = System.Diagnostics.Process.GetCurrentProcess().Id;
            string currentDir = Path.Combine(profilesRoot, $"pid_{currentPid}");
            string deadDir = Path.Combine(profilesRoot, "pid_999999");

            Directory.CreateDirectory(currentDir);
            Directory.CreateDirectory(deadDir);
            File.WriteAllText(Path.Combine(deadDir, "stale.tmp"), "old");

            WebViewEnvironmentManager.CleanupOrphanedProfiles(profilesRoot, currentPid);

            Assert.True(Directory.Exists(currentDir), "Active process profile directory must be preserved.");
            Assert.False(Directory.Exists(deadDir), "Orphaned dead-process profile directory must be cleaned up.");
        }

        #endregion

        #region 3. Release targetPath Rejection & Capture Studio Format Validation (SnapshotExportService)

        [Fact]
        public void SnapshotExportService_ReleasePolicy_RejectsDirectTargetPathWrites()
        {
            string snapTarget = Path.Combine(_tempDir, "should_not_write.png");
            string modelTarget = Path.Combine(_tempDir, "should_not_write.stl");

            byte[] validPng = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01 };
            byte[] validStl = new byte[134];
            validStl[80] = 1;

            bool? previousOverride = SnapshotExportService.AllowDirectTargetPathOverrideForTests;
            try
            {
                // Simulate Release configuration policy (direct JS targetPath disabled)
                SnapshotExportService.AllowDirectTargetPathOverrideForTests = false;

                var snap = new SaveSnapshotMessage
                {
                    Data = "data:image/png;base64," + Convert.ToBase64String(validPng),
                    DefaultName = "out.png",
                    TargetPath = snapTarget
                };
                Assert.False(SnapshotExportService.HandleSaveSnapshot(snap));
                Assert.False(File.Exists(snapTarget), "Snapshot must NOT be silently written when Release policy disables targetPath.");

                var export = new ExportModelMessage
                {
                    Format = "stl",
                    Data = Convert.ToBase64String(validStl),
                    DefaultName = "out.stl",
                    TargetPath = modelTarget
                };
                Assert.False(SnapshotExportService.HandleExportModel(export));
                Assert.False(File.Exists(modelTarget), "Model export must NOT be silently written when Release policy disables targetPath.");
            }
            finally
            {
                SnapshotExportService.AllowDirectTargetPathOverrideForTests = previousOverride;
            }
        }

        [Fact]
        public void SnapshotExportService_ValidatesAllCaptureStudioFormats_PngWebpJpegSvgPdf()
        {
            byte[] png = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00 };
            byte[] webp = { 0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20 };
            byte[] fakeRiffAvi = { 0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20 };
            byte[] jpeg = { 0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10 };
            byte[] pdf = Encoding.ASCII.GetBytes("%PDF-1.7\n%");
            byte[] svg = Encoding.UTF8.GetBytes("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
            byte[] svgWithNull = { (byte)'<', (byte)'s', (byte)'v', (byte)'g', 0x00, (byte)'>' };

            Assert.Equal("png", SnapshotExportService.DetectSnapshotFormat(png));
            Assert.Equal("webp", SnapshotExportService.DetectSnapshotFormat(webp));
            Assert.Equal("jpeg", SnapshotExportService.DetectSnapshotFormat(jpeg));
            Assert.Equal("pdf", SnapshotExportService.DetectSnapshotFormat(pdf));
            Assert.Equal("svg", SnapshotExportService.DetectSnapshotFormat(svg));

            Assert.Null(SnapshotExportService.DetectSnapshotFormat(fakeRiffAvi));
            Assert.Null(SnapshotExportService.DetectSnapshotFormat(svgWithNull));

            Assert.True(SnapshotExportService.IsValidImageHeader(webp));
            Assert.True(SnapshotExportService.IsValidImageHeader(pdf));
            Assert.False(SnapshotExportService.IsValidImageHeader(fakeRiffAvi));

            Assert.True(SnapshotExportService.IsValidSnapshotTargetPath(@"C:\exports\studio_shot.webp"));
            Assert.True(SnapshotExportService.IsValidSnapshotTargetPath(@"C:\exports\blueprint.pdf"));
            Assert.False(SnapshotExportService.IsValidSnapshotTargetPath(@"C:\exports\payload.exe.webp"));
        }

        [Fact]
        public void TryPrepareTextFilePayload_AcceptsBomCsvFilenamesWithSpacesUnicodeAndHyphens()
        {
            var msg = new SaveFileMessage
            {
                FileName = "Gearbox Assembly - Rev 2 αβγ_BOM.csv",
                Data = "Index,Name,Count\r\n1,Housing,1",
                Encoding = "utf8",
                MimeType = "text/csv;charset=utf-8"
            };

            bool ok = SnapshotExportService.TryPrepareTextFilePayload(
                msg,
                out string safeDefaultName,
                out string ext,
                out byte[] payloadBytes,
                out string error);

            Assert.True(ok, $"Expected CSV BOM payload with spaces/unicode/hyphens to succeed, got error: {error}");
            Assert.Equal(".csv", ext);
            Assert.Equal("Gearbox Assembly - Rev 2 αβγ_BOM.csv", safeDefaultName);
            Assert.Equal("Index,Name,Count\r\n1,Housing,1", Encoding.UTF8.GetString(payloadBytes));
        }

        [Fact]
        public void ShowSaveDialogSafe_ChecksOwnerLoadedVisible_ClearsRestoresTopmost_AndMarshalsToDispatcher()
        {
            Exception threadEx = null;
            var staThread = new Thread(() =>
            {
                Window loadedWin = null;
                try
                {
                    var sfd = new Microsoft.Win32.SaveFileDialog { FileName = "test.csv" };

                    // 1. Unloaded / invisible owner -> falls back to null owner (no InvalidOperationException)
                    var unloadedWin = new Window { Topmost = true };
                    Assert.False(SnapshotExportService.CanUseDialogOwnerWindow(unloadedWin));
                    bool topmostInsideUnloaded = true;
                    Window receivedOwnerUnloaded = unloadedWin;
                    bool? res1 = SnapshotExportService.ShowSaveDialogSafeCore(sfd, unloadedWin, owner =>
                    {
                        receivedOwnerUnloaded = owner;
                        topmostInsideUnloaded = unloadedWin.Topmost;
                        return false;
                    });
                    Assert.False(res1);
                    Assert.Null(receivedOwnerUnloaded);
                    Assert.False(topmostInsideUnloaded);
                    Assert.True(unloadedWin.Topmost, "Topmost must be restored after dialog returns");

                    // 2. Loaded & visible owner -> passes owner, clears Topmost, restores Topmost even on exception
                    loadedWin = new Window
                    {
                        WindowStartupLocation = WindowStartupLocation.Manual,
                        Left = -32000,
                        Top = -32000,
                        Width = 1,
                        Height = 1,
                        ShowInTaskbar = false,
                        ShowActivated = false,
                        WindowStyle = WindowStyle.None,
                        Topmost = true
                    };
                    loadedWin.Show();
                    Assert.True(SnapshotExportService.CanUseDialogOwnerWindow(loadedWin));

                    bool topmostInsideVisible = true;
                    Window receivedOwnerVisible = null;
                    Assert.Throws<InvalidOperationException>(() =>
                        SnapshotExportService.ShowSaveDialogSafeCore(sfd, loadedWin, owner =>
                        {
                            receivedOwnerVisible = owner;
                            topmostInsideVisible = loadedWin.Topmost;
                            throw new InvalidOperationException("Simulated dialog error");
                        }));
                    Assert.Same(loadedWin, receivedOwnerVisible);
                    Assert.False(topmostInsideVisible, "Topmost must be cleared while SaveFileDialog is open");
                    Assert.True(loadedWin.Topmost, "Topmost must be restored in finally even if dialog throws");

                    // 3. Background MTA thread call marshals cleanly onto ownerWindow.Dispatcher
                    var frame = new DispatcherFrame();
                    bool invokedOnDispatcherThread = false;
                    bool? bgResult = null;
                    Exception bgEx = null;
                    _ = Task.Run(() =>
                    {
                        try
                        {
                            bgResult = SnapshotExportService.ShowSaveDialogSafeCore(sfd, loadedWin, owner =>
                            {
                                invokedOnDispatcherThread = loadedWin.Dispatcher.CheckAccess();
                                return true;
                            });
                        }
                        catch (Exception ex)
                        {
                            bgEx = ex;
                        }
                        finally
                        {
                            loadedWin.Dispatcher.BeginInvoke(new Action(() => frame.Continue = false));
                        }
                    });
                    Dispatcher.PushFrame(frame);

                    Assert.Null(bgEx);
                    Assert.True(bgResult);
                    Assert.True(invokedOnDispatcherThread, "ShowSaveDialogSafe must execute on the WPF Dispatcher UI thread");
                }
                catch (Exception ex)
                {
                    threadEx = ex;
                }
                finally
                {
                    if (loadedWin != null)
                    {
                        try { loadedWin.Close(); } catch { }
                    }
                    Dispatcher.CurrentDispatcher.InvokeShutdown();
                }
            });
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();
            staThread.Join();

            Assert.Null(threadEx);
        }

        [Fact]
        public void HandleCopySnapshotAsync_TransparentPngCopiesWithoutComException_AndWebpRejectedGracefully()
        {
            // Valid 1x1 transparent RGBA PNG
            const string transparentPngDataUrl =
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
            const string webpDataUrl =
                "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

            Exception threadEx = null;
            bool pngOk = false;
            bool webpOk = true;
            var staThread = new Thread(() =>
            {
                try
                {
                    pngOk = SnapshotExportService.HandleCopySnapshotAsync(
                        new CopySnapshotMessage { Data = transparentPngDataUrl, RequestId = "clip-png" },
                        null).GetAwaiter().GetResult();
                    webpOk = SnapshotExportService.HandleCopySnapshotAsync(
                        new CopySnapshotMessage { Data = webpDataUrl, RequestId = "clip-webp" },
                        null).GetAwaiter().GetResult();
                }
                catch (Exception ex)
                {
                    threadEx = ex;
                }
            });
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();
            staThread.Join();

            Assert.Null(threadEx);
            Assert.True(pngOk, "Transparent PNG must copy cleanly to Windows Clipboard without COMException");
            Assert.False(webpOk, "Raw WebP bytes must be gracefully rejected without COMException");

            string snapshotServiceCode = File.ReadAllText(LocateRepositoryFile("SnapshotExportService.cs"));
            Assert.Contains("ShowSaveDialogSafe(", snapshotServiceCode);
            string controlCode = File.ReadAllText(LocateRepositoryFile("StepViewerControl.xaml.cs"));
            Assert.Contains("DispatchHostExportTask(", controlCode);
        }

        #endregion

        #region 4. PluginUpdateService Hardening & Singleton

        [Fact]
        public void PluginUpdateService_SingletonAndPowerShellHardening()
        {
            Assert.Same(PluginUpdateService.Instance, PluginUpdateService.Instance);

            string hostilePath = @"C:\Users\Dev$Admin\QuickLook ""Portable""\sub`dir\pkg.qlplugin";
            string escaped = PluginUpdateService.EscapePowerShellArgument(hostilePath);
            Assert.Contains("`$Admin", escaped);
            Assert.Contains("`\"Portable`\"", escaped);
            Assert.Contains("sub``dir", escaped);

            string args = PluginUpdateService.BuildUpdaterProcessArguments(
                @"C:\Temp\update$1.ps1",
                hostilePath,
                @"C:\Portable$Dir\Plugin",
                @"C:\Portable$Dir\QuickLook.exe");
            Assert.Contains("-NoProfile", args);
            Assert.Contains("-quickLookExePath", args);
            Assert.Contains("`$1.ps1", args);
            Assert.Contains("`$Dir", args);

            string script = PluginUpdateService.GenerateUpdaterScript();
            Assert.Contains("Wait-Process", script);
            Assert.Contains("MainModule.FileName", script);
            Assert.Contains("$maxRetries", script);
            Assert.Contains("-LiteralPath", script);
            Assert.DoesNotContain("Start-Sleep -Milliseconds 1200", script);

            // Guarded IPC post must safely no-op when WebView is disposed
            bool dispatcherInvoked = false;
            PluginUpdateService.PostUpdateMessageGuarded(
                () => null,
                () => true,
                _ => dispatcherInvoked = true,
                UpdateProgressMessage.Create(50, 500, 1000));
            Assert.False(dispatcherInvoked, "Progress callbacks must not dispatch when WebView2 is disposed.");
        }

        #endregion

        #region 5. QuickLook Keyboard Hook, Version Injection & Zero-Slop Source Audit

        [Theory]
        [InlineData(StepViewerControl.VkSpace, CoreWebView2KeyEventKind.KeyDown, false, false, true, Key.Space)]
        [InlineData(StepViewerControl.VkUp, CoreWebView2KeyEventKind.KeyDown, false, false, true, Key.Up)]
        [InlineData(StepViewerControl.VkDown, CoreWebView2KeyEventKind.KeyDown, false, false, true, Key.Down)]
        [InlineData(StepViewerControl.VkLeft, CoreWebView2KeyEventKind.KeyDown, false, false, true, Key.Left)]
        [InlineData(StepViewerControl.VkRight, CoreWebView2KeyEventKind.KeyDown, false, false, true, Key.Right)]
        // Hierarchical Escape (Q3): VkEscape is NOT swallowed natively so JS dismisses overlays first and posts REQUEST_CLOSE_PREVIEW
        [InlineData(StepViewerControl.VkEscape, CoreWebView2KeyEventKind.KeyDown, false, false, false, Key.None)]
        // Do NOT forward when focus is inside an HTML input/textarea
        [InlineData(StepViewerControl.VkSpace, CoreWebView2KeyEventKind.KeyDown, true, false, false, Key.None)]
        [InlineData(StepViewerControl.VkLeft, CoreWebView2KeyEventKind.KeyDown, true, false, false, Key.None)]
        [InlineData(StepViewerControl.VkEscape, CoreWebView2KeyEventKind.KeyDown, true, false, false, Key.None)]
        // Do NOT forward KeyUp or already-handled events or unrelated keys
        [InlineData(StepViewerControl.VkSpace, CoreWebView2KeyEventKind.KeyUp, false, false, false, Key.None)]
        [InlineData(StepViewerControl.VkEscape, CoreWebView2KeyEventKind.KeyDown, false, true, false, Key.None)]
        [InlineData(0x52u /* 'R' */, CoreWebView2KeyEventKind.KeyDown, false, false, false, Key.None)]
        public void AcceleratorKeyForwarding_EnforcesQuickLookKeysAndRespectsInputFocus(
            uint vk,
            CoreWebView2KeyEventKind kind,
            bool isInputFocused,
            bool alreadyHandled,
            bool expectedForward,
            Key expectedWpfKey)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(vk, kind, isInputFocused, alreadyHandled, out Key wpfKey);
            Assert.Equal(expectedForward, forwarded);
            Assert.Equal(expectedWpfKey, wpfKey);
        }

        [Fact]
        public void ResolveAppVersion_MatchesMetadataConfigVersion()
        {
            string configPath = LocateRepositoryFile("QuickLook.Plugin.Metadata.config");
            Assert.True(File.Exists(configPath), "QuickLook.Plugin.Metadata.config must exist.");
            string expectedRaw = System.Xml.Linq.XDocument.Load(configPath).Root?.Element("Version")?.Value?.Trim();
            Assert.False(string.IsNullOrEmpty(expectedRaw));
            string expected = expectedRaw.StartsWith("v", StringComparison.OrdinalIgnoreCase) ? "v" + expectedRaw.Substring(1) : "v" + expectedRaw;

            string version = StepViewerControl.ResolveAppVersion();
            Assert.StartsWith("v", version, StringComparison.Ordinal);
            Assert.Equal(expected, version);
        }

        [Fact]
        public void HostSourceAudit_ZeroExecuteScriptAsyncAndZeroThreadSleepInProductionCode()
        {
            string[] hostFiles =
            {
                "Plugin.cs",
                "StepViewerControl.xaml.cs",
                "WebViewEnvironmentManager.cs",
                "StepMetadataParser.cs",
                "SnapshotExportService.cs",
                "PluginUpdateService.cs",
                "IpcContracts.cs"
            };

            foreach (string file in hostFiles)
            {
                string fullPath = LocateRepositoryFile(file);
                Assert.True(File.Exists(fullPath), $"Host file must exist: {file}");
                string content = File.ReadAllText(fullPath);

                Assert.DoesNotContain("ExecuteScriptAsync(", content);
                Assert.DoesNotContain("Thread.Sleep(", content);
                Assert.DoesNotContain("new WebClient(", content);
                Assert.DoesNotContain("ServicePointManager.SecurityProtocol", content);
                Assert.DoesNotContain("TODO", content);
            }
        }

        #endregion

        #region 6. Plugin WebView2 Pooling & IsBusy Contract

        [Fact]
        public void Plugin_ViewReusesSingleWarmStepViewerControl_AndKeepsIsBusyUntilModelReady()
        {
            string stepFile1 = Path.Combine(_tempDir, "model1.step");
            string stepFile2 = Path.Combine(_tempDir, "model2.step");
            File.WriteAllText(stepFile1, "ISO-10303-21;\nHEADER;\nFILE_NAME('model1.step','',(''),(''),'','CAD','');\nFILE_SCHEMA(('AP242'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");
            File.WriteAllText(stepFile2, "ISO-10303-21;\nHEADER;\nFILE_NAME('model2.step','',(''),(''),'','CAD','');\nFILE_SCHEMA(('AP242'));\nENDSEC;\nDATA;\nEND-ISO-10303-21;\n");

            Exception threadEx = null;
            var staThread = new Thread(() =>
            {
                try
                {
                    Plugin.DisposePooledViewer();

                    var plugin = new Plugin();
                    var ctx1 = new ContextObject();
                    plugin.View(stepFile1, ctx1);

                    var viewer1 = Assert.IsType<StepViewerControl>(ctx1.ViewerContent);
                    Assert.True(ctx1.IsBusy, "context.IsBusy must start true.");

                    // Simulate VIEWPORT_READY firing: context.IsBusy MUST remain true!
                    var readyEvent = typeof(StepViewerControl).GetField("OnReady", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                    var readyDelegate = readyEvent?.GetValue(viewer1) as EventHandler;
                    readyDelegate?.Invoke(viewer1, EventArgs.Empty);
                    Assert.True(ctx1.IsBusy, "context.IsBusy must NOT clear on VIEWPORT_READY.");

                    // Simulate MODEL_READY (OnModelLoaded): context.IsBusy clears to false
                    var loadedField = typeof(StepViewerControl).GetField("OnModelLoaded", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                    var loadedDelegate = loadedField?.GetValue(viewer1) as EventHandler;
                    loadedDelegate?.Invoke(viewer1, EventArgs.Empty);
                    Assert.False(ctx1.IsBusy, "context.IsBusy must clear on MODEL_READY/OnModelLoaded.");

                    // Cleanup keeps pooled viewer alive for instant next preview
                    plugin.Cleanup();
                    Assert.False(viewer1.IsDisposed, "Cleanup must keep pooled StepViewerControl warm.");

                    // Second file reuses the exact same StepViewerControl instance
                    var ctx2 = new ContextObject();
                    plugin.View(stepFile2, ctx2);
                    var viewer2 = Assert.IsType<StepViewerControl>(ctx2.ViewerContent);
                    Assert.Same(viewer1, viewer2);
                    Assert.True(ctx2.IsBusy);

                    // Simulate LOAD_ERROR (OnModelError): context.IsBusy clears to false
                    var errorField = typeof(StepViewerControl).GetField("OnModelError", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                    var errorDelegate = errorField?.GetValue(viewer2) as EventHandler<string>;
                    errorDelegate?.Invoke(viewer2, "Simulated load error");
                    Assert.False(ctx2.IsBusy, "context.IsBusy must clear on LOAD_ERROR/OnModelError.");

                    // Shutdown disposes the pooled viewer cleanly
                    Plugin.DisposePooledViewer();
                    Assert.True(viewer1.IsDisposed, "DisposePooledViewer must permanently dispose the pooled control.");
                }
                catch (Exception ex)
                {
                    threadEx = ex;
                }
                finally
                {
                    Plugin.DisposePooledViewer();
                }
            });
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();
            staThread.Join();

            Assert.Null(threadEx);
        }

        #endregion
    }
}
