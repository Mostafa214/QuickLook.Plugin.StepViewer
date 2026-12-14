using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Xunit;

namespace QuickLook.Plugin.StepViewer.Tests
{
    /// <summary>
    /// Wave 5 (T14) C# .NET 4.8 host upgrade tests covering multi-format SAVE_FILE
    /// (.dxf, .zip, .webm, .pdf, .svg, .csv, .tsv, .png, .jpg, .webp, .stl, .obj, .glb),
    /// remembered export directory persistence, FILE_SAVED IPC, hardened shell commands
    /// (OPEN_SAVED_FOLDER, REVEAL_CURRENT_FILE, OPEN_IN_DEFAULT_APP), adversarial path/extension
    /// security rejections, and fast SolidWorks PreviewPNG extraction for the guardrail overlay.
    /// </summary>
    public class Wave45HostUpgradesTests : IDisposable
    {
        private static readonly byte[] ValidPngBytes =
        {
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
            0x89
        };

        private static readonly byte[] ValidJpegBytes = { 0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46 };
        private static readonly byte[] ValidWebpBytes =
        {
            0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
            0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
        };
        private static readonly byte[] ValidZipBytes = { 0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00 };
        private static readonly byte[] ValidWebmBytes = { 0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01 };

        private readonly string _tempDir;

        public Wave45HostUpgradesTests()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "QuickLook_StepViewer_T14_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_tempDir);
        }

        public void Dispose()
        {
            try
            {
                if (Directory.Exists(_tempDir))
                    Directory.Delete(_tempDir, true);
            }
            catch
            {
                // Ignore transient cleanup locks
            }
        }

        #region 1. Multi-Format SAVE_FILE Dialog Filters, Decoding & Size Caps

        [Theory]
        [InlineData(".dxf", "AutoCAD DXF Drawing (*.dxf)|*.dxf", ".dxf")]
        [InlineData(".zip", "ZIP Shot Pack (*.zip)|*.zip", ".zip")]
        [InlineData(".webm", "WebM Turntable Video (*.webm)|*.webm", ".webm")]
        [InlineData(".pdf", "PDF Document (*.pdf)|*.pdf", ".pdf")]
        [InlineData(".svg", "Scalable Vector Graphics (*.svg)|*.svg", ".svg")]
        [InlineData(".csv", "Comma-Separated Values (*.csv)|*.csv", ".csv")]
        [InlineData(".tsv", "Tab-Separated Values (*.tsv)|*.tsv", ".tsv")]
        [InlineData(".png", "PNG Image (*.png)|*.png", ".png")]
        [InlineData(".jpg", "JPEG Image (*.jpg;*.jpeg)|*.jpg;*.jpeg", ".jpg")]
        [InlineData(".webp", "WebP Image (*.webp)|*.webp", ".webp")]
        public void GetLockedSaveFileDialogConfig_ReturnsExactFilterAndExtension(
            string ext,
            string expectedFilter,
            string expectedDefaultExt)
        {
            var cfg = SnapshotExportService.GetLockedSaveFileDialogConfig(ext);
            Assert.Equal(expectedFilter, cfg.Filter);
            Assert.Equal(expectedDefaultExt, cfg.DefaultExt);
        }

        [Fact]
        public void TryPrepareSaveFilePayload_SupportsUtf8AndBase64AcrossAllV45Formats()
        {
            // UTF-8 DXF
            var dxfMsg = new SaveFileMessage
            {
                FileName = "bracket_A4.dxf",
                Encoding = "utf8",
                Data = "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n"
            };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(dxfMsg, out string dxfName, out string dxfExt, out byte[] dxfBytes, out string dxfErr), dxfErr);
            Assert.Equal("bracket_A4.dxf", dxfName);
            Assert.Equal(".dxf", dxfExt);
            Assert.Contains("ENTITIES", Encoding.UTF8.GetString(dxfBytes));

