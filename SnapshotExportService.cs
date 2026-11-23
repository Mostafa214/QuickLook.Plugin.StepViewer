using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;

namespace QuickLook.Plugin.StepViewer
{
    /// <summary>
    /// Encapsulates Capture Studio snapshot export security, path traversal guards,
    /// PNG/WebP/JPEG/SVG/PDF magic-byte validation, Release targetPath gating,
    /// atomic file writing, and non-blocking async clipboard retry.
    /// </summary>
    public static class SnapshotExportService
    {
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

            // 10. Check for DOS device names
            if (DosDeviceNames.Contains(nameWithoutExt))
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

            string ext = Path.GetExtension(fileName);
            if (!allowedExtensions.Contains(ext))
            {
                fileName = Path.ChangeExtension(fileName, fallbackExtension);
            }

            string nameOnly = Path.GetFileNameWithoutExtension(fileName);
            if (DosDeviceNames.Contains(nameOnly))
            {
                fileName = "CAD_" + fileName;
            }

            return fileName;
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

            // SVG signature: UTF-8 text without null bytes starting with <svg, <?xml, or <!DOCTYPE
            if (bytes.Length >= 4)
            {
                int scanLen = Math.Min(bytes.Length, 256);
                for (int i = 0; i < scanLen; i++)
                {
                    if (bytes[i] == 0)
                        return null;
                }

                string prefix = Encoding.UTF8.GetString(bytes, 0, scanLen).TrimStart('\uFEFF', ' ', '\t', '\r', '\n');
                if (prefix.StartsWith("<svg", StringComparison.OrdinalIgnoreCase) ||
                    prefix.StartsWith("<?xml", StringComparison.OrdinalIgnoreCase) ||
                    prefix.StartsWith("<!DOCTYPE", StringComparison.OrdinalIgnoreCase))
                {
                    return "svg";
                }
            }

            return null;
        }

        public static bool HandleSaveSnapshot(SaveSnapshotMessage snap)
        {
            return HandleSaveSnapshot(null, null, snap);
        }

        public static bool HandleSaveSnapshot(Window ownerWindow, CoreWebView2 webView, SaveSnapshotMessage snap)
        {
            if (snap == null || string.IsNullOrEmpty(snap.Data)) return false;

            string dataUrl = snap.Data;
            string defaultName = snap.DefaultName;
            string directTargetPath = snap.TargetPath;

            try
            {
                string base64Data = Regex.Replace(dataUrl, @"^data:(image\/[a-zA-Z0-9\+\-\.]+|application\/pdf|application\/octet-stream);base64,", "");
                byte[] imageBytes = Convert.FromBase64String(base64Data);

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

                        if (!TryWriteFileAtomicCreateNew(safeTargetPath, imageBytes))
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

                // Safe interactive SaveFileDialog supporting PNG, WebP, JPEG, SVG, PDF
                string preferredExt = ResolveSnapshotExtension(defaultName, !string.IsNullOrEmpty(snap.Format) ? snap.Format : detectedFormat);
                string safeDefaultName = SanitizeSnapshotDefaultName(defaultName, preferredExt);
                var dialogConfig = GetSnapshotDialogConfig(preferredExt);

                var sfd = new Microsoft.Win32.SaveFileDialog
                {
                    Title = dialogConfig.Title,
                    Filter = "PNG Image (*.png)|*.png|WebP Image (*.webp)|*.webp|JPEG Image (*.jpg;*.jpeg)|*.jpg;*.jpeg|Scalable Vector Graphics (*.svg)|*.svg|PDF Document (*.pdf)|*.pdf|All Supported Formats (*.png;*.webp;*.jpg;*.jpeg;*.svg;*.pdf)|*.png;*.webp;*.jpg;*.jpeg;*.svg;*.pdf",
                    FilterIndex = dialogConfig.FilterIndex,
                    FileName = safeDefaultName,
                    DefaultExt = preferredExt,
                    AddExtension = true
                };

                bool? dialogResult = ownerWindow != null ? sfd.ShowDialog(ownerWindow) : sfd.ShowDialog();
                if (dialogResult == true)
                {
                    string savePath = sfd.FileName;
                    string ext = Path.GetExtension(savePath);
                    if (!AllowedSnapshotExtensions.Contains(ext))
                    {
                        savePath = Path.ChangeExtension(savePath, preferredExt);
                    }

                    File.WriteAllBytes(savePath, imageBytes);
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Saved: {Path.GetFileName(savePath)}", "success", snap.RequestId));
                    return true;
                }

                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Failed to save snapshot file: {ex.Message}");
                if (ownerWindow != null)
                {
                    MessageBox.Show($"Failed to save snapshot file:\n{ex.Message}", "QuickLook STEP Viewer", MessageBoxButton.OK, MessageBoxImage.Error);
                }
                return false;
            }
        }

        private static (string Title, int FilterIndex) GetSnapshotDialogConfig(string ext)
        {
            switch ((ext ?? ".png").ToLowerInvariant())
            {
                case ".webp":
                    return ("Save CAD Capture Studio Image (WebP)", 2);
                case ".jpg":
                case ".jpeg":
                    return ("Save CAD Capture Studio Image (JPEG)", 3);
                case ".svg":
                    return ("Save CAD Engineering Blueprint (SVG)", 4);
                case ".pdf":
                    return ("Save CAD Engineering Drawing (PDF)", 5);
                default:
                    return ("Save CAD Capture Studio Image (PNG)", 1);
            }
        }

