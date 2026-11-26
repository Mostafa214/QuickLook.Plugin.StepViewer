using System;
using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Xunit;

namespace QuickLook.Plugin.StepViewer.Tests
{
    /// <summary>
    /// Comprehensive Wave 1A host tests covering SAVE_FILE, COPY_TEXT, REQUEST_CLOSE_PREVIEW IPC,
    /// RequestId correlation, persistent WebView2_Profile_v1, ETag/no-cache headers, HTTP Range,
    /// sibling token & extension rules, multi-arch WebView2Loader resolution, Hierarchical Esc,
    /// modifier key gating, SVG & DOS multi-dot hardening, locked SaveFileDialog filters,
    /// pooled viewer ownership guard, and v4.0 Industrial Dark XAML overlays.
    /// </summary>
    public class Wave1AHostCoreTests
    {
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

        #region 1. Typed IPC: SAVE_FILE, COPY_TEXT, REQUEST_CLOSE_PREVIEW & RequestId Correlation

        [Fact]
        public void IpcParser_ParsesSaveFileMessage_EnvelopeAndFlat()
        {
            string envelopeJson = "{\"type\":\"SAVE_FILE\",\"requestId\":\"req-csv-1\",\"payload\":{\"fileName\":\"bom.csv\",\"data\":\"Part,Qty\\nBolt,4\",\"encoding\":\"utf8\",\"mimeType\":\"text/csv\"}}";
            var parsed = IpcMessageParser.Parse(envelopeJson);
            var saveMsg = Assert.IsType<SaveFileMessage>(parsed);

            Assert.Equal("req-csv-1", saveMsg.RequestId);
            Assert.Equal("bom.csv", saveMsg.FileName);
            Assert.Equal("Part,Qty\nBolt,4", saveMsg.Data);
            Assert.Equal("utf8", saveMsg.Encoding);
            Assert.Equal("text/csv", saveMsg.MimeType);
        }

        [Fact]
        public void IpcParser_ParsesCopyTextMessage_AndRequestClosePreview()
        {
            string copyJson = "{\"type\":\"COPY_TEXT\",\"requestId\":\"req-copy-1\",\"payload\":{\"text\":\"42.50 mm\"}}";
            var copyMsg = Assert.IsType<CopyTextMessage>(IpcMessageParser.Parse(copyJson));
            Assert.Equal("req-copy-1", copyMsg.RequestId);
            Assert.Equal("42.50 mm", copyMsg.Text);

            string closeJson = "{\"type\":\"REQUEST_CLOSE_PREVIEW\",\"requestId\":\"req-esc-1\"}";
            var closeMsg = Assert.IsType<RequestClosePreviewMessage>(IpcMessageParser.Parse(closeJson));
            Assert.Equal("req-esc-1", closeMsg.RequestId);
        }

        [Fact]
        public void IpcParser_ExtractsRequestIdFromPayloadForModelReadyAndLoadError()
        {
            var ready = Assert.IsType<ModelLoadedMessage>(
                IpcMessageParser.Parse("{\"type\":\"MODEL_READY\",\"payload\":{\"tokenId\":\"tok-b\",\"meshCount\":3,\"triangles\":120}}"));
            Assert.Equal("tok-b", ready.RequestId);
            Assert.Equal(3, ready.MeshCount);

            var err = Assert.IsType<ModelErrorMessage>(
                IpcMessageParser.Parse("{\"type\":\"LOAD_ERROR\",\"payload\":{\"requestId\":\"tok-a\",\"message\":\"Parse failed\"}}"));
            Assert.Equal("tok-a", err.RequestId);
            Assert.Equal("Parse failed", err.Message);
        }

        [Theory]
        [InlineData("tok-a", "tok-a", true)]
        [InlineData("TOK-A", "tok-a", true)]
        [InlineData("tok-a", "tok-b", false)]
        [InlineData("tok-a", null, false)]
        [InlineData(null, "tok-b", true)]
        [InlineData("", "tok-b", true)]
        public void IsMatchingRequestId_FiltersStaleFileCallbacks(string messageRequestId, string activeTokenId, bool expected)
        {
            Assert.Equal(expected, StepViewerControl.IsMatchingRequestId(messageRequestId, activeTokenId));
        }

