using System;
using System.Text.Json;
using Xunit;
using QuickLook.Plugin.StepViewer;

namespace QuickLook.Plugin.StepViewer.Tests
{
    public class IpcContractsTests
    {
        [Fact]
        public void Parse_ViewportReady_ReturnsCorrectType()
        {
            string json = "{\"type\":\"VIEWPORT_READY\",\"requestId\":\"init-1\"}";
            var msg = IpcMessageParser.Parse(json);
            Assert.NotNull(msg);
            Assert.IsType<ViewportReadyMessage>(msg);
            Assert.Equal("VIEWPORT_READY", msg.Type);
            Assert.Equal("init-1", msg.RequestId);
        }

        [Theory]
        [InlineData("{\"type\":\"MODEL_LOADED\"}")]
        [InlineData("{\"type\":\"MODEL_READY\",\"requestId\":\"req-42\",\"payload\":{\"meshCount\":4,\"triangles\":1200,\"elapsedMs\":45.5}}")]
        [InlineData("{\"type\":\"LOADED\",\"meshCount\":2,\"triangles\":500,\"elapsedMs\":12.0}")]
        public void Parse_ModelLoadedVariants_ReturnsCorrectTypeAndMetrics(string json)
        {
            var msg = IpcMessageParser.Parse(json) as ModelLoadedMessage;
            Assert.NotNull(msg);
            if (json.Contains("req-42"))
            {
                Assert.Equal("req-42", msg.RequestId);
                Assert.Equal(4, msg.MeshCount);
                Assert.Equal(1200L, msg.Triangles);
                Assert.Equal(45.5, msg.ElapsedMs);
            }
        }

        [Theory]
        [InlineData("{\"type\":\"MODEL_ERROR\",\"message\":\"Tessellation failed: memory limit\"}", "Tessellation failed: memory limit")]
        [InlineData("{\"type\":\"LOAD_ERROR\",\"requestId\":\"err-9\",\"payload\":{\"message\":\"Corrupt STEP header\"}}", "Corrupt STEP header")]
        [InlineData("{\"type\":\"ERROR\",\"message\":\"Worker crashed\"}", "Worker crashed")]
        public void Parse_ModelErrorVariants_ReturnsMessageWithDetails(string json, string expectedMessage)
        {
            var msg = IpcMessageParser.Parse(json) as ModelErrorMessage;
            Assert.NotNull(msg);
            Assert.Equal(expectedMessage, msg.Message);
        }

        [Theory]
        [InlineData("{\"type\":\"INPUT_FOCUS_STATE\",\"payload\":{\"isFocused\":true}}", true)]
        [InlineData("{\"type\":\"INPUT_FOCUS_STATE\",\"payload\":{\"isFocused\":false}}", false)]
        [InlineData("{\"type\":\"INPUT_FOCUS_STATE\",\"isFocused\":true}", true)]
        [InlineData("{\"type\":\"INPUT_FOCUS_STATE\",\"focused\":true}", true)]
        public void Parse_InputFocusState_ExtractsFocusFlag(string json, bool expectedFocused)
        {
            var msg = IpcMessageParser.Parse(json) as InputFocusStateMessage;
            Assert.NotNull(msg);
            Assert.Equal(expectedFocused, msg.IsFocused);
        }

        [Fact]
        public void Parse_SaveSnapshot_ExtractsFieldsFromFlatAndEnvelopeShapes()
        {
            string flatJson = "{\"type\":\"SAVE_SNAPSHOT\",\"data\":\"data:image/png;base64,iVBORw0KGgo=\",\"defaultName\":\"snap.png\",\"targetPath\":\"C:\\\\out\\\\img.png\"}";
            var flat = IpcMessageParser.Parse(flatJson) as SaveSnapshotMessage;
            Assert.NotNull(flat);
            Assert.Equal("snap.png", flat.DefaultName);
            Assert.Equal(@"C:\out\img.png", flat.TargetPath);

            string envJson = "{\"type\":\"SAVE_SNAPSHOT\",\"requestId\":\"cap-7\",\"payload\":{\"data\":\"data:image/webp;base64,UklGRg==\",\"defaultName\":\"render.webp\",\"format\":\"webp\"}}";
            var env = IpcMessageParser.Parse(envJson) as SaveSnapshotMessage;
            Assert.NotNull(env);
            Assert.Equal("cap-7", env.RequestId);
            Assert.Equal("render.webp", env.DefaultName);
            Assert.Equal("webp", env.Format);
        }

