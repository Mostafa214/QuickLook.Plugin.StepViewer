using System;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Centralized JSON serialization options and policies for WebView2 IPC communications.
    /// Configured for RFC 8259 compliance, case-insensitivity, and secure character escaping.
    /// </summary>
    public static class IpcJsonOptions
    {
        public static readonly JsonSerializerOptions Default = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            Encoder = JavaScriptEncoder.Default,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
            NumberHandling = JsonNumberHandling.AllowReadingFromString,
            WriteIndented = false
        };
    }

    #region Inbound IPC DTOs (JavaScript -> C# Host)

    /// <summary>
    /// Base class for all messages received from the WebView2 JavaScript environment.
    /// Unified on 'type' + optional 'requestId' + optional 'payload', while retaining
    /// inbound 'action' compatibility for existing callers and tests.
    /// </summary>
    public class InboundMessageBase
    {
        [JsonPropertyName("type")]
        public string Type { get; set; }

        [JsonPropertyName("action")]
        public string Action { get; set; }

        [JsonPropertyName("requestId")]
        public string RequestId { get; set; }

        [JsonPropertyName("payload")]
        public JsonElement? Payload { get; set; }

        [JsonIgnore]
        public string MessageType => !string.IsNullOrEmpty(Type) ? Type : Action;
    }

    /// <summary>
    /// Sent when the Three.js scene, controls, and viewport host bridge are initialized.
    /// </summary>
    public sealed class ViewportReadyMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Sent when CAD model tessellation and rendering complete (MODEL_READY / MODEL_LOADED / LOADED).
    /// </summary>
    public sealed class ModelLoadedMessage : InboundMessageBase
    {
        [JsonPropertyName("meshCount")]
        public int MeshCount { get; set; }

        [JsonPropertyName("triangles")]
        public long Triangles { get; set; }

        [JsonPropertyName("elapsedMs")]
        public double ElapsedMs { get; set; }
    }

    /// <summary>
    /// Sent when an error occurs during model loading or parsing (LOAD_ERROR / MODEL_ERROR / ERROR).
    /// </summary>
    public sealed class ModelErrorMessage : InboundMessageBase
    {
        [JsonPropertyName("message")]
        public string Message { get; set; }
    }

    /// <summary>
    /// Sent by JS when keyboard focus enters or leaves an editable input/textarea/select control
    /// or an interactive widget/modal capturing Space or Arrow keys locally, so the host knows
    /// whether to forward QuickLook navigation accelerator keys.
    /// </summary>
    public sealed class InputFocusStateMessage : InboundMessageBase
    {
        [JsonPropertyName("isFocused")]
        public bool IsFocused { get; set; }

        [JsonPropertyName("captureSpace")]
        public bool CaptureSpace { get; set; }

        [JsonPropertyName("captureArrows")]
        public bool CaptureArrows { get; set; }
    }

    /// <summary>
    /// Sent when requesting the host to save a Capture Studio snapshot (PNG, WebP, JPEG, SVG, PDF).
    /// </summary>
    public sealed class SaveSnapshotMessage : InboundMessageBase
    {
        [JsonPropertyName("data")]
        public string Data { get; set; }

        [JsonPropertyName("defaultName")]
        public string DefaultName { get; set; }

        [JsonPropertyName("targetPath")]
        public string TargetPath { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }
    }

    /// <summary>
    /// Sent when requesting native Windows Clipboard copy of a rendered snapshot.
    /// </summary>
    public sealed class CopySnapshotMessage : InboundMessageBase
    {
        [JsonPropertyName("data")]
        public string Data { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }
    }

    /// <summary>
    /// Sent when requesting the host to export the 3D model as Binary STL, Wavefront OBJ, or GLB.
    /// </summary>
    public sealed class ExportModelMessage : InboundMessageBase
    {
        [JsonPropertyName("data")]
        public string Data { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }

        [JsonPropertyName("defaultName")]
        public string DefaultName { get; set; }

        [JsonPropertyName("targetPath")]
        public string TargetPath { get; set; }
    }

    /// <summary>
    /// Sent when requesting the host to download an auto-update package.
    /// </summary>
    public sealed class StartUpdateDownloadMessage : InboundMessageBase
    {
        [JsonPropertyName("downloadUrl")]
        public string DownloadUrl { get; set; }

        [JsonPropertyName("version")]
        public string Version { get; set; }
    }

    /// <summary>
    /// Sent when requesting the host to restart QuickLook and apply the staged update.
    /// </summary>
    public sealed class ApplyUpdateRestartMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Sent when requesting the host to save an exported file (.png, .jpg, .webp, .pdf, .svg,
    /// .dxf, .csv, .tsv, .txt, .stl, .obj, .glb, .zip, .webm) through a native SaveFileDialog.
    /// The extension and payload are validated against a strict allowlist.
    /// </summary>
    public sealed class SaveFileMessage : InboundMessageBase
    {
        /// <summary>Suggested file name including extension.</summary>
        [JsonPropertyName("fileName")]
        public string FileName { get; set; }

        /// <summary>File body: UTF-8 text (encoding "utf8", default) or Base64 bytes (encoding "base64").</summary>
        [JsonPropertyName("data")]
        public string Data { get; set; }

        [JsonPropertyName("encoding")]
        public string Encoding { get; set; }

        [JsonPropertyName("mimeType")]
        public string MimeType { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }
    }

    /// <summary>
    /// Sent by JS when clicking "Show in Explorer" after an export succeeds.
    /// The host strictly uses its own recorded _lastSavedExportPath and ignores any JS path fields.
    /// </summary>
    public sealed class OpenSavedFolderMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Sent by JS when clicking "Reveal in File Explorer" for the currently previewed CAD file.
    /// The host strictly uses its own recorded _currentFilePath and ignores any JS path fields.
    /// </summary>
    public sealed class RevealCurrentFileMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Sent by JS when clicking "Open in Default CAD App" for the currently previewed CAD file.
    /// The host strictly launches its own validated _currentFilePath (Plugin.SupportedExtensions only).
    /// </summary>
    public sealed class OpenInDefaultAppMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Sent when requesting the host to place plain text on the Windows Clipboard
    /// (replaces navigator.clipboard, which is denied inside the locked-down WebView2).
    /// </summary>
    public sealed class CopyTextMessage : InboundMessageBase
    {
        [JsonPropertyName("text")]
        public string Text { get; set; }
    }

    /// <summary>
    /// Sent by JS when the hierarchical Escape handshake finds nothing left to dismiss
    /// (no menu, popover, modal or drawer open) so the host may close the QuickLook preview.
    /// </summary>
    public sealed class RequestClosePreviewMessage : InboundMessageBase
    {
    }

    /// <summary>
    /// Catch-all DTO for unknown or future inbound messages.
    /// </summary>
    public sealed class UnknownInboundMessage : InboundMessageBase
    {
        public string RawJson { get; set; }
    }

    #endregion

    #region Outbound IPC DTOs (C# Host -> JavaScript via PostWebMessageAsJson)

    /// <summary>
    /// Base class for all typed messages sent from the C# host to JavaScript via PostWebMessageAsJson.
    /// Carries unified 'type', optional 'requestId', and 'action' mirrored for backward compatibility.
    /// </summary>
    public abstract class OutboundMessageBase
    {
        private string _type;

        [JsonPropertyName("type")]
        public string Type
        {
            get => _type;
            set => _type = value;
        }

        [JsonPropertyName("action")]
        public string Action
        {
            get => _type;
            set => _type = value;
        }

        [JsonPropertyName("requestId")]
        public string RequestId { get; set; }
    }

    /// <summary>
    /// Sanitized STEP / IGES header metadata forwarded to the JS Info tab over LOAD_URL.
    /// Empty or whitespace fields are normalized to null and omitted by JsonIgnoreCondition.WhenWritingNull.
    /// </summary>
    public sealed class StepHeaderMetadataDto
    {
        [JsonPropertyName("author")]
        public string Author { get; set; }

        [JsonPropertyName("organization")]
        public string Organization { get; set; }

        [JsonPropertyName("cadSystem")]
        public string CadSystem { get; set; }

        [JsonPropertyName("schema")]
        public string Schema { get; set; }

        [JsonPropertyName("timestamp")]
        public string Timestamp { get; set; }

        [JsonPropertyName("description")]
        public string Description { get; set; }

        [JsonPropertyName("sourceUnit")]
        public string SourceUnit { get; set; }

        private static string NormalizeOrNull(string value)
        {
            string sanitized = StepMetadataParser.SanitizeHeaderValue(value);
            return string.IsNullOrEmpty(sanitized) ? null : sanitized;
        }

        public static StepHeaderMetadataDto FromStepMetadata(StepMetadata metadata)
        {
            if (metadata == null)
                return null;

            string author = NormalizeOrNull(metadata.Author);
            string organization = NormalizeOrNull(metadata.Organization);
            string cadSystem = NormalizeOrNull(metadata.OriginatingSystem);
            string schema = NormalizeOrNull(metadata.Schema);
            string timestamp = NormalizeOrNull(metadata.Timestamp);
            string description = NormalizeOrNull(metadata.Description);
            string sourceUnit = NormalizeOrNull(metadata.SourceUnit);

            if (author == null &&
                organization == null &&
                cadSystem == null &&
                schema == null &&
                timestamp == null &&
                description == null &&
                sourceUnit == null)
            {
                return null;
            }

            return new StepHeaderMetadataDto
            {
                Author = author,
                Organization = organization,
                CadSystem = cadSystem,
                Schema = schema,
                Timestamp = timestamp,
                Description = description,
                SourceUnit = sourceUnit
            };
        }
    }

    public sealed class LoadModelPayload
    {
        [JsonPropertyName("url")]
        public string Url { get; set; }

        [JsonPropertyName("fileName")]
        public string FileName { get; set; }

        [JsonPropertyName("tokenId")]
        public string TokenId { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }

        [JsonPropertyName("schema")]
        public string Schema { get; set; }

        [JsonPropertyName("originatingSystem")]
        public string OriginatingSystem { get; set; }

        [JsonPropertyName("lengthUnit")]
        public string LengthUnit { get; set; }

        [JsonPropertyName("fileSizeBytes")]
        public long FileSizeBytes { get; set; }

        [JsonPropertyName("stepMetadata")]
        public StepHeaderMetadataDto StepMetadata { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson to instruct the viewport to fetch and tessellate a CAD file.
    /// </summary>
    public sealed class LoadModelCommand : OutboundMessageBase
    {
        public LoadModelCommand()
        {
            Type = "LOAD_URL";
        }

        [JsonPropertyName("url")]
        public string Url { get; set; }

        [JsonPropertyName("fileName")]
        public string FileName { get; set; }

        [JsonPropertyName("payload")]
        public LoadModelPayload Payload { get; set; }

        public static LoadModelCommand Create(string url, string fileName, string tokenId, StepMetadata metadata, string requestId = null)
        {
            var payload = new LoadModelPayload
            {
                Url = url,
                FileName = fileName,
                TokenId = tokenId,
                Format = metadata?.Format,
                Schema = metadata?.Schema,
                OriginatingSystem = metadata?.OriginatingSystem,
                LengthUnit = metadata?.LengthUnit,
                FileSizeBytes = metadata?.FileSizeBytes ?? 0,
                StepMetadata = StepHeaderMetadataDto.FromStepMetadata(metadata)
            };

            return new LoadModelCommand
            {
                Type = "LOAD_URL",
                RequestId = requestId ?? tokenId,
                Url = url,
                FileName = fileName,
                Payload = payload
            };
        }
    }

    public sealed class ResetScenePayload
    {
        [JsonPropertyName("reason")]
        public string Reason { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson before loading a new file into a pooled warm WebView2 instance.
    /// </summary>
    public sealed class ResetSceneCommand : OutboundMessageBase
    {
        public ResetSceneCommand()
        {
            Type = "RESET_SCENE";
        }

        [JsonPropertyName("payload")]
        public ResetScenePayload Payload { get; set; }

        public static ResetSceneCommand Create(string reason = "file_switch", string requestId = null)
        {
            return new ResetSceneCommand
            {
                Type = "RESET_SCENE",
                RequestId = requestId,
                Payload = new ResetScenePayload { Reason = reason }
            };
        }
    }

    public sealed class AppVersionPayload
    {
        [JsonPropertyName("version")]
        public string Version { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson in response to VIEWPORT_READY so JS receives
    /// the authoritative host assembly/metadata version.
    /// </summary>
    public sealed class AppVersionMessage : OutboundMessageBase
    {
        public AppVersionMessage()
        {
            Type = "APP_VERSION";
        }

        [JsonPropertyName("payload")]
        public AppVersionPayload Payload { get; set; }

        public static AppVersionMessage Create(string version, string requestId = null)
        {
            return new AppVersionMessage
            {
                Type = "APP_VERSION",
                RequestId = requestId,
                Payload = new AppVersionPayload { Version = version ?? string.Empty }
            };
        }
    }

    public sealed class UpdateProgressPayload
    {
        [JsonPropertyName("percent")]
        public int Percent { get; set; }

        [JsonPropertyName("receivedBytes")]
        public long ReceivedBytes { get; set; }

        [JsonPropertyName("totalBytes")]
        public long TotalBytes { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson as the update package downloads.
    /// </summary>
    public sealed class UpdateProgressMessage : OutboundMessageBase
    {
        public UpdateProgressMessage()
        {
            Type = "UPDATE_PROGRESS";
        }

        [JsonPropertyName("payload")]
        public UpdateProgressPayload Payload { get; set; }

        public static UpdateProgressMessage Create(int percent, long receivedBytes, long totalBytes, string requestId = null)
        {
            return new UpdateProgressMessage
            {
                Type = "UPDATE_PROGRESS",
                RequestId = requestId,
                Payload = new UpdateProgressPayload
                {
                    Percent = percent,
                    ReceivedBytes = receivedBytes,
                    TotalBytes = totalBytes
                }
            };
        }
    }

    public sealed class UpdateReadyPayload
    {
        [JsonPropertyName("version")]
        public string Version { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson when an update package is verified and staged.
    /// </summary>
    public sealed class UpdateReadyMessage : OutboundMessageBase
    {
        public UpdateReadyMessage()
        {
            Type = "UPDATE_READY";
        }

        [JsonPropertyName("payload")]
        public UpdateReadyPayload Payload { get; set; }

        public static UpdateReadyMessage Create(string version, string requestId = null)
        {
            return new UpdateReadyMessage
            {
                Type = "UPDATE_READY",
                RequestId = requestId,
                Payload = new UpdateReadyPayload { Version = version ?? string.Empty }
            };
        }
    }

    public sealed class UpdateErrorPayload
    {
        [JsonPropertyName("error")]
        public string Error { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson when an update download or verification fails.
    /// </summary>
    public sealed class UpdateErrorMessage : OutboundMessageBase
    {
        public UpdateErrorMessage()
        {
            Type = "UPDATE_ERROR";
        }

        [JsonPropertyName("payload")]
        public UpdateErrorPayload Payload { get; set; }

        public static UpdateErrorMessage Create(string error, string requestId = null)
        {
            return new UpdateErrorMessage
            {
                Type = "UPDATE_ERROR",
                RequestId = requestId,
                Payload = new UpdateErrorPayload { Error = error ?? "Unknown update error" }
            };
        }
    }

    public sealed class FileSavedPayload
    {
        [JsonPropertyName("fileName")]
        public string FileName { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson after a file export is written to disk so the UI
    /// can offer an interactive "Show in Explorer" toast action.
    /// </summary>
    public sealed class FileSavedMessage : OutboundMessageBase
    {
        public FileSavedMessage()
        {
            Type = "FILE_SAVED";
        }

        [JsonPropertyName("fileName")]
        public string FileName { get; set; }

        [JsonPropertyName("format")]
        public string Format { get; set; }

        [JsonPropertyName("payload")]
        public FileSavedPayload Payload { get; set; }

        public static FileSavedMessage Create(string fileName, string format, string requestId = null)
        {
            string safeFileName = fileName ?? string.Empty;
            string normalizedFormat = (format ?? string.Empty).Trim().TrimStart('.').ToLowerInvariant();
            return new FileSavedMessage
            {
                Type = "FILE_SAVED",
                RequestId = requestId,
                FileName = safeFileName,
                Format = normalizedFormat,
                Payload = new FileSavedPayload
                {
                    FileName = safeFileName,
                    Format = normalizedFormat
                }
            };
        }
    }

    public sealed class HostToastPayload
    {
        [JsonPropertyName("message")]
        public string Message { get; set; }

        [JsonPropertyName("level")]
        public string Level { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson to surface host status notifications in the viewport toast UI.
    /// </summary>
    public sealed class HostToastMessage : OutboundMessageBase
    {
        public HostToastMessage()
        {
            Type = "HOST_TOAST";
        }

        [JsonPropertyName("payload")]
        public HostToastPayload Payload { get; set; }

        public static HostToastMessage Create(string message, string level = "info", string requestId = null)
        {
            return new HostToastMessage
            {
                Type = "HOST_TOAST",
                RequestId = requestId,
                Payload = new HostToastPayload
                {
                    Message = message ?? string.Empty,
                    Level = string.IsNullOrEmpty(level) ? "info" : level
                }
            };
        }
    }

    public sealed class SetThemePayload
    {
        [JsonPropertyName("theme")]
        public string Theme { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson to sync the QuickLook light/dark theme into the viewport.
    /// </summary>
    public sealed class SetThemeCommand : OutboundMessageBase
    {
        public SetThemeCommand()
        {
            Type = "SET_THEME";
        }

        [JsonPropertyName("payload")]
        public SetThemePayload Payload { get; set; }

        public static SetThemeCommand Create(string theme, string requestId = null)
        {
            return new SetThemeCommand
            {
                Type = "SET_THEME",
                RequestId = requestId,
                Payload = new SetThemePayload { Theme = string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase) ? "light" : "dark" }
            };
        }
    }

    public sealed class HostLayoutPayload
    {
        [JsonPropertyName("width")]
        public double Width { get; set; }

        [JsonPropertyName("height")]
        public double Height { get; set; }

        [JsonPropertyName("dpiScale")]
        public double DpiScale { get; set; }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson when the hosting WPF control is resized or moved
    /// to a monitor with a different DPI so the viewport can refresh its pixel ratio and canvas size.
    /// </summary>
    public sealed class HostLayoutMessage : OutboundMessageBase
    {
        public HostLayoutMessage()
        {
            Type = "HOST_LAYOUT";
        }

        [JsonPropertyName("payload")]
        public HostLayoutPayload Payload { get; set; }

        public static HostLayoutMessage Create(double width, double height, double dpiScale, string requestId = null)
        {
            return new HostLayoutMessage
            {
                Type = "HOST_LAYOUT",
                RequestId = requestId,
                Payload = new HostLayoutPayload { Width = width, Height = height, DpiScale = dpiScale }
            };
        }
    }

    /// <summary>
    /// Dispatched via PostWebMessageAsJson for parameterless viewport lifecycle commands.
    /// </summary>
    public sealed class ViewportActionCommand : OutboundMessageBase
    {
        public static ViewportActionCommand Cancel => new ViewportActionCommand { Type = "CANCEL" };
        public static ViewportActionCommand Dispose => new ViewportActionCommand { Type = "DISPOSE" };
        public static ViewportActionCommand ResetView => new ViewportActionCommand { Type = "RESET_VIEW" };
        public static ViewportActionCommand ToggleWireframe => new ViewportActionCommand { Type = "TOGGLE_WIREFRAME" };
    }

    #endregion

    #region IPC Message Parser & Transport Helper

    /// <summary>
    /// Robust JSON message parser for incoming WebView2 payloads supporting both
    /// unified { type, requestId, payload } envelopes and flat legacy shapes.
    /// </summary>
    public static class IpcMessageParser
    {
        public static InboundMessageBase Parse(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                return null;

            try
            {
                using (var doc = JsonDocument.Parse(json))
                {
                    var root = doc.RootElement;
                    if (root.ValueKind != JsonValueKind.Object)
                        return null;

                    string discriminator = null;

                    if (root.TryGetProperty("type", out var typeProp) && typeProp.ValueKind == JsonValueKind.String)
                    {
                        discriminator = typeProp.GetString();
                    }
                    if (string.IsNullOrEmpty(discriminator) && root.TryGetProperty("action", out var actionProp) && actionProp.ValueKind == JsonValueKind.String)
                    {
                        discriminator = actionProp.GetString();
                    }

                    if (string.IsNullOrEmpty(discriminator))
                        return null;

                    JsonElement payload = default;
                    bool hasObjectPayload = root.TryGetProperty("payload", out var payloadProp) &&
                                            payloadProp.ValueKind == JsonValueKind.Object;
                    if (hasObjectPayload)
                    {
                        payload = payloadProp;
                    }

                    switch (discriminator.ToUpperInvariant())
                    {
                        case "VIEWPORT_READY":
                            return JsonSerializer.Deserialize<ViewportReadyMessage>(json, IpcJsonOptions.Default);

                        case "LOADED":
                        case "MODEL_LOADED":
                        case "MODEL_READY":
                        {
                            var msg = JsonSerializer.Deserialize<ModelLoadedMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload)
                            {
                                if (msg.MeshCount == 0 && TryGetInt32(payload, "meshCount", out int mc)) msg.MeshCount = mc;
                                if (msg.Triangles == 0 && TryGetInt64(payload, "triangles", out long tri)) msg.Triangles = tri;
                                if (msg.ElapsedMs == 0 && TryGetDouble(payload, "elapsedMs", out double ms)) msg.ElapsedMs = ms;
                            }
                            ApplyPayloadRequestId(msg, hasObjectPayload ? payload : default, hasObjectPayload);
                            return msg;
                        }

                        case "ERROR":
                        case "MODEL_ERROR":
                        case "LOAD_ERROR":
                        {
                            var msg = JsonSerializer.Deserialize<ModelErrorMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload && string.IsNullOrEmpty(msg.Message))
                            {
                                if (TryGetString(payload, "message", out string errText) ||
                                    TryGetString(payload, "error", out errText))
                                {
                                    msg.Message = errText;
                                }
                            }
                            ApplyPayloadRequestId(msg, hasObjectPayload ? payload : default, hasObjectPayload);
                            return msg;
                        }

                        case "INPUT_FOCUS_STATE":
                        {
                            var msg = JsonSerializer.Deserialize<InputFocusStateMessage>(json, IpcJsonOptions.Default);
                            if (msg != null)
                            {
                                if (TryGetBool(root, "focused", out bool rootFocused))
                                {
                                    msg.IsFocused = rootFocused;
                                }
                                if (hasObjectPayload)
                                {
                                    if (TryGetBool(payload, "isFocused", out bool focused) ||
                                        TryGetBool(payload, "focused", out focused))
                                    {
                                        msg.IsFocused = focused;
                                    }
                                    if (TryGetBool(payload, "captureSpace", out bool captureSpace))
                                    {
                                        msg.CaptureSpace = captureSpace;
                                    }
                                    if (TryGetBool(payload, "captureArrows", out bool captureArrows))
                                    {
                                        msg.CaptureArrows = captureArrows;
                                    }
                                }
                            }
                            return msg;
                        }

                        case "SAVE_SNAPSHOT":
                        case "SAVE_PNG":
                        {
                            var msg = JsonSerializer.Deserialize<SaveSnapshotMessage>(json, IpcJsonOptions.Default);
                            if (msg != null)
                            {
                                if (hasObjectPayload)
                                {
                                    if (string.IsNullOrEmpty(msg.Data) && TryGetString(payload, "data", out string data)) msg.Data = data;
                                    if (string.IsNullOrEmpty(msg.DefaultName) && (TryGetString(payload, "defaultName", out string name) || TryGetString(payload, "fileName", out name))) msg.DefaultName = name;
                                    if (string.IsNullOrEmpty(msg.TargetPath) && TryGetString(payload, "targetPath", out string target)) msg.TargetPath = target;
                                    if (string.IsNullOrEmpty(msg.Format) && TryGetString(payload, "format", out string fmt)) msg.Format = fmt;
                                }
                                if (string.IsNullOrEmpty(msg.DefaultName) && TryGetString(root, "fileName", out string rootFileName))
                                {
                                    msg.DefaultName = rootFileName;
                                }
                            }
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "COPY_SNAPSHOT_CLIPBOARD":
                        case "COPY_PNG":
                        {
                            var msg = JsonSerializer.Deserialize<CopySnapshotMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload)
                            {
                                if (string.IsNullOrEmpty(msg.Data) && TryGetString(payload, "data", out string data)) msg.Data = data;
                                if (string.IsNullOrEmpty(msg.Format) && TryGetString(payload, "format", out string fmt)) msg.Format = fmt;
                            }
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "EXPORT_MODEL":
                        {
                            var msg = JsonSerializer.Deserialize<ExportModelMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload)
                            {
                                if (string.IsNullOrEmpty(msg.Data) && TryGetString(payload, "data", out string data)) msg.Data = data;
                                if (string.IsNullOrEmpty(msg.Format) && TryGetString(payload, "format", out string fmt)) msg.Format = fmt;
                                if (string.IsNullOrEmpty(msg.DefaultName) && TryGetString(payload, "defaultName", out string name)) msg.DefaultName = name;
                                if (string.IsNullOrEmpty(msg.TargetPath) && TryGetString(payload, "targetPath", out string target)) msg.TargetPath = target;
                            }
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "START_UPDATE_DOWNLOAD":
                        case "PERFORM_AUTO_UPDATE":
                        {
                            var msg = JsonSerializer.Deserialize<StartUpdateDownloadMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload)
                            {
                                if (string.IsNullOrEmpty(msg.DownloadUrl) && TryGetString(payload, "downloadUrl", out string url)) msg.DownloadUrl = url;
                                if (string.IsNullOrEmpty(msg.Version) && TryGetString(payload, "version", out string ver)) msg.Version = ver;
                            }
                            return msg;
                        }

                        case "APPLY_UPDATE_AND_RESTART":
                            return JsonSerializer.Deserialize<ApplyUpdateRestartMessage>(json, IpcJsonOptions.Default);

                        case "SAVE_FILE":
                        {
                            var msg = JsonSerializer.Deserialize<SaveFileMessage>(json, IpcJsonOptions.Default);
                            if (msg != null)
                            {
                                if (hasObjectPayload)
                                {
                                    if (string.IsNullOrEmpty(msg.FileName) && (TryGetString(payload, "fileName", out string fileName) || TryGetString(payload, "defaultName", out fileName))) msg.FileName = fileName;
                                    if (string.IsNullOrEmpty(msg.Data) && (TryGetString(payload, "data", out string data) || TryGetString(payload, "content", out data))) msg.Data = data;
                                    if (string.IsNullOrEmpty(msg.Encoding) && TryGetString(payload, "encoding", out string encoding)) msg.Encoding = encoding;
                                    if (string.IsNullOrEmpty(msg.MimeType) && TryGetString(payload, "mimeType", out string mime)) msg.MimeType = mime;
                                    if (string.IsNullOrEmpty(msg.Format) && TryGetString(payload, "format", out string fmt)) msg.Format = fmt;
                                }
                                if (string.IsNullOrEmpty(msg.FileName) && TryGetString(root, "defaultName", out string rootDefaultName))
                                {
                                    msg.FileName = rootDefaultName;
                                }
                            }
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "OPEN_SAVED_FOLDER":
                        {
                            var msg = JsonSerializer.Deserialize<OpenSavedFolderMessage>(json, IpcJsonOptions.Default);
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "REVEAL_CURRENT_FILE":
                        case "REVEAL_FILE":
                        {
                            var msg = JsonSerializer.Deserialize<RevealCurrentFileMessage>(json, IpcJsonOptions.Default);
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "OPEN_IN_DEFAULT_APP":
                        case "OPEN_EXTERNAL":
                        {
                            var msg = JsonSerializer.Deserialize<OpenInDefaultAppMessage>(json, IpcJsonOptions.Default);
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "COPY_TEXT":
                        {
                            var msg = JsonSerializer.Deserialize<CopyTextMessage>(json, IpcJsonOptions.Default);
                            if (msg != null && hasObjectPayload && string.IsNullOrEmpty(msg.Text))
                            {
                                if (TryGetString(payload, "text", out string text) || TryGetString(payload, "data", out text)) msg.Text = text;
                            }
                            ApplyPayloadRequestId(msg, payload, hasObjectPayload);
                            return msg;
                        }

                        case "REQUEST_CLOSE_PREVIEW":
                            return JsonSerializer.Deserialize<RequestClosePreviewMessage>(json, IpcJsonOptions.Default);

                        default:
                        {
                            var unknown = new UnknownInboundMessage { RawJson = json, Type = discriminator };
                            if (TryGetString(root, "requestId", out string reqId))
                            {
                                unknown.RequestId = reqId;
                            }
                            return unknown;
                        }
                    }
                }
            }
            catch (Exception ex) when (ex is JsonException || ex is InvalidOperationException)
            {
                return null;
            }
        }

        /// <summary>
        /// Lets JS echo the correlation id either at the envelope root or inside the payload
        /// ("requestId" / "tokenId") so stale-callback filtering works for both message shapes.
        /// </summary>
        private static void ApplyPayloadRequestId(InboundMessageBase msg, JsonElement payload, bool hasObjectPayload)
        {
            if (msg == null || !string.IsNullOrEmpty(msg.RequestId) || !hasObjectPayload)
                return;

            if (TryGetString(payload, "requestId", out string requestId) || TryGetString(payload, "tokenId", out requestId))
            {
                msg.RequestId = requestId;
            }
        }

        private static bool TryGetString(JsonElement obj, string name, out string value)
        {
            value = null;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase) && prop.Value.ValueKind == JsonValueKind.String)
                {
                    value = prop.Value.GetString();
                    return true;
                }
            }
            return false;
        }

        private static bool TryGetBool(JsonElement obj, string name, out bool value)
        {
            value = false;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase))
                {
                    if (prop.Value.ValueKind == JsonValueKind.True) { value = true; return true; }
                    if (prop.Value.ValueKind == JsonValueKind.False) { value = false; return true; }
                }
            }
            return false;
        }

        private static bool TryGetInt32(JsonElement obj, string name, out int value)
        {
            value = 0;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase) && prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out value))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool TryGetInt64(JsonElement obj, string name, out long value)
        {
            value = 0;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase) && prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt64(out value))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool TryGetDouble(JsonElement obj, string name, out double value)
        {
            value = 0;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase) && prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetDouble(out value))
                {
                    return true;
                }
            }
            return false;
        }
    }

    /// <summary>
    /// Unified serializer and safe WebView2 JSON message dispatcher replacing legacy ExecuteScriptAsync calls.
    /// </summary>
    public static class IpcMessenger
    {
        public static string Serialize<T>(T message) where T : OutboundMessageBase
        {
            if (message == null)
                throw new ArgumentNullException(nameof(message));

            return JsonSerializer.Serialize<object>(message, IpcJsonOptions.Default);
        }

        public static bool TryPost<T>(CoreWebView2 webView, T message) where T : OutboundMessageBase
        {
            if (webView == null || message == null)
                return false;

            try
            {
                string json = Serialize(message);
                webView.PostWebMessageAsJson(json);
                return true;
            }
            catch (ObjectDisposedException)
            {
                return false;
            }
            catch (InvalidOperationException ex)
            {
                StepViewerControl.Log($"IPC PostWebMessageAsJson skipped (WebView invalid state): {ex.Message}");
                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IPC PostWebMessageAsJson error ({message.Type}): {ex.Message}");
                return false;
            }
        }
    }

    #endregion
}