        [Fact]
        public void OutboundCommands_SetThemeAndHostLayout_SerializeCleanly()
        {
            string themeJson = IpcMessenger.Serialize(SetThemeCommand.Create("light", "th-1"));
            using (var doc = JsonDocument.Parse(themeJson))
            {
                Assert.Equal("SET_THEME", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("light", doc.RootElement.GetProperty("payload").GetProperty("theme").GetString());
            }

            string layoutJson = IpcMessenger.Serialize(HostLayoutMessage.Create(1280, 720, 1.5, "ly-1"));
            using (var doc = JsonDocument.Parse(layoutJson))
            {
                Assert.Equal("HOST_LAYOUT", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal(1.5, doc.RootElement.GetProperty("payload").GetProperty("dpiScale").GetDouble());
            }
        }

        #endregion

        #region 2. SAVE_FILE Validation, SVG Strict Check, Multi-Dot DOS Names & Base64 Size Cap

        [Theory]
        [InlineData("bom.csv", "Part,Qty\nShaft,2", "utf8", true)]
        [InlineData("notes.txt", "Engineering report", "utf8", true)]
        [InlineData("drawing.svg", "<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", "utf8", true)]
        [InlineData("payload.exe", "MZ", "utf8", false)]
        [InlineData("script.js", "alert(1)", "utf8", false)]
        [InlineData("../escape.csv", "a,b", "utf8", false)]
        [InlineData("sub/escape.csv", "a,b", "utf8", false)]
        [InlineData("CON.foo.csv", "a,b", "utf8", false)]
        [InlineData("NUL.bar.txt", "hello", "utf8", false)]
        [InlineData("evil.exe.csv", "a,b", "utf8", false)]
        [InlineData("fake.svg", "<!DOCTYPE html><html><body>xss</body></html>", "utf8", false)]
        [InlineData("fake2.svg", "<?xml version=\"1.0\"?><root><notSvg/></root>", "utf8", false)]
        public void TryPrepareTextFilePayload_EnforcesWhitelistAndSecurityGuards(
            string fileName,
            string data,
            string encoding,
            bool expectedValid)
        {
            var msg = new SaveFileMessage { FileName = fileName, Data = data, Encoding = encoding };
            bool ok = SnapshotExportService.TryPrepareTextFilePayload(msg, out _, out _, out _, out _);
            Assert.Equal(expectedValid, ok);
        }

        [Fact]
        public void DetectSnapshotFormat_RequiresSvgElement_RejectsHtmlAndArbitraryXml()
        {
            byte[] validSvg = Encoding.UTF8.GetBytes("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"></svg>");
            byte[] validXmlSvg = Encoding.UTF8.GetBytes("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg viewBox=\"0 0 10 10\"></svg>");
            byte[] validDoctypeSvg = Encoding.UTF8.GetBytes("<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd\"><svg></svg>");
            byte[] htmlDoc = Encoding.UTF8.GetBytes("<!DOCTYPE html><html><body>not svg</body></html>");
            byte[] plainXml = Encoding.UTF8.GetBytes("<?xml version=\"1.0\"?><catalog><item>1</item></catalog>");

            Assert.Equal("svg", SnapshotExportService.DetectSnapshotFormat(validSvg));
            Assert.Equal("svg", SnapshotExportService.DetectSnapshotFormat(validXmlSvg));
            Assert.Equal("svg", SnapshotExportService.DetectSnapshotFormat(validDoctypeSvg));
            Assert.Null(SnapshotExportService.DetectSnapshotFormat(htmlDoc));
            Assert.Null(SnapshotExportService.DetectSnapshotFormat(plainXml));
        }

        [Theory]
        [InlineData("CON.png", true)]
        [InlineData("CON.foo.png", true)]
        [InlineData("nul.a.b.csv", true)]
        [InlineData("LPT1.backup.stl", true)]
        [InlineData("COM9 .txt", true)]
        [InlineData("CONSOLE.png", false)]
        [InlineData("part_01.step.png", false)]
        public void IsDosDeviceName_CatchesMultiDotReservedDeviceNames(string fileName, bool expectedReserved)
        {
            Assert.Equal(expectedReserved, SnapshotExportService.IsDosDeviceName(fileName));
        }

        [Fact]
        public void TryValidateSnapshotTargetPath_RejectsMultiDotDosDevicePath()
        {
            Assert.False(SnapshotExportService.TryValidateSnapshotTargetPath(@"C:\temp\CON.foo.png", out _));
            Assert.False(SnapshotExportService.TryValidateModelExportTargetPath(@"C:\temp\PRN.part.stl", out _));
            Assert.StartsWith("CAD_", SnapshotExportService.SanitizeSnapshotDefaultName("CON.foo.png", "png"));
        }

        [Fact]
        public void TryDecodeBase64DataUrl_EnforcesMaxDecodedByteCap()
        {
            string smallPng = "data:image/png;base64," + Convert.ToBase64String(new byte[] { 1, 2, 3, 4 });
            Assert.True(SnapshotExportService.TryDecodeBase64DataUrl(smallPng, 16, out byte[] decoded, out _));
            Assert.Equal(4, decoded.Length);

            // Exceeds cap of 8 bytes -> rejected before allocation
            string overCap = "data:image/png;base64," + Convert.ToBase64String(new byte[32]);
            Assert.False(SnapshotExportService.TryDecodeBase64DataUrl(overCap, 8, out _, out string err));
            Assert.Contains("exceeds maximum", err, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public void SaveFileDialogFilters_AreStrictlyLockedToPayloadFormat()
        {
            var pngCfg = SnapshotExportService.GetLockedSnapshotDialogConfig("png");
            Assert.Equal("PNG Image (*.png)|*.png", pngCfg.Filter);
            Assert.DoesNotContain(".jpg", pngCfg.Filter);

            var webpCfg = SnapshotExportService.GetLockedSnapshotDialogConfig("webp");
            Assert.Equal("WebP Image (*.webp)|*.webp", webpCfg.Filter);
            Assert.DoesNotContain(".png", webpCfg.Filter);

            var stlCfg = SnapshotExportService.GetLockedModelDialogConfig("stl");
            Assert.Equal("Binary STL (*.stl)|*.stl", stlCfg.Filter);
            Assert.DoesNotContain(".obj", stlCfg.Filter);
        }

        #endregion

        #region 3. Persistent WebView2 Profile, ETag/no-cache, HTTP Range, Siblings & Multi-Arch Loader

        [Fact]
        public void PersistentProfilePath_UsesSingleWebView2ProfileV1Folder()
        {
            string profilePath = WebViewEnvironmentManager.GetPersistentProfilePath(@"C:\Users\Test\AppData\Local");
            Assert.EndsWith(Path.Combine("pooi.moe", "QuickLook", "WebView2_Profile_v1"), profilePath);
            Assert.DoesNotContain("pid_", profilePath);
        }

        [Fact]
        public void BuildStaticAssetHeaders_UsesNoCacheAndETagForBundles_AndImmutableForWasm()
        {
            string etag = WebViewEnvironmentManager.ComputeStrongETag(new DateTime(2026, 11, 26, 12, 0, 0, DateTimeKind.Utc), 4096);

            foreach (var pair in new[] { ("text/html; charset=utf-8", ".html"), ("application/javascript; charset=utf-8", ".js"), ("text/css; charset=utf-8", ".css") })
            {
                string headers = WebViewEnvironmentManager.BuildStaticAssetHeaders(pair.Item1, pair.Item2, etag);
                Assert.Contains("Cache-Control: no-cache", headers);
                Assert.DoesNotContain("immutable", headers);
                Assert.Contains($"ETag: {etag}", headers);
                Assert.Contains("X-Content-Type-Options: nosniff", headers);
            }

            string wasmHeaders = WebViewEnvironmentManager.BuildStaticAssetHeaders("application/wasm", ".wasm", etag);
            Assert.Contains("Cache-Control: public, max-age=31536000, immutable", wasmHeaders);
            Assert.Contains("X-Content-Type-Options: nosniff", wasmHeaders);
        }

        [Theory]
        [InlineData("bytes=0-99", 1000, true, 0, 99)]
        [InlineData("bytes=500-", 1000, true, 500, 999)]
        [InlineData("bytes=-100", 1000, true, 900, 999)]
        [InlineData("bytes=0-9999", 1000, true, 0, 999)]
        [InlineData("bytes=1000-1001", 1000, false, 0, -1)]
        [InlineData("bytes=200-100", 1000, false, 0, -1)]
        [InlineData("bytes=0-10,20-30", 1000, false, 0, -1)]
        [InlineData("items=0-10", 1000, false, 0, -1)]
        public void TryParseByteRange_ParsesValidRangesAndRejectsInvalid(
            string rangeHeader,
            long totalLength,
            bool expectedOk,
            long expectedStart,
            long expectedEnd)
        {
            bool ok = WebViewEnvironmentManager.TryParseByteRange(rangeHeader, totalLength, out long start, out long end);
            Assert.Equal(expectedOk, ok);
            if (expectedOk)
            {
                Assert.Equal(expectedStart, start);
                Assert.Equal(expectedEnd, end);
            }
        }

        [Fact]
        public void TryResolveSiblingBaseFilePath_RequiresIdWhenMultipleTokensExist()
        {
            var tokens = new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            tokens["tok1"] = @"C:\cad\dirA\asm1.sldasm";

            // Single active token: missing &id= allowed as fallback
            Assert.True(WebViewEnvironmentManager.TryResolveSiblingBaseFilePath(tokens, "https://cad-stream.local/cad-sibling?name=part.sldprt", "tok1", out string singleResolved));
            Assert.Equal(@"C:\cad\dirA\asm1.sldasm", singleResolved);

            // Add a second token: missing &id= MUST now be rejected
            tokens["tok2"] = @"C:\cad\dirB\asm2.sldasm";
            Assert.False(WebViewEnvironmentManager.TryResolveSiblingBaseFilePath(tokens, "https://cad-stream.local/cad-sibling?name=part.sldprt", "tok2", out _));

            // Explicit &id= resolves accurately even with multiple tokens
            Assert.True(WebViewEnvironmentManager.TryResolveSiblingBaseFilePath(tokens, "https://cad-stream.local/cad-sibling?id=tok1&name=part.sldprt", "tok2", out string explicitResolved));
            Assert.Equal(@"C:\cad\dirA\asm1.sldasm", explicitResolved);
        }

        [Theory]
        [InlineData("material.mtl", true)]
        [InlineData("buffers/mesh.bin", true)]
        [InlineData("textures/albedo.png", true)]
        [InlineData("textures/normal.jpg", true)]
        [InlineData("textures/roughness.webp", true)]
        [InlineData("Bracket.sldprt", true)]
        [InlineData("Sub.SLDASM", true)]
        [InlineData("script.js", false)]
        [InlineData("payload.exe", false)]
        public void TryResolveSiblingCadPath_AllowsMeshAndTextureSiblings(string name, bool expectedAllowed)
        {
            string baseFile = Path.Combine(Path.GetTempPath(), "wave1a_siblings", "model.obj");
            bool ok = WebViewEnvironmentManager.TryResolveSiblingCadPath(baseFile, name, out _);
            Assert.Equal(expectedAllowed, ok);
        }

        [Theory]
        [InlineData(Architecture.X64, "win-x64")]
        [InlineData(Architecture.X86, "win-x86")]
        [InlineData(Architecture.Arm64, "win-arm64")]
        public void ResolveNativeWebView2LoaderPath_MapsAllWindowsArchitectures(Architecture arch, string expectedRid)
        {
            string resolved = WebViewEnvironmentManager.ResolveNativeWebView2LoaderPath(@"C:\Plugin", arch);
            Assert.Equal(Path.Combine(@"C:\Plugin", "runtimes", expectedRid, "native", "WebView2Loader.dll"), resolved);
        }

        #endregion

        #region 4. Hierarchical Escape, Modifier Gating, Pooled Ownership & Industrial Dark XAML

        [Theory]
        [InlineData(StepViewerControl.VkSpace, ModifierKeys.None, true, Key.Space)]
        [InlineData(StepViewerControl.VkLeft, ModifierKeys.None, true, Key.Left)]
        [InlineData(StepViewerControl.VkSpace, ModifierKeys.Control, false, Key.None)]
        [InlineData(StepViewerControl.VkLeft, ModifierKeys.Alt, false, Key.None)]
        [InlineData(StepViewerControl.VkRight, ModifierKeys.Shift, false, Key.None)]
        [InlineData(StepViewerControl.VkEscape, ModifierKeys.None, false, Key.None)]
        public void ShouldForwardAcceleratorKey_RespectsModifiersAndDefersEscapeToJs(
            uint vk,
            ModifierKeys modifiers,
            bool expectedForward,
            Key expectedKey)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(
                vk,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                alreadyHandled: false,
                modifiers: modifiers,
                out Key wpfKey);

            Assert.Equal(expectedForward, forwarded);
            Assert.Equal(expectedKey, wpfKey);
        }

        [Fact]
        public void PluginOwnerGuard_PreventsStaleInstanceFromResettingNewerViewer()
        {
            Assert.True(Plugin.CanOwnerResetPool(ownerToken: 2, currentActiveOwnerToken: 2));
            Assert.False(Plugin.CanOwnerResetPool(ownerToken: 1, currentActiveOwnerToken: 2));
            Assert.False(Plugin.CanOwnerResetPool(ownerToken: 0, currentActiveOwnerToken: 0));
        }

        [Fact]
        public void StepViewerControlXaml_UsesIndustrialDarkPaletteAndVectorIcons()
        {
            string xamlPath = LocateRepositoryFile("StepViewerControl.xaml");
            string xaml = File.ReadAllText(xamlPath);

            Assert.Contains("#111317", xaml);
            Assert.Contains("#EA580C", xaml);
            Assert.Contains("<Path ", xaml);
            Assert.DoesNotContain("#0078D4", xaml);
            Assert.DoesNotContain("#0284C7", xaml);
            Assert.DoesNotContain("⚠", xaml);
            Assert.DoesNotContain("✕", xaml);
        }

        [Fact]
        public void HostLockdownAndCrashRecovery_PresentInWebViewManagerAndControl()
        {
            string managerCode = File.ReadAllText(LocateRepositoryFile("WebViewEnvironmentManager.cs"));
            Assert.Contains("AreBrowserAcceleratorKeysEnabled = false", managerCode);
            Assert.Contains("IsPinchZoomEnabled = false", managerCode);
            Assert.Contains("IsSwipeNavigationEnabled = false", managerCode);
            Assert.Contains("IsGeneralAutofillEnabled = false", managerCode);
            Assert.Contains("IsPasswordAutosaveEnabled = false", managerCode);
            Assert.Contains("IsBuiltInErrorPageEnabled = false", managerCode);
            Assert.Contains("PermissionRequested", managerCode);
            Assert.Contains("DownloadStarting", managerCode);

            string controlCode = File.ReadAllText(LocateRepositoryFile("StepViewerControl.xaml.cs"));
            Assert.Contains("ProcessFailed", controlCode);
            Assert.Contains("OnDpiChanged", controlCode);
        }

        #endregion
    }
}