            // UTF-8 TSV & CSV
            var tsvMsg = new SaveFileMessage { FileName = "bom.tsv", Encoding = "utf8", Data = "Part\tQty\nShaft\t2\n" };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(tsvMsg, out _, out string tsvExt, out byte[] tsvBytes, out string tsvErr), tsvErr);
            Assert.Equal(".tsv", tsvExt);
            Assert.Contains("Shaft\t2", Encoding.UTF8.GetString(tsvBytes));

            // Base64 ZIP Shot Pack (data URL)
            var zipMsg = new SaveFileMessage
            {
                FileName = "ClientPack.zip",
                Encoding = "base64",
                MimeType = "application/zip",
                Data = "data:application/zip;base64," + Convert.ToBase64String(ValidZipBytes)
            };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(zipMsg, out string zipName, out string zipExt, out byte[] zipBytes, out string zipErr), zipErr);
            Assert.Equal("ClientPack.zip", zipName);
            Assert.Equal(".zip", zipExt);
            Assert.Equal(ValidZipBytes, zipBytes);

            // Base64 WebM Turntable Video (with codecs mime parameter)
            var webmMsg = new SaveFileMessage
            {
                FileName = "Turntable_360.webm",
                Encoding = "base64",
                MimeType = "video/webm",
                Data = "data:video/webm;codecs=vp9;base64," + Convert.ToBase64String(ValidWebmBytes)
            };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(webmMsg, out string webmName, out string webmExt, out byte[] webmBytes, out string webmErr), webmErr);
            Assert.Equal("Turntable_360.webm", webmName);
            Assert.Equal(".webm", webmExt);
            Assert.Equal(ValidWebmBytes, webmBytes);

            // Base64 PDF, PNG, JPG, WebP, GLB
            var pdfMsg = new SaveFileMessage
            {
                FileName = "drawing.pdf",
                Data = "data:application/pdf;base64," + Convert.ToBase64String(Encoding.ASCII.GetBytes("%PDF-1.4\n%%EOF"))
            };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(pdfMsg, out _, out string pdfExt, out _, out string pdfErr), pdfErr);
            Assert.Equal(".pdf", pdfExt);

            var pngMsg = new SaveFileMessage { FileName = "shot.png", Encoding = "base64", Data = Convert.ToBase64String(ValidPngBytes) };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(pngMsg, out _, out _, out byte[] pngOut, out string pngErr), pngErr);
            Assert.Equal(ValidPngBytes, pngOut);

            var jpgMsg = new SaveFileMessage { FileName = "shot.jpg", Data = "data:image/jpeg;base64," + Convert.ToBase64String(ValidJpegBytes) };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(jpgMsg, out _, out _, out _, out string jpgErr), jpgErr);

            var webpMsg = new SaveFileMessage { FileName = "shot.webp", Data = "data:image/webp;base64," + Convert.ToBase64String(ValidWebpBytes) };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(webpMsg, out _, out _, out _, out string webpErr), webpErr);

            byte[] validGlb = new byte[20];
            validGlb[0] = 0x67; validGlb[1] = 0x6C; validGlb[2] = 0x54; validGlb[3] = 0x46; // "glTF"
            validGlb[4] = 0x02; // version 2
            var glbMsg = new SaveFileMessage { FileName = "part.glb", Encoding = "base64", Data = Convert.ToBase64String(validGlb) };
            Assert.True(SnapshotExportService.TryPrepareSaveFilePayload(glbMsg, out _, out string glbExt, out _, out string glbErr), glbErr);
            Assert.Equal(".glb", glbExt);
        }

        [Fact]
        public void GetMaxSaveFilePayloadBytes_EnforcesFormatSpecificCaps()
        {
            Assert.Equal(128L * 1024 * 1024, SnapshotExportService.GetMaxSaveFilePayloadBytes(".webm"));
            Assert.Equal(64L * 1024 * 1024, SnapshotExportService.GetMaxSaveFilePayloadBytes(".zip"));
            Assert.Equal(64L * 1024 * 1024, SnapshotExportService.GetMaxSaveFilePayloadBytes(".dxf"));
            Assert.Equal(16L * 1024 * 1024, SnapshotExportService.GetMaxSaveFilePayloadBytes(".csv"));
        }

        [Fact]
        public void RecordSuccessfulExport_PersistsLastExportDirectoryAndLastSavedExportPath()
        {
            string settingsPath = Path.Combine(_tempDir, "settings", "export_settings.json");
            string exportDir = Path.Combine(_tempDir, "ProjectExports");
            Directory.CreateDirectory(exportDir);
            string savedDxf = Path.Combine(exportDir, "assembly_sheet.dxf");
            File.WriteAllText(savedDxf, "0\nEOF\n");

            using (SnapshotExportService.BeginIsolatedExportStateScopeForTests(settingsPath))
            {
                SnapshotExportService.RecordSuccessfulExport(savedDxf, ".dxf", null, "req-45");

                Assert.Equal(Path.GetFullPath(savedDxf), SnapshotExportService.LastSavedExportPath);
                Assert.Equal(Path.GetFullPath(exportDir), SnapshotExportService.GetLastExportDirectory());
                Assert.True(File.Exists(settingsPath));

                // Clear in-memory cache and confirm reload from persisted settings file
                SnapshotExportService.ClearExportStateForTests();
                Assert.Equal(Path.GetFullPath(exportDir), SnapshotExportService.GetLastExportDirectory());
            }
        }

        #endregion

        #region 2. Adversarial Security Tests (Shell Integration & Dangerous Payloads)

        [Theory]
        [InlineData("payload.exe", "TVqQAAMAAAA=")]
        [InlineData("run.bat", "echo pwned")]
        [InlineData("script.ps1", "Write-Host pwned")]
        [InlineData("cmd.cmd", "dir")]
        [InlineData("hook.js", "alert(1)")]
        [InlineData("..\\evil.exe", "MZ")]
        [InlineData("..\\..\\escape.dxf", "0\nEOF")]
        [InlineData("evil.exe.dxf", "0\nEOF")]
        [InlineData("CON.dxf", "0\nEOF")]
        [InlineData("NUL.zip", "UEsDBBQAAAA=")]
        public void TryPrepareSaveFilePayload_RejectsDangerousExtensionsAndTraversal(string fileName, string data)
        {
            var msg = new SaveFileMessage { FileName = fileName, Data = data };
            bool ok = SnapshotExportService.TryPrepareSaveFilePayload(msg, out _, out _, out _, out _);
            Assert.False(ok, $"Expected SAVE_FILE to reject dangerous target '{fileName}'.");
        }

        [Fact]
        public void TryPrepareSaveFilePayload_RejectsSpoofedZipWebmAndBinaryUtf8()
        {
            // Fake ZIP containing HTML
            var spoofZip = new SaveFileMessage
            {
                FileName = "fake.zip",
                Encoding = "base64",
                Data = Convert.ToBase64String(Encoding.UTF8.GetBytes("<html>not a zip</html>"))
            };
            Assert.False(SnapshotExportService.TryPrepareSaveFilePayload(spoofZip, out _, out _, out _, out _));

            // Fake WebM missing EBML header
            var spoofWebm = new SaveFileMessage
            {
                FileName = "fake.webm",
                Encoding = "base64",
                Data = Convert.ToBase64String(Encoding.ASCII.GetBytes("MZ_NOT_WEBM"))
            };
            Assert.False(SnapshotExportService.TryPrepareSaveFilePayload(spoofWebm, out _, out _, out _, out _));

            // Binary format claiming utf8 encoding
            var utf8Zip = new SaveFileMessage
            {
                FileName = "archive.zip",
                Encoding = "utf8",
                Data = "PK\u0003\u0004"
            };
            Assert.False(SnapshotExportService.TryPrepareSaveFilePayload(utf8Zip, out _, out _, out _, out _));
        }

        [Theory]
        [InlineData("evil.exe")]
        [InlineData("dropper.bat")]
        [InlineData("script.ps1")]
        [InlineData("launcher.cmd")]
        [InlineData("malicious.js")]
        [InlineData("notes.txt")]
        [InlineData("index.html")]
        public void ShellIntegration_RejectsDangerousAndNonCadExtensions(string fileName)
        {
            string candidate = Path.Combine(_tempDir, fileName);
            File.WriteAllText(candidate, "test");

            Assert.False(StepViewerControl.TryBuildOpenInDefaultAppStartInfo(candidate, out _, out _));
            Assert.False(StepViewerControl.TryBuildRevealCurrentFileStartInfo(candidate, out _, out _));
        }

        [Theory]
        [InlineData("..\\evil.exe")]
        [InlineData(@"C:\Temp\..\Windows\System32\cmd.exe")]
        [InlineData("https://evil.example.com/payload.step")]
        [InlineData("file://evil.example.com/share/part.step")]
        [InlineData("C:\\nonexistent\\missing.step")]
        [InlineData("\"injected.step\"")]
        [InlineData("")]
        [InlineData(null)]
        public void ShellIntegration_RejectsTraversalUrlsQuotesAndMissingPaths(string badPath)
        {
            Assert.False(StepViewerControl.TryBuildOpenInDefaultAppStartInfo(badPath, out _, out _));
            Assert.False(StepViewerControl.TryBuildOpenSavedFolderStartInfo(badPath, out _, out _));
            Assert.False(StepViewerControl.TryBuildRevealCurrentFileStartInfo(badPath, out _, out _));
        }

        [Theory]
        [InlineData("part.step")]
        [InlineData("assembly.sldasm")]
        [InlineData("bracket.sldprt")]
        [InlineData("mesh.stl")]
        public void ShellIntegration_AcceptsValidExistingCadFilesAndSavedExports(string cadFileName)
        {
            string cadPath = Path.Combine(_tempDir, cadFileName);
            File.WriteAllText(cadPath, "ISO-10303-21;");

            Assert.True(StepViewerControl.TryBuildOpenInDefaultAppStartInfo(cadPath, out ProcessStartInfo openPsi, out string openErr), openErr);
            Assert.Equal(Path.GetFullPath(cadPath), openPsi.FileName);
            Assert.True(openPsi.UseShellExecute);

            Assert.True(StepViewerControl.TryBuildRevealCurrentFileStartInfo(cadPath, out ProcessStartInfo revealPsi, out string revealErr), revealErr);
            Assert.Equal("explorer.exe", revealPsi.FileName);
            Assert.Equal($"/select,\"{Path.GetFullPath(cadPath)}\"", revealPsi.Arguments);

            string savedDxf = Path.Combine(_tempDir, "sheet.dxf");
            File.WriteAllText(savedDxf, "0\nEOF\n");
            Assert.True(StepViewerControl.TryBuildOpenSavedFolderStartInfo(savedDxf, out ProcessStartInfo savedPsi, out string savedErr), savedErr);
            Assert.Equal("explorer.exe", savedPsi.FileName);
            Assert.Equal($"/select,\"{Path.GetFullPath(savedDxf)}\"", savedPsi.Arguments);
        }

        #endregion

        #region 3. IPC Contracts Serialization & Deserialization

        [Fact]
        public void IpcMessageParser_ParsesShellAndMultiFormatSaveFileMessages()
        {
            // Untrusted JS path/fileName inside shell commands must NOT expose arbitrary execution paths
            var openSaved = Assert.IsType<OpenSavedFolderMessage>(
                IpcMessageParser.Parse("{\"type\":\"OPEN_SAVED_FOLDER\",\"path\":\"C:\\\\Windows\\\\System32\\\\cmd.exe\",\"requestId\":\"s-1\"}"));
            Assert.Equal("s-1", openSaved.RequestId);

            var reveal = Assert.IsType<RevealCurrentFileMessage>(
                IpcMessageParser.Parse("{\"type\":\"REVEAL_CURRENT_FILE\",\"fileName\":\"..\\\\evil.exe\",\"requestId\":\"r-1\"}"));
            Assert.Equal("r-1", reveal.RequestId);

            var revealLegacy = Assert.IsType<RevealCurrentFileMessage>(
                IpcMessageParser.Parse("{\"type\":\"REVEAL_FILE\",\"action\":\"REVEAL_FILE\"}"));
            Assert.NotNull(revealLegacy);

            var openCad = Assert.IsType<OpenInDefaultAppMessage>(
                IpcMessageParser.Parse("{\"type\":\"OPEN_IN_DEFAULT_APP\",\"path\":\"calc.exe\",\"requestId\":\"o-1\"}"));
            Assert.Equal("o-1", openCad.RequestId);

            var openLegacy = Assert.IsType<OpenInDefaultAppMessage>(
                IpcMessageParser.Parse("{\"type\":\"OPEN_EXTERNAL\",\"action\":\"OPEN_EXTERNAL\"}"));
            Assert.NotNull(openLegacy);

            var dxfSave = Assert.IsType<SaveFileMessage>(
                IpcMessageParser.Parse("{\"type\":\"SAVE_FILE\",\"fileName\":\"sheet.dxf\",\"format\":\"dxf\",\"mimeType\":\"application/dxf\",\"data\":\"0\\nEOF\"}"));
            Assert.Equal("sheet.dxf", dxfSave.FileName);
            Assert.Equal("dxf", dxfSave.Format);

            var zipSave = Assert.IsType<SaveFileMessage>(
                IpcMessageParser.Parse("{\"type\":\"SAVE_FILE\",\"fileName\":\"pack.zip\",\"encoding\":\"base64\",\"format\":\"zip\",\"data\":\"data:application/zip;base64,UEsDBA==\"}"));
            Assert.Equal("base64", zipSave.Encoding);
            Assert.Equal("zip", zipSave.Format);

            var webmSave = Assert.IsType<SaveFileMessage>(
                IpcMessageParser.Parse("{\"type\":\"SAVE_FILE\",\"fileName\":\"spin.webm\",\"encoding\":\"base64\",\"format\":\"webm\",\"data\":\"data:video/webm;base64,GkXfow==\"}"));
            Assert.Equal("webm", webmSave.Format);
        }

        [Fact]
        public void FileSavedMessage_SerializesUnifiedEnvelopeCleanly()
        {
            string json = IpcMessenger.Serialize(FileSavedMessage.Create("part_sheet.dxf", ".dxf", "req-99"));
            using (var doc = JsonDocument.Parse(json))
            {
                Assert.Equal("FILE_SAVED", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("req-99", doc.RootElement.GetProperty("requestId").GetString());
                Assert.Equal("part_sheet.dxf", doc.RootElement.GetProperty("fileName").GetString());
                Assert.Equal("dxf", doc.RootElement.GetProperty("format").GetString());
                Assert.Equal("part_sheet.dxf", doc.RootElement.GetProperty("payload").GetProperty("fileName").GetString());
                Assert.Equal("dxf", doc.RootElement.GetProperty("payload").GetProperty("format").GetString());
            }
        }

        #endregion

        #region 4. SolidWorks Embedded PreviewPNG Extractor & Guardrail XAML

        private static byte[] BuildSyntheticSolidWorks2015File(string blockName, byte[] payloadBytes, int expandedSizeOverride = -1, bool appendAfterPadding = false)
        {
            byte[] header = new byte[64];
            header[4] = 0x00;
            header[5] = 0x00;
            header[6] = 0x00;
            header[7] = 0x04;

            byte[] blockSig = { 0x14, 0x00, 0x06, 0x00, 0x08, 0x00 };
            byte[] encodedName = new byte[blockName.Length];
            for (int i = 0; i < blockName.Length; i++)
            {
                byte b = (byte)blockName[i];
                encodedName[i] = (byte)(((b & 0x0F) << 4) | ((b & 0xF0) >> 4));
            }

            int expandedSize = expandedSizeOverride >= 0 ? expandedSizeOverride : payloadBytes.Length;

            using (var ms = new MemoryStream())
            {
                ms.Write(header, 0, header.Length);
                if (appendAfterPadding)
                {
                    byte[] pad = new byte[128 * 1024];
                    ms.Write(pad, 0, pad.Length);
                }

                ms.Write(blockSig, 0, blockSig.Length);
                WriteUInt32LE(ms, 1); // typeId
                WriteUInt32LE(ms, 0x12345678); // checksum
                WriteUInt32LE(ms, (uint)payloadBytes.Length); // compressed
                WriteUInt32LE(ms, (uint)expandedSize); // expanded
                WriteUInt32LE(ms, (uint)encodedName.Length); // nameLen
                ms.Write(encodedName, 0, encodedName.Length);
                ms.Write(payloadBytes, 0, payloadBytes.Length);
                return ms.ToArray();
            }
        }

        private static byte[] DeflateCompress(byte[] raw)
        {
            using (var ms = new MemoryStream())
            {
                using (var ds = new DeflateStream(ms, CompressionLevel.Fastest, leaveOpen: true))
                {
                    ds.Write(raw, 0, raw.Length);
                }
                return ms.ToArray();
            }
        }

        private static void WriteUInt32LE(Stream s, uint v)
        {
            s.WriteByte((byte)(v & 0xFF));
            s.WriteByte((byte)((v >> 8) & 0xFF));
            s.WriteByte((byte)((v >> 16) & 0xFF));
            s.WriteByte((byte)((v >> 24) & 0xFF));
        }

        private static byte[] BuildSyntheticOle2WithPreviewPng(byte[] previewStreamPayload, bool useMiniStream)
        {
            const int sectorSize = 512;
            const int miniSectorSize = 64;
            const uint endOfChain = 0xFFFFFFFE;
            const uint freeSect = 0xFFFFFFFF;
            const uint fatSectMarker = 0xFFFFFFFD;

            // Sectors layout:
            // Sector 0: FAT
            // Sector 1: Directory (4 entries * 128 = 512 bytes)
            // Sector 2: MiniFAT (if useMiniStream) or PreviewPNG data start
            // Sector 3+: Root MiniStream (if useMiniStream) or extra data
            int dataSectors = useMiniStream
                ? 2 // sector 2 = MiniFAT, sector 3 = Root MiniStream
                : (previewStreamPayload.Length + sectorSize - 1) / sectorSize;
            int totalSectors = 2 + dataSectors;
            byte[] file = new byte[(totalSectors + 1) * sectorSize];

            // Header (512 bytes at offset 0)
            byte[] oleMagic = { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 };
            Buffer.BlockCopy(oleMagic, 0, file, 0, 8);
            WriteUInt16At(file, 0x18, 0x003E); // minor version
            WriteUInt16At(file, 0x1A, 0x0003); // major version 3
            WriteUInt16At(file, 0x1C, 0xFFFE); // little endian
            WriteUInt16At(file, 0x1E, 9);      // sectorShift = 9 (512)
            WriteUInt16At(file, 0x20, 6);      // miniSectorShift = 6 (64)
            WriteUInt32At(file, 0x2C, 1);      // totalFatSectors = 1
            WriteUInt32At(file, 0x30, 1);      // firstDirSector = 1
            WriteUInt32At(file, 0x38, 4096);   // miniStreamCutoff = 4096
            WriteUInt32At(file, 0x3C, useMiniStream ? 2u : freeSect); // firstMiniFatSector
            WriteUInt32At(file, 0x40, useMiniStream ? 1u : 0u);       // numMiniFatSectors
            WriteUInt32At(file, 0x44, freeSect); // firstDifatSector
            WriteUInt32At(file, 0x48, 0);        // numDifatSectors
            for (int i = 0; i < 109; i++)
                WriteUInt32At(file, 0x4C + i * 4, i == 0 ? 0u : freeSect);

            // FAT in Sector 0 (file offset 512)
            int fatOff = sectorSize;
            for (int i = 0; i < 128; i++)
                WriteUInt32At(file, fatOff + i * 4, freeSect);
            WriteUInt32At(file, fatOff + 0 * 4, fatSectMarker);
            WriteUInt32At(file, fatOff + 1 * 4, endOfChain); // Directory
            if (useMiniStream)
            {
                WriteUInt32At(file, fatOff + 2 * 4, endOfChain); // MiniFAT
                WriteUInt32At(file, fatOff + 3 * 4, endOfChain); // Root MiniStream
            }
            else
            {
                for (int s = 0; s < dataSectors; s++)
                {
                    uint next = (s + 1 < dataSectors) ? (uint)(2 + s + 1) : endOfChain;
                    WriteUInt32At(file, fatOff + (2 + s) * 4, next);
                }
            }

            // Directory in Sector 1 (file offset 1024)
            int dirOff = 2 * sectorSize;
            WriteDirEntry(file, dirOff + 0 * 128, "Root Entry", 5, useMiniStream ? 3u : 0u, useMiniStream ? (uint)sectorSize : 0u);
            WriteDirEntry(file, dirOff + 1 * 128, "PreviewPNG", 2, useMiniStream ? 0u : 2u, (uint)previewStreamPayload.Length);

            if (useMiniStream)
            {
                // MiniFAT in Sector 2 (offset 1536)
                int miniFatOff = 3 * sectorSize;
                for (int i = 0; i < 128; i++)
                    WriteUInt32At(file, miniFatOff + i * 4, freeSect);
                int miniCount = (previewStreamPayload.Length + miniSectorSize - 1) / miniSectorSize;
                for (int m = 0; m < miniCount; m++)
                {
                    uint next = (m + 1 < miniCount) ? (uint)(m + 1) : endOfChain;
                    WriteUInt32At(file, miniFatOff + m * 4, next);
                }

                // Root MiniStream in Sector 3 (offset 2048)
                Buffer.BlockCopy(previewStreamPayload, 0, file, 4 * sectorSize, previewStreamPayload.Length);
            }
            else
            {
                Buffer.BlockCopy(previewStreamPayload, 0, file, 3 * sectorSize, previewStreamPayload.Length);
            }

            return file;
        }

        private static void WriteDirEntry(byte[] file, int baseOff, string name, byte objType, uint startSector, uint size)
        {
            byte[] nameBytes = Encoding.Unicode.GetBytes(name + "\0");
            Buffer.BlockCopy(nameBytes, 0, file, baseOff, nameBytes.Length);
            WriteUInt16At(file, baseOff + 0x40, (ushort)nameBytes.Length);
            file[baseOff + 0x42] = objType;
            WriteUInt32At(file, baseOff + 0x74, startSector);
            WriteUInt32At(file, baseOff + 0x78, size);
        }

        private static void WriteUInt16At(byte[] buf, int off, ushort v)
        {
            buf[off] = (byte)(v & 0xFF);
            buf[off + 1] = (byte)((v >> 8) & 0xFF);
        }

        private static void WriteUInt32At(byte[] buf, int off, uint v)
        {
            buf[off] = (byte)(v & 0xFF);
            buf[off + 1] = (byte)((v >> 8) & 0xFF);
            buf[off + 2] = (byte)((v >> 16) & 0xFF);
            buf[off + 3] = (byte)((v >> 24) & 0xFF);
        }

        [Fact]
        public void TryExtractSolidWorksPreviewPng_Extracts2015DeflatedPreviewAndOle2Preview()
        {
            // Gen 2 (2015+) compressed PreviewPNG
            byte[] deflatedPng = DeflateCompress(ValidPngBytes);
            byte[] sw2015Bytes = BuildSyntheticSolidWorks2015File("PreviewPNG", deflatedPng, ValidPngBytes.Length);
            string sw2015Path = Path.Combine(_tempDir, "modern_part.sldprt");
            File.WriteAllBytes(sw2015Path, sw2015Bytes);

            Assert.True(StepMetadataParser.TryExtractSolidWorksPreviewPng(sw2015Path, out byte[] extracted2015));
            Assert.Equal(ValidPngBytes, extracted2015);

            // Gen 2 (2015+) with PreviewPNG after padding (tail region)
            byte[] sw2015TailBytes = BuildSyntheticSolidWorks2015File("PreviewPNG", deflatedPng, ValidPngBytes.Length, appendAfterPadding: true);
            string sw2015TailPath = Path.Combine(_tempDir, "modern_tail.sldasm");
            File.WriteAllBytes(sw2015TailPath, sw2015TailBytes);
            Assert.True(StepMetadataParser.TryExtractSolidWorksPreviewPng(sw2015TailPath, out byte[] extractedTail));
            Assert.Equal(ValidPngBytes, extractedTail);

            // Gen 1 (OLE2 <= 2014) PreviewPNG inside MiniStream
            byte[] oleMiniBytes = BuildSyntheticOle2WithPreviewPng(ValidPngBytes, useMiniStream: true);
            string oleMiniPath = Path.Combine(_tempDir, "legacy_mini.sldprt");
            File.WriteAllBytes(oleMiniPath, oleMiniBytes);
            Assert.True(StepMetadataParser.TryExtractSolidWorksPreviewPng(oleMiniPath, out byte[] extractedOleMini));
            Assert.Equal(ValidPngBytes, extractedOleMini);

            // Gen 1 (OLE2 <= 2014) PreviewPNG inside regular FAT chain
            byte[] bigValidPng = new byte[4500];
            Buffer.BlockCopy(ValidPngBytes, 0, bigValidPng, 0, ValidPngBytes.Length);
            byte[] oleFatBytes = BuildSyntheticOle2WithPreviewPng(bigValidPng, useMiniStream: false);
            string oleFatPath = Path.Combine(_tempDir, "legacy_fat.sldprt");
            File.WriteAllBytes(oleFatPath, oleFatBytes);
            Assert.True(StepMetadataParser.TryExtractSolidWorksPreviewPng(oleFatPath, out byte[] extractedOleFat));
            Assert.Equal(bigValidPng, extractedOleFat);
        }

        [Fact]
        public void TryExtractSolidWorksPreviewPng_RejectsCorruptAndOversizedStreamsSafely()
        {
            // Non-PNG bytes inside PreviewPNG block
            byte[] fakePayload = DeflateCompress(Encoding.ASCII.GetBytes("MZ_NOT_A_PNG_FILE"));
            byte[] corruptSw = BuildSyntheticSolidWorks2015File("PreviewPNG", fakePayload, 17);
            string corruptPath = Path.Combine(_tempDir, "corrupt_preview.sldprt");
            File.WriteAllBytes(corruptPath, corruptSw);
            Assert.False(StepMetadataParser.TryExtractSolidWorksPreviewPng(corruptPath, out byte[] corruptOut));
            Assert.Null(corruptOut);

            // Oversized (> 4 MB) expanded size claim rejected safely
            byte[] oversizedHeaderSw = BuildSyntheticSolidWorks2015File("PreviewPNG", DeflateCompress(ValidPngBytes), (5 * 1024 * 1024));
            string oversizedPath = Path.Combine(_tempDir, "oversized_preview.sldprt");
            File.WriteAllBytes(oversizedPath, oversizedHeaderSw);
            Assert.False(StepMetadataParser.TryExtractSolidWorksPreviewPng(oversizedPath, out byte[] overOut));
            Assert.Null(overOut);

            // Missing file returns false safely
            Assert.False(StepMetadataParser.TryExtractSolidWorksPreviewPng(Path.Combine(_tempDir, "missing.sldprt"), out _));
        }

        [Fact]
        public void StepViewerControlXaml_DeclaresGuardrailPreviewThumbnailElements()
        {
            string xamlPath = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "..", "StepViewerControl.xaml"));
            Assert.True(File.Exists(xamlPath), $"Could not find StepViewerControl.xaml at {xamlPath}");
            string xaml = File.ReadAllText(xamlPath);
            Assert.Contains("x:Name=\"GuardrailPreviewWrap\"", xaml);
            Assert.Contains("x:Name=\"ImgGuardrailPreview\"", xaml);
        }

        #endregion
    }
}