        /// <summary>
        /// Copies a snapshot image to the Windows Clipboard using non-blocking async Task.Delay retries
        /// instead of blocking the WPF UI thread with Thread.Sleep.
        /// </summary>
        public static async Task<bool> HandleCopySnapshotAsync(CopySnapshotMessage copySnap, CoreWebView2 webView = null)
        {
            if (copySnap == null || string.IsNullOrEmpty(copySnap.Data))
                return false;

            try
            {
                string base64Data = Regex.Replace(copySnap.Data, @"^data:image\/[a-zA-Z0-9\+\-\.]+;base64,", "");
                byte[] imageBytes = Convert.FromBase64String(base64Data);
                if (!IsValidImageHeader(imageBytes))
                {
                    StepViewerControl.Log("[Security] Clipboard snapshot rejected: invalid image header signature.");
                    IpcMessenger.TryPost(webView, HostToastMessage.Create("Error: Invalid clipboard image signature.", "error", copySnap.RequestId));
                    return false;
                }

                var bitmap = new BitmapImage();
                using (var ms = new MemoryStream(imageBytes))
                {
                    bitmap.BeginInit();
                    bitmap.CacheOption = BitmapCacheOption.OnLoad;
                    bitmap.StreamSource = ms;
                    bitmap.EndInit();
                }
                bitmap.Freeze();

                const int maxAttempts = 4;
                for (int attempt = 0; attempt < maxAttempts; attempt++)
                {
                    try
                    {
                        Clipboard.SetImage(bitmap);
                        StepViewerControl.Log("Copied high-res CAD export image directly to Windows Clipboard.");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create("Snapshot copied to clipboard.", "success", copySnap.RequestId));
                        return true;
                    }
                    catch (COMException ex)
                    {
                        if (attempt == maxAttempts - 1)
                        {
                            StepViewerControl.Log($"Clipboard copy failed after {maxAttempts} attempts: {ex.Message}");
                            IpcMessenger.TryPost(webView, HostToastMessage.Create("Clipboard busy. Please try copying again.", "error", copySnap.RequestId));
                            return false;
                        }
                        await Task.Delay(60);
                    }
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Clipboard copy error: {ex.Message}");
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
            if (msg == null || string.IsNullOrEmpty(msg.Data))
                return false;

            string format = (msg.Format ?? "stl").Trim().TrimStart('.').ToLowerInvariant();
            string ext = "." + format;
            if (!AllowedModelExportExtensions.Contains(ext))
                return false;

            try
            {
                string base64Data = Regex.Replace(msg.Data, @"^data:[^;]+;base64,", "");
                byte[] modelBytes = Convert.FromBase64String(base64Data);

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

                    if (!TryWriteFileAtomicCreateNew(safeTargetPath, modelBytes))
                    {
                        StepViewerControl.Log($"[Security] Model export atomic create rejected: {safeTargetPath}");
                        IpcMessenger.TryPost(webView, HostToastMessage.Create($"Error: File already exists: {Path.GetFileName(safeTargetPath)}", "error", msg.RequestId));
                        return false;
                    }

                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Exported: {Path.GetFileName(safeTargetPath)}", "success", msg.RequestId));
                    return true;
                }

                string safeDefaultName = SanitizeModelExportDefaultName(msg.DefaultName, ext);
                string title = format == "glb" ? "Export 3D Model as glTF Binary (GLB)" : (format == "obj" ? "Export 3D Model as Wavefront OBJ" : "Export 3D Model as Binary STL");
                var sfd = new Microsoft.Win32.SaveFileDialog
                {
                    Title = title,
                    Filter = "Binary STL (*.stl)|*.stl|Wavefront OBJ (*.obj)|*.obj|glTF 2.0 Binary (*.glb)|*.glb",
                    FilterIndex = format == "obj" ? 2 : (format == "glb" ? 3 : 1),
                    FileName = safeDefaultName,
                    DefaultExt = ext,
                    AddExtension = true
                };

                bool? dialogResult = ownerWindow != null ? sfd.ShowDialog(ownerWindow) : sfd.ShowDialog();
                if (dialogResult == true)
                {
                    string savePath = sfd.FileName;
                    string chosenExt = Path.GetExtension(savePath);
                    if (!AllowedModelExportExtensions.Contains(chosenExt))
                    {
                        savePath = Path.ChangeExtension(savePath, ext);
                    }

                    File.WriteAllBytes(savePath, modelBytes);
                    IpcMessenger.TryPost(webView, HostToastMessage.Create($"Exported: {Path.GetFileName(savePath)}", "success", msg.RequestId));
                    return true;
                }

                return false;
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Failed to export 3D model: {ex.Message}");
                if (ownerWindow != null)
                {
                    MessageBox.Show($"Failed to export 3D model:\n{ex.Message}", "QuickLook STEP Viewer", MessageBoxButton.OK, MessageBoxImage.Error);
                }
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
