using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Xunit;

namespace QuickLook.Plugin.StepViewer.Tests
{
    public class V465HostSynergyTests : IDisposable
    {
        private readonly string _tempDir;

        public V465HostSynergyTests()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "StepViewer_V465_" + Guid.NewGuid().ToString("N"));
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
                // Ignore transient file locks during test cleanup
            }
        }

        #region Contract A: Accelerator Key Synergy (Space / Arrow Capture)

        [Theory]
        [InlineData(StepViewerControl.VkSpace, false, Key.None)]
        [InlineData(StepViewerControl.VkUp, true, Key.Up)]
        [InlineData(StepViewerControl.VkDown, true, Key.Down)]
        [InlineData(StepViewerControl.VkLeft, true, Key.Left)]
        [InlineData(StepViewerControl.VkRight, true, Key.Right)]
        [InlineData(StepViewerControl.VkEscape, false, Key.None)]
        public void ShouldForwardAcceleratorKey_CaptureSpaceOnly_BlocksSpaceForwardsArrows(
            uint vk,
            bool expectedForward,
            Key expectedKey)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(
                vk,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: true,
                captureArrows: false,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out Key wpfKey);

            Assert.Equal(expectedForward, forwarded);
            Assert.Equal(expectedKey, wpfKey);
        }

        [Theory]
        [InlineData(StepViewerControl.VkSpace, true, Key.Space)]
        [InlineData(StepViewerControl.VkUp, false, Key.None)]
        [InlineData(StepViewerControl.VkDown, false, Key.None)]
        [InlineData(StepViewerControl.VkLeft, false, Key.None)]
        [InlineData(StepViewerControl.VkRight, false, Key.None)]
        [InlineData(StepViewerControl.VkEscape, false, Key.None)]
        public void ShouldForwardAcceleratorKey_CaptureArrowsOnly_BlocksArrowsForwardsSpace(
            uint vk,
            bool expectedForward,
            Key expectedKey)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(
                vk,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: false,
                captureArrows: true,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out Key wpfKey);

            Assert.Equal(expectedForward, forwarded);
            Assert.Equal(expectedKey, wpfKey);
        }

        [Theory]
        [InlineData(StepViewerControl.VkSpace)]
        [InlineData(StepViewerControl.VkUp)]
        [InlineData(StepViewerControl.VkDown)]
        [InlineData(StepViewerControl.VkLeft)]
        [InlineData(StepViewerControl.VkRight)]
        [InlineData(StepViewerControl.VkEscape)]
        public void ShouldForwardAcceleratorKey_CaptureBoth_BlocksSpaceArrowsAndEscape(uint vk)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(
                vk,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: true,
                captureArrows: true,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out Key wpfKey);

            Assert.False(forwarded);
            Assert.Equal(Key.None, wpfKey);
        }

        [Theory]
        [InlineData(StepViewerControl.VkSpace, true, Key.Space)]
        [InlineData(StepViewerControl.VkUp, true, Key.Up)]
        [InlineData(StepViewerControl.VkDown, true, Key.Down)]
        [InlineData(StepViewerControl.VkLeft, true, Key.Left)]
        [InlineData(StepViewerControl.VkRight, true, Key.Right)]
        [InlineData(StepViewerControl.VkEscape, false, Key.None)]
        public void ShouldForwardAcceleratorKey_CaptureNone_ForwardsNavigationAndDefersEscape(
            uint vk,
            bool expectedForward,
            Key expectedKey)
        {
            bool forwarded = StepViewerControl.ShouldForwardAcceleratorKey(
                vk,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out Key wpfKey);

            Assert.Equal(expectedForward, forwarded);
            Assert.Equal(expectedKey, wpfKey);
        }

        [Fact]
        public void ShouldForwardAcceleratorKey_InputFocusedOrModifiersOrHandled_AlwaysBlocks()
        {
            Assert.False(StepViewerControl.ShouldForwardAcceleratorKey(
                StepViewerControl.VkSpace,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: true,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out _));

            Assert.False(StepViewerControl.ShouldForwardAcceleratorKey(
                StepViewerControl.VkRight,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled: true,
                modifiers: ModifierKeys.None,
                out _));

            Assert.False(StepViewerControl.ShouldForwardAcceleratorKey(
                StepViewerControl.VkDown,
                CoreWebView2KeyEventKind.KeyDown,
                isInputFocused: false,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled: false,
                modifiers: ModifierKeys.Control,
                out _));

            Assert.False(StepViewerControl.ShouldForwardAcceleratorKey(
                StepViewerControl.VkEscape,
                CoreWebView2KeyEventKind.SystemKeyDown,
                isInputFocused: false,
                captureSpace: false,
                captureArrows: false,
                alreadyHandled: false,
                modifiers: ModifierKeys.None,
                out _));
        }

        [Fact]
        public void IpcMessageParser_InputFocusState_LegacyAndExtendedPayloads()
        {
            var legacy = IpcMessageParser.Parse("{\"type\":\"INPUT_FOCUS_STATE\",\"isFocused\":true}") as InputFocusStateMessage;
            Assert.NotNull(legacy);
            Assert.True(legacy.IsFocused);
            Assert.False(legacy.CaptureSpace);
            Assert.False(legacy.CaptureArrows);

            var extendedFlat = IpcMessageParser.Parse(
                "{\"type\":\"INPUT_FOCUS_STATE\",\"isFocused\":false,\"captureSpace\":true,\"captureArrows\":true}") as InputFocusStateMessage;
            Assert.NotNull(extendedFlat);
            Assert.False(extendedFlat.IsFocused);
            Assert.True(extendedFlat.CaptureSpace);
            Assert.True(extendedFlat.CaptureArrows);

            var extendedEnvelope = IpcMessageParser.Parse(
                "{\"type\":\"INPUT_FOCUS_STATE\",\"payload\":{\"isFocused\":false,\"captureSpace\":true,\"captureArrows\":false}}") as InputFocusStateMessage;
            Assert.NotNull(extendedEnvelope);
            Assert.False(extendedEnvelope.IsFocused);
            Assert.True(extendedEnvelope.CaptureSpace);
            Assert.False(extendedEnvelope.CaptureArrows);
        }

        #endregion

        #region Contract B: STEP Header Metadata Extraction & LOAD_URL Serialization

        [Fact]
        public void StepMetadataParser_And_LoadModelCommand_ExtractAndSerializeAp214()
        {
            string stepPath = Path.Combine(_tempDir, "bracket_ap214.step");
            string content = string.Join("\n", new[]
            {
                "ISO-10303-21;",
                "HEADER;",
                "FILE_DESCRIPTION(('Motor Mount Bracket (Rev B)','Machined Aluminum'),'2;1');",
                "FILE_NAME('bracket_ap214.step','2026-04-12T10:30:00',('Alice Engineer'),('Acme Robotics'),'OCC','SolidWorks 2025','');",
                "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
                "ENDSEC;",
                "DATA;",
                "#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));",
                "ENDSEC;",
                "END-ISO-10303-21;"
            });
            File.WriteAllText(stepPath, content, Encoding.UTF8);

            var meta = StepMetadataParser.ExtractMetadata(stepPath);
            Assert.Equal("AP214", meta.Schema);
            Assert.Equal("Alice Engineer", meta.Author);
            Assert.Equal("Acme Robotics", meta.Organization);
            Assert.Equal("SolidWorks 2025", meta.OriginatingSystem);
            Assert.Equal("2026-04-12T10:30:00", meta.Timestamp);
            Assert.Equal("Motor Mount Bracket (Rev B), Machined Aluminum", meta.Description);
            Assert.Equal("MILLIMETRE", meta.SourceUnit);

            var cmd = LoadModelCommand.Create("https://cad-stream.local/cad-file?id=tok1", "bracket_ap214.step", "tok1", meta, "tok1");
            string json = IpcMessenger.Serialize(cmd);

            using (var doc = JsonDocument.Parse(json))
            {
                var stepMeta = doc.RootElement.GetProperty("payload").GetProperty("stepMetadata");
                Assert.Equal("Alice Engineer", stepMeta.GetProperty("author").GetString());
                Assert.Equal("Acme Robotics", stepMeta.GetProperty("organization").GetString());
                Assert.Equal("SolidWorks 2025", stepMeta.GetProperty("cadSystem").GetString());
                Assert.Equal("AP214", stepMeta.GetProperty("schema").GetString());
                Assert.Equal("2026-04-12T10:30:00", stepMeta.GetProperty("timestamp").GetString());
                Assert.Equal("Motor Mount Bracket (Rev B), Machined Aluminum", stepMeta.GetProperty("description").GetString());
                Assert.Equal("MILLIMETRE", stepMeta.GetProperty("sourceUnit").GetString());
            }
        }

        [Fact]
        public void StepMetadataParser_And_LoadModelCommand_ExtractAp242AndSanitizeControlChars()
        {
            string stepPath = Path.Combine(_tempDir, "housing_ap242.stp");
            string longAuthor = new string('A', 320);
            string content = string.Join("\n", new[]
            {
                "ISO-10303-21;",
                "HEADER;",
                "FILE_DESCRIPTION(('Sensor\tHousing\u0007'),'2;1');",
                $"FILE_NAME('housing.stp','2026-05-01T08:00:00',('{longAuthor}'),('Test\u0001Org'),'Proc','FreeCAD 1.0','');",
                "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));",
                "ENDSEC;",
                "DATA;",
                "#10=(CONVERSION_BASED_UNIT('INCH',#11)LENGTH_UNIT()NAMED_UNIT(#12));",
                "ENDSEC;",
                "END-ISO-10303-21;"
            });
            File.WriteAllText(stepPath, content, Encoding.UTF8);

            var meta = StepMetadataParser.ExtractMetadata(stepPath);
            Assert.Equal("AP242", meta.Schema);
            Assert.Equal(StepMetadataParser.MaxHeaderFieldLength, meta.Author.Length);
            Assert.Equal("TestOrg", meta.Organization);
            Assert.Equal("FreeCAD 1.0", meta.OriginatingSystem);
            Assert.Equal("Sensor Housing", meta.Description);
            Assert.Equal("INCH", meta.SourceUnit);

            var emptyCmd = LoadModelCommand.Create("https://cad-stream.local/cad-file?id=tok2", "empty.step", "tok2", null, "tok2");
            string emptyJson = IpcMessenger.Serialize(emptyCmd);
            using (var doc = JsonDocument.Parse(emptyJson))
            {
                Assert.False(doc.RootElement.GetProperty("payload").TryGetProperty("stepMetadata", out _));
            }
        }

        [Fact]
        public void StepHeaderMetadataDto_OmitsEmptyFieldsInSerializedJson()
        {
            var meta = new StepMetadata
            {
                Format = "STEP",
                Schema = "AP214",
                Author = "",
                Organization = "   ",
                OriginatingSystem = "Siemens NX",
                Timestamp = "",
                Description = "\u0001\t\n",
                LengthUnit = ""
            };

            var cmd = LoadModelCommand.Create("https://cad-stream.local/cad-file?id=tok3", "part.step", "tok3", meta, "tok3");
            string json = IpcMessenger.Serialize(cmd);

            using (var doc = JsonDocument.Parse(json))
            {
                var stepMeta = doc.RootElement.GetProperty("payload").GetProperty("stepMetadata");
                Assert.Equal("AP214", stepMeta.GetProperty("schema").GetString());
                Assert.Equal("Siemens NX", stepMeta.GetProperty("cadSystem").GetString());
                Assert.False(stepMeta.TryGetProperty("author", out _));
                Assert.False(stepMeta.TryGetProperty("organization", out _));
                Assert.False(stepMeta.TryGetProperty("timestamp", out _));
                Assert.False(stepMeta.TryGetProperty("description", out _));
                Assert.False(stepMeta.TryGetProperty("sourceUnit", out _));
            }
        }

        #endregion

        #region Contract C: SnapshotExportService DXF Cap

        [Fact]
        public void SnapshotExportService_ExposesExplicitDxfCapConsistentWithContract()
        {
            Assert.Equal(SnapshotExportService.MaxDxfPayloadBytes, SnapshotExportService.GetMaxSaveFilePayloadBytes(".dxf"));
            Assert.Contains(".dxf", SnapshotExportService.AllowedTextFileExtensions);
        }

        #endregion
    }
}