        [Fact]
        public void Parse_StartUpdateDownload_ExtractsUrlAndVersion()
        {
            string json = "{\"type\":\"START_UPDATE_DOWNLOAD\",\"downloadUrl\":\"https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v1.1.0/package.qlplugin\",\"version\":\"v1.1.0\"}";
            var msg = IpcMessageParser.Parse(json) as StartUpdateDownloadMessage;
            Assert.NotNull(msg);
            Assert.Equal("v1.1.0", msg.Version);
            Assert.Contains("v1.1.0/package.qlplugin", msg.DownloadUrl);
        }

        [Theory]
        [InlineData("[1, 2, 3]")]
        [InlineData("\"scalar string\"")]
        [InlineData("12345")]
        [InlineData("true")]
        [InlineData("false")]
        [InlineData("null")]
        [InlineData("")]
        [InlineData("   ")]
        [InlineData(null)]
        public void Parse_NonObjectJson_ReturnsNullOrUnknownWithoutThrowing(string payload)
        {
            var result = IpcMessageParser.Parse(payload);
            Assert.True(result == null || result is UnknownInboundMessage);
        }

        [Fact]
        public void Parse_UnknownType_ReturnsUnknownInboundMessage()
        {
            string json = "{\"type\":\"SOME_FUTURE_TYPE\",\"requestId\":\"r99\",\"custom\":123}";
            var result = IpcMessageParser.Parse(json);
            Assert.NotNull(result);
            var unknown = Assert.IsType<UnknownInboundMessage>(result);
            Assert.Equal("r99", unknown.RequestId);
        }

