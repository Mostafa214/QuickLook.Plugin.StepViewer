using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Encapsulates Capture Studio snapshot export security, text-artifact export (CSV/TXT/SVG),
    /// path traversal guards, PNG/WebP/JPEG/SVG/PDF magic-byte validation, Release targetPath gating,
    /// atomic file writing, and non-blocking async clipboard retry.
    /// </summary>
    public static class SnapshotExportService
    {
        /// <summary>
        /// Maximum decoded binary payload accepted over IPC (64 MB) to prevent OOM DoS.
        /// </summary>
        public const long MaxBase64PayloadBytes = 64L * 1024 * 1024;

        /// <summary>
        /// Maximum text artifact payload accepted by SAVE_FILE (16 MB).
        /// </summary>
        public const long MaxTextFilePayloadBytes = 16L * 1024 * 1024;

        /// <summary>
        /// Maximum plain-text clipboard payload accepted by COPY_TEXT (4 MB).
        /// </summary>
        public const int MaxClipboardTextChars = 4 * 1024 * 1024;

        public static readonly HashSet<string> AllowedSnapshotExtensions =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".png",
                ".webp",
                ".jpg",
                ".jpeg",
                ".svg",
                ".pdf"
            };

        public static readonly HashSet<string> AllowedModelExportExtensions =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".stl",
                ".obj",
                ".glb"
            };

        public static readonly HashSet<string> AllowedTextFileExtensions =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".csv",
                ".txt",
                ".svg"
            };

        public static readonly HashSet<string> DangerousFileExtensions =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".exe", ".dll", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".jse", ".wsf", ".wsh",
                ".hta", ".com", ".scr", ".msi", ".msp", ".pif", ".cpl", ".jar", ".reg", ".sys"
            };

        public static readonly HashSet<string> DosDeviceNames =
            new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "CON", "PRN", "AUX", "NUL",
                "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
                "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
            };

        /// <summary>
        /// Explicit internal test hook override for silent JS-supplied targetPath writes.
        /// In Release builds this defaults to false (disabled); in Debug builds it defaults to true
        /// for automated test harnesses unless explicitly overridden.
        /// </summary>
        internal static bool? AllowDirectTargetPathOverrideForTests { get; set; }

        internal static bool IsDirectTargetPathEnabledByBuildConfig
        {
            get
            {
#if DEBUG
                return true;
#else
                return false;
#endif
            }
        }

        internal static bool IsDirectTargetPathAllowed()
        {
            return AllowDirectTargetPathOverrideForTests ?? IsDirectTargetPathEnabledByBuildConfig;
        }

        /// <summary>
        /// Checks whether a file name uses a Windows reserved DOS device name, including
        /// multi-dot variants such as "CON.foo.png" or "NUL .bar.csv" where Windows still
        /// resolves the base segment before the first '.' as a device.
        /// </summary>
        public static bool IsDosDeviceName(string fileName)
        {
            if (string.IsNullOrWhiteSpace(fileName))
                return false;

            string baseName = Path.GetFileName(fileName.Trim());
            if (string.IsNullOrEmpty(baseName))
                return false;

            int firstDot = baseName.IndexOf('.');
            string firstSegment = firstDot >= 0 ? baseName.Substring(0, firstDot) : baseName;
            firstSegment = firstSegment.TrimEnd(' ');
            return DosDeviceNames.Contains(firstSegment);
        }

        public static bool IsValidSnapshotTargetPath(string path)
        {
            return TryValidateSnapshotTargetPath(path, out _);
        }

        public static bool TryValidateSnapshotTargetPath(string rawPath, out string validatedPath)
        {
            return TryValidateTargetPath(rawPath, AllowedSnapshotExtensions, out validatedPath);
        }

        public static bool TryValidateModelExportTargetPath(string rawPath, out string validatedPath)
        {
            return TryValidateTargetPath(rawPath, AllowedModelExportExtensions, out validatedPath);
        }

        public static bool TryValidateTextFileTargetPath(string rawPath, out string validatedPath)
        {
            return TryValidateTargetPath(rawPath, AllowedTextFileExtensions, out validatedPath);
        }

        private static bool TryValidateTargetPath(string rawPath, HashSet<string> allowedExtensions, out string validatedPath)
        {
            validatedPath = null;
            if (string.IsNullOrWhiteSpace(rawPath))
                return false;

            if (rawPath.EndsWith(".", StringComparison.Ordinal) || rawPath.EndsWith(" ", StringComparison.Ordinal))
                return false;

            string trimmed = rawPath.Trim();

            // 1. Check for illegal characters and control characters
            if (trimmed.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
                return false;

            foreach (char c in trimmed)
            {
                if (char.IsControl(c))
                    return false;
            }

            // 2. Reject directory traversal tokens
            if (trimmed.Contains(".."))
                return false;

            // 3. Reject UNC / network shares / device paths
            if (trimmed.StartsWith(@"\\", StringComparison.Ordinal) || trimmed.StartsWith("//", StringComparison.Ordinal))
                return false;

            // 4. Must be a rooted drive path: e.g. C:\...
            if (trimmed.Length < 4 || !char.IsLetter(trimmed[0]) || trimmed[1] != ':' || (trimmed[2] != '\\' && trimmed[2] != '/'))
                return false;

            // 5. Reject alternate data streams (colons beyond drive letter)
            if (trimmed.IndexOf(':', 2) >= 0)
                return false;

            // 6. Reject trailing dots or spaces
            if (trimmed.EndsWith(".", StringComparison.Ordinal) || trimmed.EndsWith(" ", StringComparison.Ordinal))
                return false;

            // 7. Canonicalize full path
            string fullPath;
            try
            {
                fullPath = Path.GetFullPath(trimmed);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Snapshot path canonicalization failed: {ex.Message}");
                return false;
            }

            if (fullPath.Contains(".."))
                return false;

            // 8. Validate file name and extension
            string fileName = Path.GetFileName(fullPath);
            if (string.IsNullOrWhiteSpace(fileName))
                return false;

            string ext = Path.GetExtension(fullPath);
            if (string.IsNullOrEmpty(ext) || !allowedExtensions.Contains(ext))
                return false;

            if (DangerousFileExtensions.Contains(ext))
                return false;

            // 9. Check for dangerous double extensions (e.g. payload.exe.png or payload.bat.jpg)
            string nameWithoutExt = Path.GetFileNameWithoutExtension(fullPath);
            string secondExt = Path.GetExtension(nameWithoutExt);
            if (!string.IsNullOrEmpty(secondExt) && DangerousFileExtensions.Contains(secondExt))
                return false;

            // 10. Check for DOS device names (including multi-dot CON.foo.png)
            if (IsDosDeviceName(fileName))
                return false;

            validatedPath = fullPath;
            return true;
        }

        public static string SanitizeSnapshotDefaultName(string rawName, string preferredFormat = null)
        {
            string fallbackExt = ResolveSnapshotExtension(rawName, preferredFormat);
            string fallbackName = "CAD_Snapshot" + fallbackExt;
            return SanitizeDefaultFileName(rawName, fallbackName, AllowedSnapshotExtensions, fallbackExt);
        }

        public static string SanitizeModelExportDefaultName(string rawName, string fallbackExtension = ".stl")
        {
            string ext = AllowedModelExportExtensions.Contains(fallbackExtension) ? fallbackExtension : ".stl";
            return SanitizeDefaultFileName(rawName, $"CAD_Model{ext}", AllowedModelExportExtensions, ext);
        }

        public static string SanitizeTextFileDefaultName(string rawName, string fallbackExtension = ".csv")
        {
            string ext = AllowedTextFileExtensions.Contains(fallbackExtension) ? fallbackExtension.ToLowerInvariant() : ".csv";
            return SanitizeDefaultFileName(rawName, $"CAD_Export{ext}", AllowedTextFileExtensions, ext);
        }

        private static string ResolveSnapshotExtension(string defaultName, string format)
        {
            if (!string.IsNullOrWhiteSpace(format))
            {
                string fmt = "." + format.Trim().TrimStart('.').ToLowerInvariant();
                if (fmt == ".jpeg") return ".jpg";
                if (AllowedSnapshotExtensions.Contains(fmt)) return fmt;
            }

            if (!string.IsNullOrWhiteSpace(defaultName))
            {
                string ext = Path.GetExtension(defaultName.Trim());
                if (!string.IsNullOrEmpty(ext) && AllowedSnapshotExtensions.Contains(ext))
                    return ext.ToLowerInvariant();
            }

            return ".png";
        }

        private static string SanitizeDefaultFileName(string rawName, string fallbackName, HashSet<string> allowedExtensions, string fallbackExtension)
        {
            if (string.IsNullOrWhiteSpace(rawName))
                return fallbackName;

            string fileName = Path.GetFileName(rawName.Trim());
            if (string.IsNullOrWhiteSpace(fileName))
                return fallbackName;

            char[] invalidChars = Path.GetInvalidFileNameChars();
            if (fileName.IndexOfAny(invalidChars) >= 0)
            {
                foreach (char c in invalidChars)
                    fileName = fileName.Replace(c, '_');
            }

            // Strip any control characters or path-traversal sequences
            fileName = fileName.Replace("..", "_");

            string ext = Path.GetExtension(fileName);
            if (!allowedExtensions.Contains(ext))
            {
                fileName = Path.ChangeExtension(fileName, fallbackExtension);
            }

            if (IsDosDeviceName(fileName))
            {
                fileName = "CAD_" + fileName;
            }

            return fileName;
        }

        /// <summary>
        /// Decodes a Base64 string or RFC 2397 data URL without running Regex over multi-MB strings,
        /// enforcing a strict maximum decoded byte limit before allocation.
        /// </summary>
        internal static bool TryDecodeBase64DataUrl(string rawData, long maxDecodedBytes, out byte[] decodedBytes, out string error)
        {
            decodedBytes = null;
            error = null;

            if (string.IsNullOrWhiteSpace(rawData))
            {
                error = "Empty payload.";
                return false;
            }

            string base64Part = rawData;
            if (rawData.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
            {
                int markerIdx = rawData.IndexOf(";base64,", StringComparison.OrdinalIgnoreCase);
                if (markerIdx < 0)
                {
                    error = "Unsupported data URL encoding (expected base64).";
                    return false;
                }
                base64Part = rawData.Substring(markerIdx + ";base64,".Length);
            }

            // Pre-check Base64 length before decoding to avoid multi-hundred-MB allocations
            long maxBase64Chars = ((maxDecodedBytes + 2) / 3) * 4 + 4;
            if (base64Part.Length > maxBase64Chars)
            {
                error = $"Payload exceeds maximum allowed size ({maxDecodedBytes / (1024 * 1024)} MB).";
                return false;
            }

            try
            {
                byte[] bytes = Convert.FromBase64String(base64Part);
                if (bytes.LongLength > maxDecodedBytes)
                {
                    error = $"Payload exceeds maximum allowed size ({maxDecodedBytes / (1024 * 1024)} MB).";
                    return false;
                }
                decodedBytes = bytes;
                return true;
            }
            catch (FormatException)
            {
                error = "Malformed Base64 payload.";
                return false;
            }
        }

        /// <summary>
        /// Strictly validates magic-byte / header signatures for PNG, WebP, JPEG, PDF, and SVG payloads.
        /// </summary>
        public static bool IsValidImageHeader(byte[] bytes)
        {
            return DetectSnapshotFormat(bytes) != null;
        }

        /// <summary>
        /// Detects the canonical Capture Studio format ("png", "webp", "jpeg", "pdf", "svg")
        /// from strict magic-byte headers, or returns null if unrecognized/malicious.
        /// </summary>
        public static string DetectSnapshotFormat(byte[] bytes)
        {
            if (bytes == null || bytes.Length < 3)
                return null;

            // PNG signature: 89 50 4E 47 0D 0A 1A 0A
            if (bytes.Length >= 8 &&
                bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
                bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A)
            {
                return "png";
            }

            // WebP RIFF container signature: "RIFF" (0..3) + size (4..7) + "WEBP" (8..11)
            if (bytes.Length >= 12 &&
                bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
                bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50)
            {
                return "webp";
            }

            // JPEG SOI + marker signature: FF D8 FF
            if (bytes.Length >= 3 &&
                bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF)
            {
                return "jpeg";
            }

            // PDF signature: %PDF- (25 50 44 46 2D)
            if (bytes.Length >= 5 &&
                bytes[0] == 0x25 && bytes[1] == 0x50 && bytes[2] == 0x44 && bytes[3] == 0x46 && bytes[4] == 0x2D)
            {
                return "pdf";
            }

            // SVG signature: UTF-8 text without null bytes containing an actual <svg root element
            // (rejects <!DOCTYPE html> and arbitrary <?xml> documents without <svg)
            if (IsValidSvgPayload(bytes))
            {
                return "svg";
            }

            return null;
        }

        internal static bool IsValidSvgPayload(byte[] bytes)
        {
            if (bytes == null || bytes.Length < 4)
                return false;

            int scanLen = Math.Min(bytes.Length, 1024);
            for (int i = 0; i < scanLen; i++)
            {
                if (bytes[i] == 0)
                    return false;
            }

            string prefix = Encoding.UTF8.GetString(bytes, 0, scanLen).TrimStart('\uFEFF', ' ', '\t', '\r', '\n');
            bool validProlog =
                prefix.StartsWith("<svg", StringComparison.OrdinalIgnoreCase) ||
                prefix.StartsWith("<?xml", StringComparison.OrdinalIgnoreCase) ||
                prefix.StartsWith("<!DOCTYPE svg", StringComparison.OrdinalIgnoreCase);

            if (!validProlog)
                return false;

            return prefix.IndexOf("<svg", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        internal static (string Title, string Filter, string DefaultExt) GetLockedSnapshotDialogConfig(string detectedFormat)
        {
            switch ((detectedFormat ?? string.Empty).ToLowerInvariant())
            {
                case "webp":
                    return ("Save CAD Capture Studio Image (WebP)", "WebP Image (*.webp)|*.webp", ".webp");
                case "jpeg":
                case "jpg":
                    return ("Save CAD Capture Studio Image (JPEG)", "JPEG Image (*.jpg;*.jpeg)|*.jpg;*.jpeg", ".jpg");
                case "svg":
                    return ("Save CAD Engineering Blueprint (SVG)", "Scalable Vector Graphics (*.svg)|*.svg", ".svg");
                case "pdf":
                    return ("Save CAD Engineering Drawing (PDF)", "PDF Document (*.pdf)|*.pdf", ".pdf");
                default:
                    return ("Save CAD Capture Studio Image (PNG)", "PNG Image (*.png)|*.png", ".png");
            }
        }

        internal static (string Title, string Filter, string DefaultExt) GetLockedModelDialogConfig(string format)
        {
            switch ((format ?? string.Empty).Trim().TrimStart('.').ToLowerInvariant())
            {
                case "glb":
                    return ("Export 3D Model as glTF Binary (GLB)", "glTF 2.0 Binary (*.glb)|*.glb", ".glb");
                case "obj":
                    return ("Export 3D Model as Wavefront OBJ", "Wavefront OBJ (*.obj)|*.obj", ".obj");
                default:
                    return ("Export 3D Model as Binary STL", "Binary STL (*.stl)|*.stl", ".stl");
            }
        }

        internal static (string Title, string Filter, string DefaultExt) GetLockedTextFileDialogConfig(string extension)
        {
            switch ((extension ?? string.Empty).ToLowerInvariant())
            {
                case ".svg":
                    return ("Save CAD Vector Drawing (SVG)", "Scalable Vector Graphics (*.svg)|*.svg", ".svg");
                case ".txt":
                    return ("Save Engineering Report (TXT)", "Text Document (*.txt)|*.txt", ".txt");
                default:
                    return ("Save Bill of Materials (CSV)", "Comma-Separated Values (*.csv)|*.csv", ".csv");
            }
        }

        private static bool IsExtensionValidForSnapshotFormat(string ext, string detectedFormat)
        {
            string normalizedExt = (ext ?? string.Empty).ToLowerInvariant();
            switch ((detectedFormat ?? string.Empty).ToLowerInvariant())
            {
                case "png": return normalizedExt == ".png";
                case "webp": return normalizedExt == ".webp";
                case "jpeg": return normalizedExt == ".jpg" || normalizedExt == ".jpeg";
                case "svg": return normalizedExt == ".svg";
                case "pdf": return normalizedExt == ".pdf";
                default: return false;
            }
        }

        internal static bool CanUseDialogOwnerWindow(Window ownerWindow)
        {
            return ownerWindow != null && ownerWindow.IsLoaded && ownerWindow.IsVisible;
        }

        /// <summary>
        /// Displays a WPF SaveFileDialog safely on the UI Dispatcher thread, guarding against
        /// unloaded/invisible owner windows and temporarily clearing Topmost so QuickLook's
        /// always-on-top preview window never obscures or blocks the Win32 Save dialog.
        /// </summary>
        public static bool? ShowSaveDialogSafe(Microsoft.Win32.SaveFileDialog sfd, Window ownerWindow)
        {
            if (sfd == null)
                return null;

            return ShowSaveDialogSafeCore(sfd, ownerWindow, owner => owner != null ? sfd.ShowDialog(owner) : sfd.ShowDialog());
        }

        internal static bool? ShowSaveDialogSafeCore(
            Microsoft.Win32.SaveFileDialog sfd,
            Window ownerWindow,
            Func<Window, bool?> showDialogInvoker)
        {
            if (sfd == null || showDialogInvoker == null)
                return null;

            var dispatcher = ownerWindow?.Dispatcher ?? Application.Current?.Dispatcher;
            if (dispatcher != null && !dispatcher.HasShutdownStarted && !dispatcher.HasShutdownFinished && !dispatcher.CheckAccess())
            {
                return dispatcher.Invoke(() => InvokeSaveDialogWithTopmostGuard(ownerWindow, showDialogInvoker));
            }

            return InvokeSaveDialogWithTopmostGuard(ownerWindow, showDialogInvoker);
        }

        private static bool? InvokeSaveDialogWithTopmostGuard(Window ownerWindow, Func<Window, bool?> showDialogInvoker)
        {
            bool canUseOwner = CanUseDialogOwnerWindow(ownerWindow);
            bool hadTopmost = ownerWindow != null && ownerWindow.Topmost;
            if (hadTopmost)
            {
                ownerWindow.Topmost = false;
            }

            try
            {
                return showDialogInvoker(canUseOwner ? ownerWindow : null);
            }
            finally
            {
                if (hadTopmost && ownerWindow != null)
                {
                    try
                    {
                        ownerWindow.Topmost = true;
                    }
                    catch (Exception ex)
                    {
                        StepViewerControl.Log($"Failed to restore owner window Topmost state: {ex.Message}");
                    }
                }
            }
        }

        public static bool HandleSaveSnapshot(SaveSnapshotMessage snap)
        {
            return HandleSaveSnapshot(null, null, snap);
        }

        public static bool HandleSaveSnapshot(Window ownerWindow, CoreWebView2 webView, SaveSnapshotMessage snap)
        {
            return HandleSaveSnapshotCoreAsync(ownerWindow, webView, snap, asyncIo: false).GetAwaiter().GetResult();
        }

        public static Task<bool> HandleSaveSnapshotAsync(Window ownerWindow, CoreWebView2 webView, SaveSnapshotMessage snap)
        {
            return HandleSaveSnapshotCoreAsync(ownerWindow, webView, snap, asyncIo: true);
        }

        private static async Task<bool> HandleSaveSnapshotCoreAsync(Window ownerWindow, CoreWebView2 webView, SaveSnapshotMessage snap, bool asyncIo)
        {
            if (snap == null || string.IsNullOrEmpty(snap.Data))
            {
                StepViewerControl.Log("[Security] Snapshot save rejected: empty payload.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Empty snapshot payload.", "error", snap?.RequestId));
                return false;
            }

            string defaultName = snap.DefaultName;
            string directTargetPath = snap.TargetPath;

            try
            {
                if (!TryDecodeBase64DataUrl(snap.Data, MaxBase64PayloadBytes, out byte[] imageBytes, out string decodeError))
                {
                    StepViewerControl.Log($"[Security] Snapshot payload rejected: {decodeError}");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: {decodeError}", "error", snap.RequestId));
                    return false;
                }

                string detectedFormat = DetectSnapshotFormat(imageBytes);
                if (detectedFormat == null)
                {
                    StepViewerControl.Log("[Security] Snapshot data rejected: invalid image/document header signature.");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Invalid image header signature.", "error", snap.RequestId));
                    return false;
                }

                // Direct write path (strictly gated behind #if DEBUG / explicit internal test hook)
                if (!string.IsNullOrEmpty(directTargetPath))
                {
                    if (!IsDirectTargetPathAllowed())
                    {
                        StepViewerControl.Log($"[Security] Direct snapshot targetPath write rejected by Release policy: {directTargetPath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Direct target path writes are disabled.", "error", snap.RequestId));
                        return false;
                    }

                    if (TryValidateSnapshotTargetPath(directTargetPath, out string safeTargetPath))
                    {
                        if (Directory.Exists(safeTargetPath) || File.Exists(safeTargetPath))
                        {
                            StepViewerControl.Log($"[Security] Snapshot direct target path rejected: file already exists at {safeTargetPath}");
                            IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File already exists: {Path.GetFileName(safeTargetPath)}", "error", snap.RequestId));
                            return false;
                        }

                        var parent = Path.GetDirectoryName(safeTargetPath);
                        if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent))
                            Directory.CreateDirectory(parent);

                        bool wrote = asyncIo
                            ? await Task.Run(() => TryWriteFileAtomicCreateNew(safeTargetPath, imageBytes))
                            : TryWriteFileAtomicCreateNew(safeTargetPath, imageBytes);

                        if (!wrote)
                        {
                            StepViewerControl.Log($"[Security] Snapshot atomic create rejected (already exists or locked): {safeTargetPath}");
                            IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File already exists: {Path.GetFileName(safeTargetPath)}", "error", snap.RequestId));
                            return false;
                        }

                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Saved: {Path.GetFileName(safeTargetPath)}", "success", snap.RequestId));
                        return true;
                    }
                    else
                    {
                        StepViewerControl.Log($"[Security] Snapshot direct target path rejected due to security policy: {directTargetPath}");
                        string directFileName = SafeExtractFileName(directTargetPath);
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: Invalid snapshot target path: {directFileName}", "error", snap.RequestId));
                        return false;
                    }
                }

                // Lock SaveFileDialog strictly to the actual encoded payload format (never save PNG bytes as .jpg)
                var dialogConfig = GetLockedSnapshotDialogConfig(detectedFormat);
                string safeDefaultName = SanitizeSnapshotDefaultName(defaultName, detectedFormat);
                if (!IsExtensionValidForSnapshotFormat(Path.GetExtension(safeDefaultName), detectedFormat))
                {
                    safeDefaultName = Path.ChangeExtension(safeDefaultName, dialogConfig.DefaultExt);
                }

                var sfd = new Microsoft.Win32.SaveFileDialog
                {
                    Title = dialogConfig.Title,
                    Filter = dialogConfig.Filter,
                    FilterIndex = 1,
                    FileName = safeDefaultName,
                    DefaultExt = dialogConfig.DefaultExt,
                    AddExtension = true,
                    OverwritePrompt = true
                };

                bool? dialogResult = ShowSaveDialogSafe(sfd, ownerWindow);
                if (dialogResult == true)
                {
                    string savePath = sfd.FileName;
                    string chosenExt = Path.GetExtension(savePath);
                    // Never mutate savePath with Path.ChangeExtension after ShowDialog() — that bypasses OverwritePrompt
                    if (!IsExtensionValidForSnapshotFormat(chosenExt, detectedFormat) || IsDosDeviceName(Path.GetFileName(savePath)))
                    {
                        StepViewerControl.Log($"[Security] Rejected mismatched or reserved snapshot save path: {savePath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File extension must match {dialogConfig.DefaultExt}.", "error", snap.RequestId));
                        return false;
                    }

                    if (asyncIo)
                    {
                        await Task.Run(() => File.WriteAllBytes(savePath, imageBytes));
                    }
                    else
                    {
                        File.WriteAllBytes(savePath, imageBytes);
                    }

                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Saved: {Path.GetFileName(savePath)}", "success", snap.RequestId));
                    return true;
                }

                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Failed to save snapshot file: {ex.Message}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Failed to save snapshot: {ex.Message}", "error", snap.RequestId));
                return false;
            }
        }

        /// <summary>
        /// Saves a text-based artifact (.csv, .txt, .svg) via a format-locked SaveFileDialog.
        /// Validates extension whitelist, DOS device names, payload size cap, and SVG root tag.
        /// </summary>
        public static async Task<bool> HandleSaveFileAsync(Window ownerWindow, CoreWebView2 webView, SaveFileMessage msg)
        {
            if (msg == null || string.IsNullOrEmpty(msg.Data))
            {
                StepViewerControl.Log("[Security] SAVE_FILE rejected: empty file payload.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Empty file payload.", "error", msg?.RequestId));
                return false;
            }

            if (!TryPrepareTextFilePayload(msg, out string safeDefaultName, out string ext, out byte[] fileBytes, out string error))
            {
                StepViewerControl.Log($"[Security] SAVE_FILE rejected: {error}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: {error}", "error", msg.RequestId));
                return false;
            }

            try
            {
                var dialogConfig = GetLockedTextFileDialogConfig(ext);
                var sfd = new Microsoft.Win32.SaveFileDialog
                {
                    Title = dialogConfig.Title,
                    Filter = dialogConfig.Filter,
                    FilterIndex = 1,
                    FileName = safeDefaultName,
                    DefaultExt = dialogConfig.DefaultExt,
                    AddExtension = true,
                    OverwritePrompt = true
                };

                bool? dialogResult = ShowSaveDialogSafe(sfd, ownerWindow);
                if (dialogResult == true)
                {
                    string savePath = sfd.FileName;
                    string chosenExt = Path.GetExtension(savePath);
                    if (!string.Equals(chosenExt, ext, StringComparison.OrdinalIgnoreCase) || IsDosDeviceName(Path.GetFileName(savePath)))
                    {
                        StepViewerControl.Log($"[Security] SAVE_FILE rejected mismatched/reserved path: {savePath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File extension must be {ext}.", "error", msg.RequestId));
                        return false;
                    }

                    await Task.Run(() => File.WriteAllBytes(savePath, fileBytes));
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Saved: {Path.GetFileName(savePath)}", "success", msg.RequestId));
                    return true;
                }

                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Failed to save file ({ext}): {ex.Message}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Failed to save file: {ex.Message}", "error", msg.RequestId));
                return false;
            }
        }

        /// <summary>
        /// Pure validation helper for SAVE_FILE messages (unit-testable without invoking SaveFileDialog).
        /// </summary>
        internal static bool TryPrepareTextFilePayload(
            SaveFileMessage msg,
            out string safeDefaultName,
            out string validatedExtension,
            out byte[] payloadBytes,
            out string error)
        {
            safeDefaultName = null;
            validatedExtension = null;
            payloadBytes = null;
            error = null;

            if (msg == null || string.IsNullOrWhiteSpace(msg.FileName))
            {
                error = "File name is required.";
                return false;
            }

            if (msg.Data == null)
            {
                error = "File content is required.";
                return false;
            }

            string rawName = msg.FileName.Trim();
            if (rawName.Contains("..") || rawName.IndexOfAny(new[] { '/', '\\', ':' }) >= 0)
            {
                error = "File name must not contain directory separators or traversal tokens.";
                return false;
            }

            string ext = Path.GetExtension(rawName)?.ToLowerInvariant();
            if (string.IsNullOrEmpty(ext) || !AllowedTextFileExtensions.Contains(ext))
            {
                error = $"Unsupported file extension '{ext ?? "(none)"}'. Allowed: .csv, .txt, .svg.";
                return false;
            }

            string nameWithoutExt = Path.GetFileNameWithoutExtension(rawName);
            string secondExt = Path.GetExtension(nameWithoutExt);
            if (!string.IsNullOrEmpty(secondExt) && DangerousFileExtensions.Contains(secondExt))
            {
                error = "Dangerous double file extension rejected.";
                return false;
            }

            if (IsDosDeviceName(rawName))
            {
                error = "Reserved Windows device file name rejected.";
                return false;
            }

            bool isBase64 = string.Equals(msg.Encoding, "base64", StringComparison.OrdinalIgnoreCase);
            if (isBase64)
            {
                if (!TryDecodeBase64DataUrl(msg.Data, MaxTextFilePayloadBytes, out payloadBytes, out error))
                    return false;
            }
            else
            {
                if (msg.Data.Length > MaxTextFilePayloadBytes)
                {
                    error = $"Text payload exceeds maximum allowed size ({MaxTextFilePayloadBytes / (1024 * 1024)} MB).";
                    return false;
                }

                payloadBytes = Encoding.UTF8.GetBytes(msg.Data);
                if (payloadBytes.LongLength > MaxTextFilePayloadBytes)
                {
                    error = $"Text payload exceeds maximum allowed size ({MaxTextFilePayloadBytes / (1024 * 1024)} MB).";
                    return false;
                }
            }

            if (ext == ".svg" && !IsValidSvgPayload(payloadBytes))
            {
                error = "Invalid SVG payload (missing <svg root element).";
                return false;
            }

            safeDefaultName = SanitizeTextFileDefaultName(rawName, ext);
            validatedExtension = ext;
            return true;
        }

        private const uint CfDib = 8;
        private const uint CfUnicodeText = 13;
        private const uint GmemMoveableZeroInit = 0x0042;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr hWndNewOwner);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool CloseClipboard();

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern uint RegisterClipboardFormat(string lpszFormat);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalFree(IntPtr hMem);

        private static IntPtr AllocClipboardGlobal(byte[] data)
        {
            if (data == null || data.Length == 0)
                return IntPtr.Zero;

            IntPtr hMem = GlobalAlloc(GmemMoveableZeroInit, (UIntPtr)data.Length);
            if (hMem == IntPtr.Zero)
                return IntPtr.Zero;

            IntPtr ptr = GlobalLock(hMem);
            if (ptr == IntPtr.Zero)
            {
                GlobalFree(hMem);
                return IntPtr.Zero;
            }

            try
            {
                Marshal.Copy(data, 0, ptr, data.Length);
            }
            finally
            {
                GlobalUnlock(hMem);
            }

            return hMem;
        }

        private static bool TryWriteWin32Clipboard(params (uint Format, byte[] Data)[] entries)
        {
            if (entries == null || entries.Length == 0)
                return false;

            if (!OpenClipboard(IntPtr.Zero))
                return false;

            try
            {
                if (!EmptyClipboard())
                    return false;

                bool primaryWritten = false;
                for (int i = 0; i < entries.Length; i++)
                {
                    uint format = entries[i].Format;
                    byte[] data = entries[i].Data;
                    if (format == 0 || data == null || data.Length == 0)
                        continue;

                    IntPtr hMem = AllocClipboardGlobal(data);
                    if (hMem == IntPtr.Zero)
                        continue;

                    IntPtr handle = SetClipboardData(format, hMem);
                    if (handle == IntPtr.Zero)
                    {
                        GlobalFree(hMem);
                    }
                    else if (i == 0)
                    {
                        primaryWritten = true;
                    }
                }

                return primaryWritten;
            }
            finally
            {
                CloseClipboard();
            }
        }

        private static bool TrySetClipboardTextWin32(string text)
        {
            if (string.IsNullOrEmpty(text))
                return false;

            byte[] raw = Encoding.Unicode.GetBytes(text);
            byte[] terminated = new byte[raw.Length + 2];
            Buffer.BlockCopy(raw, 0, terminated, 0, raw.Length);
            return TryWriteWin32Clipboard((CfUnicodeText, terminated));
        }

        internal static bool TrySetClipboardImageWin32(BitmapSource bitmap, byte[] rawBytes, string detectedFormat)
        {
            if (bitmap == null || bitmap.PixelWidth <= 0 || bitmap.PixelHeight <= 0)
                return false;

            BitmapSource bgra = bitmap.Format == PixelFormats.Bgra32
                ? bitmap
                : new FormatConvertedBitmap(bitmap, PixelFormats.Bgra32, null, 0);

            int width = bgra.PixelWidth;
            int height = bgra.PixelHeight;
            long stride64 = (long)width * 4L;
            long pixelBytes64 = stride64 * height;
            if (stride64 <= 0 || pixelBytes64 <= 0 || pixelBytes64 > MaxBase64PayloadBytes)
                return false;

            int stride = (int)stride64;
            int pixelBytes = (int)pixelBytes64;
            byte[] pixels = new byte[pixelBytes];
            bgra.CopyPixels(pixels, stride, 0);

            byte[] dib = new byte[40 + pixelBytes];
            BitConverter.GetBytes(40).CopyTo(dib, 0);
            BitConverter.GetBytes(width).CopyTo(dib, 4);
            BitConverter.GetBytes(height).CopyTo(dib, 8);
            BitConverter.GetBytes((short)1).CopyTo(dib, 12);
            BitConverter.GetBytes((short)32).CopyTo(dib, 14);
            BitConverter.GetBytes(0).CopyTo(dib, 16);
            BitConverter.GetBytes(pixelBytes).CopyTo(dib, 20);

            for (int y = 0; y < height; y++)
            {
                Buffer.BlockCopy(pixels, (height - 1 - y) * stride, dib, 40 + (y * stride), stride);
            }

            if (string.Equals(detectedFormat, "png", StringComparison.OrdinalIgnoreCase) && rawBytes != null && rawBytes.Length > 0)
            {
                uint cfPng = RegisterClipboardFormat("PNG");
                if (cfPng != 0)
                    return TryWriteWin32Clipboard((CfDib, dib), (cfPng, rawBytes));
            }

            return TryWriteWin32Clipboard((CfDib, dib));
        }

        private static async Task<bool> CopyToClipboardWithFallbackAsync(
            Action wpfAction,
            Func<bool> win32Fallback,
            string successToast,
            string successLog,
            string failureLogPrefix,
            CoreWebView2 webView,
            string requestId)
        {
            const int maxAttempts = 5;
            for (int attempt = 0; attempt < maxAttempts; attempt++)
            {
                try
                {
                    ExecuteOnStaThread(wpfAction);
                    if (!string.IsNullOrEmpty(successLog))
                        StepViewerControl.Log(successLog);
                    IpcMessenger.TryPost(webView, HostToastMessage.Create(successToast, "success", requestId));
                    return true;
                }
                catch (COMException ex)
                {
                    bool fallbackOk = false;
                    try
                    {
                        ExecuteOnStaThread(() => fallbackOk = win32Fallback());
                    }
                    catch (Exception fbEx)
                    {
                        StepViewerControl.Log($"{failureLogPrefix} Win32 fallback error: {fbEx.Message}");
                    }

                    if (fallbackOk)
                    {
                        if (!string.IsNullOrEmpty(successLog))
                            StepViewerControl.Log($"{successLog} (Win32 fallback)");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create(successToast, "success", requestId));
                        return true;
                    }

                    if (attempt == maxAttempts - 1)
                    {
                        StepViewerControl.Log($"{failureLogPrefix} failed after {maxAttempts} attempts: {ex.Message}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create("Clipboard busy. Please try copying again.", "error", requestId));
                        return false;
                    }
                    await Task.Delay(60);
                }
            }

            return false;
        }

        private static void ExecuteOnStaThread(Action action)
        {
            if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA)
            {
                action();
                return;
            }

            Exception captured = null;
            var staThread = new Thread(() =>
            {
                try
                {
                    action();
                }
                catch (Exception ex)
                {
                    captured = ex;
                }
            });
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.IsBackground = true;
            staThread.Start();
            staThread.Join();

            if (captured != null)
            {
                ExceptionDispatchInfo.Capture(captured).Throw();
            }
        }

        /// <summary>
        /// Copies plain text to the Windows Clipboard using non-blocking async retries
        /// and reports status via HostToastMessage.
        /// </summary>
        public static async Task<bool> HandleCopyTextAsync(CopyTextMessage msg, CoreWebView2 webView = null)
        {
            if (msg == null || string.IsNullOrEmpty(msg.Text))
            {
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Nothing to copy to clipboard.", "error", msg?.RequestId));
                return false;
            }

            if (msg.Text.Length > MaxClipboardTextChars)
            {
                StepViewerControl.Log($"[Security] COPY_TEXT rejected: payload length {msg.Text.Length} exceeds limit.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Text too large to copy to clipboard.", "error", msg.RequestId));
                return false;
            }

            try
            {
                return await CopyToClipboardWithFallbackAsync(
                    () => Clipboard.SetText(msg.Text, TextDataFormat.UnicodeText),
                    () => TrySetClipboardTextWin32(msg.Text),
                    "Copied to clipboard.",
                    null,
                    "Clipboard text copy",
                    webView,
                    msg.RequestId);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Clipboard text copy error: {ex.Message}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Clipboard copy failed: {ex.Message}", "error", msg.RequestId));
                return false;
            }
        }

        /// <summary>
        /// Copies a snapshot image to the Windows Clipboard using non-blocking async Task.Delay retries
        /// instead of blocking the WPF UI thread with Thread.Sleep. Gracefully rejects/reports WebP or
        /// missing WIC codecs via HostToastMessage instead of crashing silently.
        /// </summary>
        public static async Task<bool> HandleCopySnapshotAsync(CopySnapshotMessage copySnap, CoreWebView2 webView = null)
        {
            if (copySnap == null || string.IsNullOrEmpty(copySnap.Data))
            {
                StepViewerControl.Log("[Security] Clipboard snapshot rejected: empty payload.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Empty clipboard image payload.", "error", copySnap?.RequestId));
                return false;
            }

            try
            {
                if (!TryDecodeBase64DataUrl(copySnap.Data, MaxBase64PayloadBytes, out byte[] imageBytes, out string decodeError))
                {
                    StepViewerControl.Log($"[Security] Clipboard snapshot rejected: {decodeError}");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: {decodeError}", "error", copySnap.RequestId));
                    return false;
                }

                string detectedFormat = DetectSnapshotFormat(imageBytes);
                if (detectedFormat == null)
                {
                    StepViewerControl.Log("[Security] Clipboard snapshot rejected: invalid image header signature.");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Invalid clipboard image signature.", "error", copySnap.RequestId));
                    return false;
                }

                if (detectedFormat != "png" && detectedFormat != "jpeg")
                {
                    StepViewerControl.Log($"[Clipboard] Unsupported clipboard raster format '{detectedFormat}'; PNG/JPEG required for Windows DIB clipboard.");
                    IpcMessenger.TryPost(
                        webView,
                        HostToastMessage.Create($"Clipboard image copy requires PNG or JPEG (received {detectedFormat.ToUpperInvariant()}).", "error", copySnap.RequestId));
                    return false;
                }

                BitmapImage bitmap;
                try
                {
                    bitmap = new BitmapImage();
                    using (var ms = new MemoryStream(imageBytes))
                    {
                        bitmap.BeginInit();
                        bitmap.CacheOption = BitmapCacheOption.OnLoad;
                        bitmap.StreamSource = ms;
                        bitmap.EndInit();
                    }
                    bitmap.Freeze();
                }
                catch (Exception decodeEx)
                {
                    StepViewerControl.Log($"Clipboard image decode error ({detectedFormat}): {decodeEx.Message}");
                    IpcMessenger.TryPost(
                        webView,
                        HostToastMessage.Create($"Unable to decode {detectedFormat.ToUpperInvariant()} image for clipboard.", "error", copySnap.RequestId));
                    return false;
                }

                return await CopyToClipboardWithFallbackAsync(
                    () => Clipboard.SetImage(bitmap),
                    () => TrySetClipboardImageWin32(bitmap, imageBytes, detectedFormat),
                    "Snapshot copied to clipboard.",
                    "Copied high-res CAD export image directly to Windows Clipboard.",
                    "Clipboard copy",
                    webView,
                    copySnap.RequestId);
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Clipboard copy error: {ex.Message}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Clipboard copy failed: {ex.Message}", "error", copySnap.RequestId));
            }

            return false;
        }

        public static bool IsValidModelExportPayload(string formatOrExt, byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0 || string.IsNullOrWhiteSpace(formatOrExt))
                return false;

            string fmt = formatOrExt.Trim().TrimStart('.').ToLowerInvariant();
            if (fmt == "stl")
            {
                if (bytes.Length >= 84)
                {
                    uint count = (uint)(bytes[80] | (bytes[81] << 8) | (bytes[82] << 16) | (bytes[83] << 24));
                    long expectedSize = 84L + 50L * count;
                    if (expectedSize == bytes.Length)
                        return true;
                }

                string head = Encoding.ASCII.GetString(bytes, 0, Math.Min(bytes.Length, 64)).TrimStart();
                return head.StartsWith("solid", StringComparison.OrdinalIgnoreCase);
            }

            if (fmt == "glb")
            {
                if (bytes.Length < 12)
                    return false;

                bool magicOk = bytes[0] == 0x67 && bytes[1] == 0x6C && bytes[2] == 0x54 && bytes[3] == 0x46;
                uint version = (uint)(bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24));
                return magicOk && version == 2;
            }

            if (fmt == "obj")
            {
                for (int i = 0; i < Math.Min(bytes.Length, 4096); i++)
                {
                    if (bytes[i] == 0)
                        return false;
                }
                return true;
            }

            return false;
        }

        public static bool HandleExportModel(ExportModelMessage msg)
        {
            return HandleExportModel(null, null, msg);
        }

        public static bool HandleExportModel(Window ownerWindow, CoreWebView2 webView, ExportModelMessage msg)
        {
            return HandleExportModelCoreAsync(ownerWindow, webView, msg, asyncIo: false).GetAwaiter().GetResult();
        }

        public static Task<bool> HandleExportModelAsync(Window ownerWindow, CoreWebView2 webView, ExportModelMessage msg)
        {
            return HandleExportModelCoreAsync(ownerWindow, webView, msg, asyncIo: true);
        }

        private static async Task<bool> HandleExportModelCoreAsync(Window ownerWindow, CoreWebView2 webView, ExportModelMessage msg, bool asyncIo)
        {
            if (msg == null || string.IsNullOrEmpty(msg.Data))
            {
                StepViewerControl.Log("[Security] Model export rejected: empty payload.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Empty 3D model export payload.", "error", msg?.RequestId));
                return false;
            }

            string format = (msg.Format ?? "stl").Trim().TrimStart('.').ToLowerInvariant();
            string ext = "." + format;
            if (!AllowedModelExportExtensions.Contains(ext))
            {
                StepViewerControl.Log($"[Security] Model export rejected: unsupported format '{format}'.");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: Unsupported export format '{format}'.", "error", msg.RequestId));
                return false;
            }

            try
            {
                if (!TryDecodeBase64DataUrl(msg.Data, MaxBase64PayloadBytes, out byte[] modelBytes, out string decodeError))
                {
                    StepViewerControl.Log($"[Security] Model export payload rejected: {decodeError}");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: {decodeError}", "error", msg.RequestId));
                    return false;
                }

                if (!IsValidModelExportPayload(format, modelBytes))
                {
                    StepViewerControl.Log($"[Security] Model export rejected: invalid {format.ToUpperInvariant()} payload signature.");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: Invalid {format.ToUpperInvariant()} export payload.", "error", msg.RequestId));
                    return false;
                }

                if (!string.IsNullOrEmpty(msg.TargetPath))
                {
                    if (!IsDirectTargetPathAllowed())
                    {
                        StepViewerControl.Log($"[Security] Direct model export targetPath write rejected by Release policy: {msg.TargetPath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Direct target path writes are disabled.", "error", msg.RequestId));
                        return false;
                    }

                    if (!TryValidateModelExportTargetPath(msg.TargetPath, out string safeTargetPath))
                    {
                        StepViewerControl.Log($"[Security] Model export target path rejected: {msg.TargetPath}");
                        return false;
                    }

                    if (Directory.Exists(safeTargetPath) || File.Exists(safeTargetPath))
                    {
                        StepViewerControl.Log($"[Security] Model export target path rejected: file already exists at {safeTargetPath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File already exists: {Path.GetFileName(safeTargetPath)}", "error", msg.RequestId));
                        return false;
                    }

                    var parent = Path.GetDirectoryName(safeTargetPath);
                    if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent))
                        Directory.CreateDirectory(parent);

                    bool wrote = asyncIo
                        ? await Task.Run(() => TryWriteFileAtomicCreateNew(safeTargetPath, modelBytes))
                        : TryWriteFileAtomicCreateNew(safeTargetPath, modelBytes);

                    if (!wrote)
                    {
                        StepViewerControl.Log($"[Security] Model export atomic create rejected: {safeTargetPath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File already exists: {Path.GetFileName(safeTargetPath)}", "error", msg.RequestId));
                        return false;
                    }

                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Exported: {Path.GetFileName(safeTargetPath)}", "success", msg.RequestId));
                    return true;
                }

                // Lock SaveFileDialog strictly to the encoded model format (never save STL bytes as .obj)
                var dialogConfig = GetLockedModelDialogConfig(format);
                string safeDefaultName = SanitizeModelExportDefaultName(msg.DefaultName, ext);
                if (!string.Equals(Path.GetExtension(safeDefaultName), ext, StringComparison.OrdinalIgnoreCase))
                {
                    safeDefaultName = Path.ChangeExtension(safeDefaultName, ext);
                }

                var sfd = new Microsoft.Win32.SaveFileDialog
                {
                    Title = dialogConfig.Title,
                    Filter = dialogConfig.Filter,
                    FilterIndex = 1,
                    FileName = safeDefaultName,
                    DefaultExt = dialogConfig.DefaultExt,
                    AddExtension = true,
                    OverwritePrompt = true
                };

                bool? dialogResult = ShowSaveDialogSafe(sfd, ownerWindow);
                if (dialogResult == true)
                {
                    string savePath = sfd.FileName;
                    string chosenExt = Path.GetExtension(savePath);
                    // Never mutate savePath with Path.ChangeExtension after ShowDialog()
                    if (!string.Equals(chosenExt, ext, StringComparison.OrdinalIgnoreCase) || IsDosDeviceName(Path.GetFileName(savePath)))
                    {
                        StepViewerControl.Log($"[Security] Model export rejected mismatched or reserved path: {savePath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File extension must match {ext}.", "error", msg.RequestId));
                        return false;
                    }

                    if (asyncIo)
                    {
                        await Task.Run(() => File.WriteAllBytes(savePath, modelBytes));
                    }
                    else
                    {
                        File.WriteAllBytes(savePath, modelBytes);
                    }

                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Exported: {Path.GetFileName(savePath)}", "success", msg.RequestId));
                    return true;
                }

                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Failed to export 3D model: {ex.Message}");
                IpcMessenger.TryPost(webView, HostToastMessage.Create($"Failed to export 3D model: {ex.Message}", "error", msg.RequestId));
                return false;
            }
        }

        private static bool TryWriteFileAtomicCreateNew(string path, byte[] bytes)
        {
            try
            {
                using (var fs = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.Write(bytes, 0, bytes.Length);
                    fs.Flush();
                }
                return true;
            }
            catch (IOException)
            {
                return false;
            }
        }

        private static string SafeExtractFileName(string rawPath)
        {
            try
            {
                return Path.GetFileName(rawPath);
            }
            catch (ArgumentException)
            {
                return rawPath;
            }
        }
    }
}