        [Fact]
        public void OutboundDtos_RoundTripAllTypedPostWebMessageContracts()
        {
            // 1. HOST_TOAST with quotes and newlines safely JSON-escaped
            var toast = HostToastMessage.Create("Saved \"file's name\"\nNewline\r\nDone!", "success", "t-1");
            string toastJson = IpcMessenger.Serialize(toast);
            Assert.DoesNotContain("\r", toastJson);
            Assert.DoesNotContain("\n", toastJson);
            using (var doc = JsonDocument.Parse(toastJson))
            {
                Assert.Equal("HOST_TOAST", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("t-1", doc.RootElement.GetProperty("requestId").GetString());
                Assert.Equal("Saved \"file's name\"\nNewline\r\nDone!", doc.RootElement.GetProperty("payload").GetProperty("message").GetString());
                Assert.Equal("success", doc.RootElement.GetProperty("payload").GetProperty("level").GetString());
            }

            // 2. RESET_SCENE
            string resetJson = IpcMessenger.Serialize(ResetSceneCommand.Create("file_switch", "r-1"));
            using (var doc = JsonDocument.Parse(resetJson))
            {
                Assert.Equal("RESET_SCENE", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("file_switch", doc.RootElement.GetProperty("payload").GetProperty("reason").GetString());
            }

            // 3. APP_VERSION
            string verJson = IpcMessenger.Serialize(AppVersionMessage.Create("v3.0.2", "v-1"));
            using (var doc = JsonDocument.Parse(verJson))
            {
                Assert.Equal("APP_VERSION", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("v3.0.2", doc.RootElement.GetProperty("payload").GetProperty("version").GetString());
            }

            // 4. UPDATE_PROGRESS
            string progJson = IpcMessenger.Serialize(UpdateProgressMessage.Create(64, 6400, 10000, "u-1"));
            using (var doc = JsonDocument.Parse(progJson))
            {
                Assert.Equal("UPDATE_PROGRESS", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal(64, doc.RootElement.GetProperty("payload").GetProperty("percent").GetInt32());
                Assert.Equal(6400L, doc.RootElement.GetProperty("payload").GetProperty("receivedBytes").GetInt64());
                Assert.Equal(10000L, doc.RootElement.GetProperty("payload").GetProperty("totalBytes").GetInt64());
            }

            // 5. UPDATE_READY
            string readyJson = IpcMessenger.Serialize(UpdateReadyMessage.Create("v3.1.0", "u-1"));
            using (var doc = JsonDocument.Parse(readyJson))
            {
                Assert.Equal("UPDATE_READY", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("v3.1.0", doc.RootElement.GetProperty("payload").GetProperty("version").GetString());
            }

            // 6. UPDATE_ERROR
            string errJson = IpcMessenger.Serialize(UpdateErrorMessage.Create("SHA-256 mismatch", "u-1"));
            using (var doc = JsonDocument.Parse(errJson))
            {
                Assert.Equal("UPDATE_ERROR", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("SHA-256 mismatch", doc.RootElement.GetProperty("payload").GetProperty("error").GetString());
            }
        }

        [Fact]
        public void CommandSerialization_LoadModelCommand_ProducesUnifiedAndCompatJson()
        {
            var meta = new StepMetadata { Format = "STEP", Schema = "AP214", OriginatingSystem = "SolidWorks", LengthUnit = "MILLIMETRE", FileSizeBytes = 2048 };
            var cmd = LoadModelCommand.Create("https://cad-stream.local/cad-file?id=abc123", "test.step", "abc123", meta, "req-1");
            string json = IpcMessenger.Serialize(cmd);

            using (var doc = JsonDocument.Parse(json))
            {
                Assert.Equal("LOAD_URL", doc.RootElement.GetProperty("type").GetString());
                Assert.Equal("LOAD_URL", doc.RootElement.GetProperty("action").GetString());
                Assert.Equal("req-1", doc.RootElement.GetProperty("requestId").GetString());
                Assert.Equal("test.step", doc.RootElement.GetProperty("fileName").GetString());
                var payload = doc.RootElement.GetProperty("payload");
                Assert.Equal("https://cad-stream.local/cad-file?id=abc123", payload.GetProperty("url").GetString());
                Assert.Equal("abc123", payload.GetProperty("tokenId").GetString());
                Assert.Equal("AP214", payload.GetProperty("schema").GetString());
            }
        }

        [Fact]
        public void Parse_PngAliasesAndSaveFileDefaultName_ParseCorrectly()
        {
            var savePng = IpcMessageParser.Parse("{\"type\":\"SAVE_PNG\",\"data\":\"data:image/png;base64,AAA\",\"defaultName\":\"view.png\"}") as SaveSnapshotMessage;
            Assert.NotNull(savePng);
            Assert.Equal("view.png", savePng.DefaultName);

            var copyPng = IpcMessageParser.Parse("{\"type\":\"COPY_PNG\",\"data\":\"data:image/png;base64,BBB\"}") as CopySnapshotMessage;
            Assert.NotNull(copyPng);
            Assert.Equal("data:image/png;base64,BBB", copyPng.Data);

            var saveFileRootDefault = IpcMessageParser.Parse("{\"type\":\"SAVE_FILE\",\"defaultName\":\"report.csv\",\"data\":\"a,b\"}") as SaveFileMessage;
            Assert.NotNull(saveFileRootDefault);
            Assert.Equal("report.csv", saveFileRootDefault.FileName);

            var saveFileEmptyName = IpcMessageParser.Parse("{\"type\":\"SAVE_FILE\",\"fileName\":\"\",\"defaultName\":\"fallback.txt\",\"data\":\"hi\"}") as SaveFileMessage;
            Assert.NotNull(saveFileEmptyName);
            Assert.Equal("fallback.txt", saveFileEmptyName.FileName);
        }

        [Fact]
        public void Parse_CopySnapshotClipboard_AndSaveSnapshotFileNameEnvelope_ParseCleanly()
        {
            string flatCopy = "{\"type\":\"COPY_SNAPSHOT_CLIPBOARD\",\"requestId\":\"clip-1\",\"format\":\"png\",\"data\":\"data:image/png;base64,AAA\"}";
            var flatCopyMsg = Assert.IsType<CopySnapshotMessage>(IpcMessageParser.Parse(flatCopy));
            Assert.Equal("clip-1", flatCopyMsg.RequestId);
            Assert.Equal("png", flatCopyMsg.Format);
            Assert.Equal("data:image/png;base64,AAA", flatCopyMsg.Data);

            string envCopy = "{\"type\":\"COPY_SNAPSHOT_CLIPBOARD\",\"payload\":{\"requestId\":\"clip-2\",\"format\":\"png\",\"data\":\"data:image/png;base64,BBB\"}}";
            var envCopyMsg = Assert.IsType<CopySnapshotMessage>(IpcMessageParser.Parse(envCopy));
            Assert.Equal("clip-2", envCopyMsg.RequestId);
            Assert.Equal("png", envCopyMsg.Format);
            Assert.Equal("data:image/png;base64,BBB", envCopyMsg.Data);

            string envSave = "{\"type\":\"SAVE_SNAPSHOT\",\"payload\":{\"requestId\":\"snap-9\",\"fileName\":\"part_iso7200.pdf\",\"format\":\"pdf\",\"data\":\"data:application/pdf;base64,JVBERi0=\"}}";
            var envSaveMsg = Assert.IsType<SaveSnapshotMessage>(IpcMessageParser.Parse(envSave));
            Assert.Equal("snap-9", envSaveMsg.RequestId);
            Assert.Equal("part_iso7200.pdf", envSaveMsg.DefaultName);
            Assert.Equal("pdf", envSaveMsg.Format);
        }
    }
}
