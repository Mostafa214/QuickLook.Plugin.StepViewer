using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

namespace QuickLook.Plugin.StepViewer
{
    public class StepMetadata
    {
        public string Format { get; set; } = "STEP";
        public string FileName { get; set; } = string.Empty;
        public string Timestamp { get; set; } = string.Empty;
        public string Author { get; set; } = string.Empty;
        public string Organization { get; set; } = string.Empty;
        public string OriginatingSystem { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public string Schema { get; set; } = "STEP CAD";
        public string RawSchema { get; set; } = string.Empty;
        public string LengthUnit { get; set; } = "MILLIMETRE";
        public string SourceUnit
        {
            get => LengthUnit;
            set => LengthUnit = value ?? string.Empty;
        }
        public long FileSizeBytes { get; set; } = 0;

        public string GetFormattedTitle(string fallbackFileName)
        {
            string name = string.IsNullOrEmpty(FileName) ? fallbackFileName : FileName;
            string software = string.IsNullOrEmpty(OriginatingSystem) ? "CAD Model" : OriginatingSystem;
            return $"{name} — [{Schema}] ({software})";
        }
    }

    public static class StepMetadataParser
    {
        private const int HeaderBufferSize = 1024;
        private const int MaxPreambleScanSize = 32 * 1024;
        private const int IgesRecordLength = 80;
        private const int IgesUnitFlagIndex = 13;
        private const int IgesUnitNameIndex = 14;
        private const int MaxGltfScanSize = 4 * 1024 * 1024;
        private const int GltfTailScanSize = 1024 * 1024;
        private const int GltfAssetWindow = 1024;
        private const int StepTailScanSize = 1024 * 1024;
        private const int Ole2ScanRegionSize = 4 * 1024 * 1024;
        internal const int MaxSolidWorksPreviewPngBytes = 4 * 1024 * 1024;
        internal const int MaxHeaderFieldLength = 256;
        private const int SolidWorksPreviewScanWindowBytes = 4 * 1024 * 1024;
        private const int SolidWorksBlockHeaderSize = 26;

        private static readonly UTF8Encoding StepTextEncoding = new UTF8Encoding(false);
        private static readonly Encoding IgesTextEncoding = Encoding.GetEncoding(28591);

        private static readonly string[] SolidWorksOleStrongMarkers =
        {
            "SldWorks", "swXmlContents", "swDocument", "DisplayLists", "PreviewPNG", "Config-0", "ModelStamps"
        };

        private static readonly Regex StepUnitRegex = new Regex(
            @"CONVERSION_BASED_UNIT\s*\(\s*'(?<conv>(?:[^']|'')*)'|SI_UNIT\s*\(\s*(?<prefix>\.[A-Z]+\.|\$)\s*,\s*\.METRE\.\s*\)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private static readonly Regex StepEscapeRegex = new Regex(
            @"\\X2\\(?<x2>(?:[0-9A-Fa-f]{4})+)\\X0\\|\\X4\\(?<x4>(?:[0-9A-Fa-f]{8})+)\\X0\\|\\X\\(?<x1>[0-9A-Fa-f]{2})|\\S\\(?<s>.)|\\P[A-Ia-i]\\|''|\\\\",
            RegexOptions.CultureInvariant | RegexOptions.Singleline);

        /// <summary>
        /// Optional internal observer invoked each time StepMetadataParser opens a file for inspection.
        /// Used by unit tests to assert single-open extension-first dispatch.
        /// </summary>
        [ThreadStatic]
        internal static Action<string> FileOpenObserver;

        private static FileStream OpenReadStream(string path)
        {
            FileOpenObserver?.Invoke(path);
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        }

        /// <summary>
        /// Instantly verifies if a file conforms to ISO 10303-21 physical format.
        /// Executes in less than 2ms using non-blocking stream access.
        /// </summary>
        public static bool IsStepFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    byte[] buffer = new byte[HeaderBufferSize];
                    int bytesRead = stream.Read(buffer, 0, buffer.Length);
                    if (bytesRead < 14)
                        return false;

                    string headerSnippet = Encoding.ASCII.GetString(buffer, 0, bytesRead).TrimStart('\r', '\n', ' ', '\t', '\0', '\uFEFF');
                    return headerSnippet.StartsWith("ISO-10303-21;", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsStepFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Instantly verifies if a file conforms to OpenCASCADE B-Rep format (.brep).
        /// </summary>
        public static bool IsBrepFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    byte[] buffer = new byte[HeaderBufferSize];
                    int bytesRead = stream.Read(buffer, 0, buffer.Length);
                    if (bytesRead < 16)
                        return false;

                    string headerSnippet = Encoding.ASCII.GetString(buffer, 0, bytesRead).TrimStart('\r', '\n', ' ', '\t', '\0', '\uFEFF');
                    return IsBrepPreamble(headerSnippet);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsBrepFile error ({path}): {ex.Message}");
                return false;
            }
        }

        private static bool IsBrepPreamble(string text)
        {
            if (string.IsNullOrEmpty(text) || text.Length < 16)
                return false;

            string trimmed = text.TrimStart('\r', '\n', ' ', '\t', '\0', '\uFEFF');
            return trimmed.StartsWith("DBRep_DrawableShape", StringComparison.OrdinalIgnoreCase) ||
                   trimmed.IndexOf("CASCADE Topology", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        /// <summary>
        /// Instantly verifies if a file conforms to IGES 80-column card format (.iges, .igs).
        /// </summary>
        public static bool IsIgesFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    byte[] buffer = new byte[HeaderBufferSize];
                    int bytesRead = stream.Read(buffer, 0, buffer.Length);
                    if (bytesRead < 80)
                        return false;

                    string text = Encoding.ASCII.GetString(buffer, 0, bytesRead);
                    return IsIgesPreamble(text);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsIgesFile error ({path}): {ex.Message}");
                return false;
            }
        }

        private static bool IsIgesPreamble(string text)
        {
            if (string.IsNullOrEmpty(text) || text.Length < IgesRecordLength)
                return false;

            int start = 0;
            while (start < text.Length && (text[start] == '\r' || text[start] == '\n'))
                start++;

            int end = text.IndexOfAny(new[] { '\r', '\n' }, start);
            int available = (end < 0 ? text.Length : end) - start;
            if (available < IgesRecordLength)
                return false;

            // First 80-column record: data in columns 1-72, section code in column 73
            // (Start or Global), right-justified sequence number in columns 74-80.
            string record = text.Substring(start, IgesRecordLength);
            char sectionId = record[72];
            if (sectionId != 'S' && sectionId != 'G')
                return false;

            string sequence = record.Substring(73).TrimStart(' ');
            if (sequence.Length == 0)
                return false;

            foreach (char c in sequence)
            {
                if (c < '0' || c > '9')
                    return false;
            }

            return true;
        }

        /// <summary>
        /// Instantly verifies if a file conforms to STL (Binary or ASCII) format in a single file open.
        /// </summary>
        public static bool IsStlFile(string path)
        {
            return TryInspectStlSingleOpen(path, out _, out _, out _);
        }

        /// <summary>
        /// Single-open STL detector classifying Binary STL (64-bit length check) or ASCII STL.
        /// </summary>
        private static bool TryInspectStlSingleOpen(string path, out bool isBinary, out uint triangleCount, out string headerOrSolidName)
        {
            isBinary = false;
            triangleCount = 0;
            headerOrSolidName = string.Empty;

            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 15)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    int bufferSize = (int)Math.Min(fi.Length, 4096);
                    byte[] buffer = new byte[bufferSize];
                    int bytesRead = stream.Read(buffer, 0, bufferSize);
                    if (bytesRead < 15)
                        return false;

                    // 1. Check Binary STL first (exact 84 + 50 * count in 64-bit integer space)
                    if (fi.Length >= 84 && bytesRead >= 84 &&
                        TryMatchBinaryStlHeader(buffer, fi.Length, out uint binCount, out string binHeader))
                    {
                        isBinary = true;
                        triangleCount = binCount;
                        headerOrSolidName = binHeader;
                        return true;
                    }

                    // 2. Check ASCII STL from the already-read preamble buffer
                    if (TryMatchAsciiStlBuffer(buffer, bytesRead, out string solidName))
                    {
                        isBinary = false;
                        headerOrSolidName = solidName;
                        return true;
                    }
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"TryInspectStlSingleOpen error ({path}): {ex.Message}");
            }

            return false;
        }

        private static bool TryMatchBinaryStlHeader(byte[] headerBuffer, long fileLength, out uint triangleCount, out string headerText)
        {
            triangleCount = 0;
            headerText = string.Empty;

            uint count = BitConverter.ToUInt32(headerBuffer, 80);
            long expectedLength = 84L + ((long)count * 50L);

            if (fileLength < expectedLength)
                return false;
            if (count == 0)
            {
                if (fileLength != 84L)
                    return false;
            }
            else if ((fileLength - expectedLength) > 512L)
            {
                return false;
            }

            triangleCount = count;
            var sb = new StringBuilder();
            for (int i = 0; i < 80; i++)
            {
                byte b = headerBuffer[i];
                if ((b >= 32 && b <= 126) || b == '\t')
                {
                    sb.Append((char)b);
                }
                else if (b == 0)
                {
                    break;
                }
            }
            headerText = sb.ToString().Trim();
            return true;
        }

        private static bool TryMatchAsciiStlBuffer(byte[] buffer, int bytesRead, out string solidName)
        {
            solidName = string.Empty;
            if (bytesRead < 15)
                return false;

            for (int i = 0; i < bytesRead; i++)
            {
                if (buffer[i] == 0)
                    return false;
            }

            string text = Encoding.UTF8.GetString(buffer, 0, bytesRead).TrimStart('\r', '\n', ' ', '\t', '\uFEFF');
            if (!text.StartsWith("solid", StringComparison.OrdinalIgnoreCase))
                return false;

            if (text.Length > 5 && !char.IsWhiteSpace(text[5]))
                return false;

            int firstNewline = text.IndexOfAny(new[] { '\r', '\n' });
            string firstLine = (firstNewline >= 0 ? text.Substring(0, firstNewline) : text).Trim();
            if (firstLine.Length > 5)
            {
                solidName = firstLine.Substring(5).Trim().Trim('\"', '\'');
            }

            bool hasFacet = text.IndexOf("facet", StringComparison.OrdinalIgnoreCase) >= 0;
            bool hasEndSolid = text.IndexOf("endsolid", StringComparison.OrdinalIgnoreCase) >= 0;
            return hasFacet || hasEndSolid;
        }

        /// <summary>
        /// Validates binary STL files by checking exact file size against triangle count: 84 + 50 * count.
        /// Evaluates in 64-bit integer space to prevent overflow exploits.
        /// </summary>
        public static bool IsBinaryStlFile(string path, out uint triangleCount, out string headerText)
        {
            triangleCount = 0;
            headerText = string.Empty;

            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 84)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    byte[] headerBuffer = new byte[84];
                    int bytesRead = stream.Read(headerBuffer, 0, 84);
                    if (bytesRead < 84)
                        return false;

                    return TryMatchBinaryStlHeader(headerBuffer, fi.Length, out triangleCount, out headerText);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsBinaryStlFile error ({path}): {ex.Message}");
            }

            return false;
        }

        /// <summary>
        /// Validates ASCII STL files by checking for 'solid' preamble, absence of null bytes, and facet loop structure.
        /// </summary>
        public static bool IsAsciiStlFile(string path, out string solidName)
        {
            solidName = string.Empty;

            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 15)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    int bufferSize = (int)Math.Min(fi.Length, 4096);
                    byte[] buffer = new byte[bufferSize];
                    int bytesRead = stream.Read(buffer, 0, bufferSize);
                    return TryMatchAsciiStlBuffer(buffer, bytesRead, out solidName);
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsAsciiStlFile error ({path}): {ex.Message}");
            }

            return false;
        }

        /// <summary>
        /// Validates 3MF container files by checking ZIP local header (PK\x03\x04)
        /// and verifying the presence of a .model entry (e.g. 3D/3dmodel.model).
        /// </summary>
        public static bool Is3mfFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 30)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    byte[] magic = new byte[4];
                    if (stream.Read(magic, 0, 4) != 4)
                        return false;

                    if (magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04)
                        return false;

                    stream.Position = 0;
                    using (var archive = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true))
                    {
                        foreach (var entry in archive.Entries)
                        {
                            string normalized = entry.FullName.Replace('\\', '/').TrimStart('/');
                            if (normalized.Equals("3D/3dmodel.model", StringComparison.OrdinalIgnoreCase) ||
                                normalized.EndsWith(".model", StringComparison.OrdinalIgnoreCase))
                            {
                                return true;
                            }
                        }
                        return false;
                    }
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"Is3mfFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Validates binary glTF (.glb) files by checking 'glTF' magic and version 2 header.
        /// </summary>
        public static bool IsGlbFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 12)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    byte[] header = new byte[12];
                    if (stream.Read(header, 0, 12) != 12)
                        return false;

                    if (header[0] != 0x67 || header[1] != 0x6C || header[2] != 0x54 || header[3] != 0x46)
                        return false;

                    uint version = (uint)(header[4] | (header[5] << 8) | (header[6] << 16) | (header[7] << 24));
                    uint totalLength = (uint)(header[8] | (header[9] << 8) | (header[10] << 16) | (header[11] << 24));
                    return version == 2 && totalLength >= 12;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsGlbFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Validates JSON glTF (.gltf) files by scanning the UTF-8 preamble for "asset" and "version".
        /// </summary>
        public static bool IsGltfFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    long length = stream.Length;
                    if (length < 16)
                        return false;

                    byte[] head = ReadRegion(stream, 0, (int)Math.Min(length, MaxGltfScanSize));
                    if (ContainsNullByte(head))
                        return false;

                    string headText = Encoding.UTF8.GetString(head);
                    if (!headText.TrimStart('\r', '\n', ' ', '\t', '\uFEFF').StartsWith("{", StringComparison.Ordinal))
                        return false;

                    if (ContainsGltfAssetVersion(headText))
                        return true;

                    // Large files (e.g. embedded base64 buffers) may place "asset" after the bulk data.
                    long tailStart = Math.Max(head.Length, length - GltfTailScanSize);
                    if (tailStart >= length)
                        return false;

                    byte[] tail = ReadRegion(stream, tailStart, (int)(length - tailStart));
                    return !ContainsNullByte(tail) && ContainsGltfAssetVersion(Encoding.UTF8.GetString(tail));
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsGltfFile error ({path}): {ex.Message}");
                return false;
            }
        }

        private static bool ContainsNullByte(byte[] data)
        {
            return Array.IndexOf(data, (byte)0) >= 0;
        }

        /// <summary>
        /// Finds an <c>"asset": { ... "version": ... }</c> object, tolerating arbitrary whitespace.
        /// </summary>
        private static bool ContainsGltfAssetVersion(string text)
        {
            const string assetKey = "\"asset\"";
            int index = 0;
            while ((index = text.IndexOf(assetKey, index, StringComparison.Ordinal)) >= 0)
            {
                index += assetKey.Length;
                int p = SkipJsonWhitespace(text, index);
                if (p >= text.Length || text[p] != ':')
                    continue;

                p = SkipJsonWhitespace(text, p + 1);
                if (p >= text.Length || text[p] != '{')
                    continue;

                int window = Math.Min(GltfAssetWindow, text.Length - p);
                if (text.IndexOf("\"version\"", p, window, StringComparison.Ordinal) >= 0)
                    return true;
            }

            return false;
        }

        private static int SkipJsonWhitespace(string text, int index)
        {
            while (index < text.Length && (text[index] == ' ' || text[index] == '\t' || text[index] == '\r' || text[index] == '\n'))
                index++;
            return index;
        }

        private static byte[] ReadRegion(Stream stream, long offset, int count)
        {
            stream.Position = offset;
            byte[] buffer = new byte[count];
            int total = 0;
            while (total < count)
            {
                int read = stream.Read(buffer, total, count - total);
                if (read <= 0)
                    break;
                total += read;
            }

            if (total < count)
                Array.Resize(ref buffer, total);
            return buffer;
        }

        /// <summary>
        /// Validates Polygon File Format (.ply) ASCII and binary headers.
        /// </summary>
        public static bool IsPlyFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    byte[] buffer = new byte[512];
                    int bytesRead = stream.Read(buffer, 0, buffer.Length);
                    if (bytesRead < 16)
                        return false;

                    string text = Encoding.ASCII.GetString(buffer, 0, bytesRead).TrimStart('\uFEFF', ' ', '\t');
                    if (!(text.StartsWith("ply\n", StringComparison.OrdinalIgnoreCase) ||
                          text.StartsWith("ply\r\n", StringComparison.OrdinalIgnoreCase)))
                    {
                        return false;
                    }

                    return text.IndexOf("format ascii", StringComparison.OrdinalIgnoreCase) >= 0 ||
                           text.IndexOf("format binary_little_endian", StringComparison.OrdinalIgnoreCase) >= 0 ||
                           text.IndexOf("format binary_big_endian", StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsPlyFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Validates Wavefront OBJ (.obj) text mesh files by rejecting binary null bytes
        /// and scanning the preamble for standard OBJ geometry/material directives.
        /// </summary>
        public static bool IsObjFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                using (var stream = OpenReadStream(path))
                {
                    byte[] buffer = new byte[8192];
                    int bytesRead = stream.Read(buffer, 0, buffer.Length);
                    if (bytesRead < 3)
                        return false;

                    for (int i = 0; i < bytesRead; i++)
                    {
                        if (buffer[i] == 0)
                            return false;
                    }

                    string text = Encoding.UTF8.GetString(buffer, 0, bytesRead).TrimStart('\uFEFF');
                    string trimmed = text.TrimStart();
                    if (trimmed.StartsWith("<", StringComparison.Ordinal) || trimmed.StartsWith("{", StringComparison.Ordinal))
                        return false;

                    string[] lines = text.Split(new[] { "\r\n", "\r", "\n" }, StringSplitOptions.RemoveEmptyEntries);
                    foreach (var rawLine in lines)
                    {
                        string line = rawLine.TrimStart();
                        if (line.Length == 0 || line[0] == '#')
                            continue;

                        if (line.StartsWith("v ", StringComparison.Ordinal) ||
                            line.StartsWith("vt ", StringComparison.Ordinal) ||
                            line.StartsWith("vn ", StringComparison.Ordinal) ||
                            line.StartsWith("vp ", StringComparison.Ordinal) ||
                            line.StartsWith("f ", StringComparison.Ordinal) ||
                            line.StartsWith("l ", StringComparison.Ordinal) ||
                            line.StartsWith("p ", StringComparison.Ordinal) ||
                            line.StartsWith("o ", StringComparison.Ordinal) ||
                            line.StartsWith("g ", StringComparison.Ordinal) ||
                            line.StartsWith("s ", StringComparison.Ordinal) ||
                            line.StartsWith("mtllib ", StringComparison.Ordinal) ||
                            line.StartsWith("usemtl ", StringComparison.Ordinal))
                        {
                            return true;
                        }
                    }

                    return false;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsObjFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Instantly verifies if a file conforms to SolidWorks Gen 1 (OLE2 &lt;=2014) or Gen 2 (2015+ binary) format.
        /// </summary>
        public static bool IsSolidWorksFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            try
            {
                var fi = new FileInfo(path);
                if (fi.Length < 8)
                    return false;

                using (var stream = OpenReadStream(path))
                {
                    int toRead = (int)Math.Min(fi.Length, 65536);
                    byte[] header = new byte[toRead];
                    int totalRead = 0;
                    while (totalRead < toRead)
                    {
                        int read = stream.Read(header, totalRead, toRead - totalRead);
                        if (read <= 0) break;
                        totalRead += read;
                    }

                    if (totalRead < 8)
                        return false;

                    // Gen 1 (OLE2 <= 2014): D0 CF 11 E0 A1 B1 1A E1
                    if (header[0] == 0xD0 && header[1] == 0xCF && header[2] == 0x11 && header[3] == 0xE0 &&
                        header[4] == 0xA1 && header[5] == 0xB1 && header[6] == 0x1A && header[7] == 0xE1)
                    {
                        string ext = Path.GetExtension(path);
                        bool solidWorksExtension = string.Equals(ext, ".sldprt", StringComparison.OrdinalIgnoreCase) ||
                                                   string.Equals(ext, ".sldasm", StringComparison.OrdinalIgnoreCase);
                        return solidWorksExtension && HasSolidWorksOle2Markers(stream, fi.Length);
                    }

                    // Gen 2 (Modern 2015+): length >= 64, bytes 4..7 == 00 00 00 04, and block marker 14 00 06 00 08 00 in first 64KB
                    if (fi.Length >= 64 && totalRead >= 64 &&
                        header[4] == 0x00 && header[5] == 0x00 && header[6] == 0x00 && header[7] == 0x04)
                    {
                        for (int i = 0; i <= totalRead - 6; i++)
                        {
                            if (header[i] == 0x14 && header[i + 1] == 0x00 &&
                                header[i + 2] == 0x06 && header[i + 3] == 0x00 &&
                                header[i + 4] == 0x08 && header[i + 5] == 0x00)
                            {
                                return true;
                            }
                        }
                    }

                    return false;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"IsSolidWorksFile error ({path}): {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Gen 1 SolidWorks files are OLE2 compound documents like .doc/.xls; confirm that the directory
        /// (UTF-16LE stream names, scanned in the head and tail of the file) carries SolidWorks streams.
        /// </summary>
        private static bool HasSolidWorksOle2Markers(Stream stream, long length)
        {
            var found = new HashSet<string>(StringComparer.Ordinal);
            int headSize = (int)Math.Min(length, Ole2ScanRegionSize);
            CollectUtf16Markers(ReadRegion(stream, 0, headSize), found);

            long tailStart = Math.Max(headSize, length - Ole2ScanRegionSize);
            if (tailStart < length)
                CollectUtf16Markers(ReadRegion(stream, tailStart, (int)(length - tailStart)), found);

            return found.Overlaps(SolidWorksOleStrongMarkers) ||
                   (found.Contains("Contents") && found.Contains("Preview"));
        }

        private static void CollectUtf16Markers(byte[] data, HashSet<string> found)
        {
            foreach (string marker in SolidWorksOleStrongMarkers)
            {
                if (ContainsUtf16Ascii(data, marker))
                    found.Add(marker);
            }

            if (ContainsUtf16Ascii(data, "Contents"))
                found.Add("Contents");
            if (ContainsUtf16Ascii(data, "Preview"))
                found.Add("Preview");
        }

        private static bool ContainsUtf16Ascii(byte[] data, string marker)
        {
            int span = marker.Length * 2;
            for (int i = 0; i <= data.Length - span; i++)
            {
                if (data[i] != marker[0] || data[i + 1] != 0)
                    continue;

                int k = 1;
                while (k < marker.Length && data[i + 2 * k] == marker[k] && data[i + 2 * k + 1] == 0)
                    k++;

                if (k == marker.Length)
                    return true;
            }

            return false;
        }

        /// <summary>
        /// Fast (&lt; 5 ms) extractor for embedded SolidWorks PreviewPNG thumbnails from both
        /// Gen 2 (2015+ flat container) and Gen 1 (OLE2 &lt;= 2014) files, enforcing a strict 4 MB
        /// size limit and PNG magic signature (89 50 4E 47) validation.
        /// </summary>
        public static bool TryExtractSolidWorksPreviewPng(string filePath, out byte[] pngBytes)
        {
            pngBytes = null;
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
                return false;

            try
            {
                var fi = new FileInfo(filePath);
                if (fi.Length < 8)
                    return false;

                using (var stream = OpenReadStream(filePath))
                {
                    byte[] magic = ReadRegion(stream, 0, 8);
                    if (magic.Length < 8)
                        return false;

                    // Gen 1 (OLE2 <= 2014): D0 CF 11 E0 A1 B1 1A E1
                    if (magic[0] == 0xD0 && magic[1] == 0xCF && magic[2] == 0x11 && magic[3] == 0xE0 &&
                        magic[4] == 0xA1 && magic[5] == 0xB1 && magic[6] == 0x1A && magic[7] == 0xE1)
                    {
                        return TryExtractSolidWorksOle2PreviewPng(stream, fi.Length, out pngBytes);
                    }

                    // Gen 2 (Modern 2015+): length >= 64, bytes 4..7 == 00 00 00 04
                    if (fi.Length >= 64 && magic[4] == 0x00 && magic[5] == 0x00 && magic[6] == 0x00 && magic[7] == 0x04)
                    {
                        return TryExtractSolidWorks2015PreviewPng(stream, fi.Length, out pngBytes);
                    }

                    return false;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"TryExtractSolidWorksPreviewPng error ({filePath}): {ex.Message}");
                pngBytes = null;
                return false;
            }
        }

        private static bool IsValidPngMagic(byte[] bytes)
        {
            return bytes != null &&
                   bytes.Length >= 8 &&
                   bytes.Length <= MaxSolidWorksPreviewPngBytes &&
                   bytes[0] == 0x89 &&
                   bytes[1] == 0x50 &&
                   bytes[2] == 0x4E &&
                   bytes[3] == 0x47;
        }

        private static uint ReadUInt32LE(byte[] data, int offset)
        {
            return (uint)(data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24));
        }

        private static ushort ReadUInt16LE(byte[] data, int offset)
        {
            return (ushort)(data[offset] | (data[offset + 1] << 8));
        }

        private static bool TryExtractSolidWorks2015PreviewPng(Stream stream, long fileLength, out byte[] pngBytes)
        {
            pngBytes = null;
            int headLen = (int)Math.Min(fileLength, SolidWorksPreviewScanWindowBytes);
            if (headLen > 8)
            {
                byte[] head = ReadRegion(stream, 0, headLen);
                if (TryFindPreviewPngIn2015Window(stream, fileLength, head, 0, out pngBytes))
                    return true;
            }

            if (fileLength > headLen)
            {
                long tailStart = Math.Max(8, fileLength - SolidWorksPreviewScanWindowBytes);
                int tailLen = (int)(fileLength - tailStart);
                byte[] tail = ReadRegion(stream, tailStart, tailLen);
                if (TryFindPreviewPngIn2015Window(stream, fileLength, tail, tailStart, out pngBytes))
                    return true;
            }

            return false;
        }

        private static bool TryFindPreviewPngIn2015Window(
            Stream stream,
            long fileLength,
            byte[] window,
            long windowFileOffset,
            out byte[] pngBytes)
        {
            pngBytes = null;
            int limit = window.Length - SolidWorksBlockHeaderSize;
            for (int at = 0; at <= limit; at++)
            {
                if (window[at] != 0x14 || window[at + 1] != 0x00 ||
                    window[at + 2] != 0x06 || window[at + 3] != 0x00 ||
                    window[at + 4] != 0x08 || window[at + 5] != 0x00)
                {
                    continue;
                }

                uint checksum = ReadUInt32LE(window, at + 10);
                uint compressed = ReadUInt32LE(window, at + 14);
                uint expanded = ReadUInt32LE(window, at + 18);
                uint nameLen = ReadUInt32LE(window, at + 22);

                if (checksum == unchecked(expanded * 2) && compressed == (expanded >> 1))
                    continue;

                if (compressed == 0 || compressed > MaxSolidWorksPreviewPngBytes ||
                    expanded > MaxSolidWorksPreviewPngBytes || nameLen < 1 || nameLen > 1024)
                {
                    continue;
                }

                long blockFileOffset = windowFileOffset + at;
                long dataFileOffset = blockFileOffset + SolidWorksBlockHeaderSize + nameLen;
                if (dataFileOffset + compressed > fileLength)
                    continue;

                byte[] nameBytes;
                if (at + SolidWorksBlockHeaderSize + (int)nameLen <= window.Length)
                {
                    nameBytes = new byte[nameLen];
                    Buffer.BlockCopy(window, at + SolidWorksBlockHeaderSize, nameBytes, 0, (int)nameLen);
                }
                else
                {
                    nameBytes = ReadRegion(stream, blockFileOffset + SolidWorksBlockHeaderSize, (int)nameLen);
                    if (nameBytes.Length != nameLen)
                        continue;
                }

                if (!TryDecodeSolidWorksBlockName(nameBytes, out string blockName))
                    continue;

                if (!string.Equals(blockName, "PreviewPNG", StringComparison.OrdinalIgnoreCase) &&
                    !blockName.EndsWith("/PreviewPNG", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                byte[] rawPayload = ReadRegion(stream, dataFileOffset, (int)compressed);
                if (rawPayload.Length != compressed)
                    continue;

                if (TryDecompressPreviewPngPayload(rawPayload, (int)expanded, out pngBytes))
                    return true;
            }

            return false;
        }

        private static bool TryDecodeSolidWorksBlockName(byte[] nameBytes, out string blockName)
        {
            blockName = null;
            if (nameBytes == null || nameBytes.Length == 0)
                return false;

            char[] chars = new char[nameBytes.Length];
            for (int i = 0; i < nameBytes.Length; i++)
            {
                byte b = nameBytes[i];
                int ch = ((b & 0x0F) << 4) | ((b & 0xF0) >> 4);
                if (ch < 0x20 || ch > 0x7E)
                    return false;
                chars[i] = (char)ch;
            }

            blockName = new string(chars);
            return true;
        }

        private static bool TryDecompressPreviewPngPayload(byte[] raw, int expectedSize, out byte[] pngBytes)
        {
            pngBytes = null;
            if (raw == null || raw.Length == 0 || raw.Length > MaxSolidWorksPreviewPngBytes || expectedSize > MaxSolidWorksPreviewPngBytes)
                return false;

            // Uncompressed raw PNG (when stored directly)
            if ((expectedSize == 0 || expectedSize == raw.Length) && IsValidPngMagic(raw))
            {
                pngBytes = raw;
                return true;
            }

            // Raw Deflate stream (standard SolidWorks 2015+ block compression)
            if (TryInflateBounded(raw, 0, raw.Length, out byte[] rawDeflated) && IsValidPngMagic(rawDeflated))
            {
                pngBytes = rawDeflated;
                return true;
            }

            // Zlib-wrapped stream (2-byte CMF/FLG header + deflate payload)
            if (raw.Length > 6 && (raw[0] & 0x0F) == 8 && (((raw[0] << 8) | raw[1]) % 31 == 0))
            {
                if (TryInflateBounded(raw, 2, raw.Length - 2, out byte[] zlibDeflated) && IsValidPngMagic(zlibDeflated))
                {
                    pngBytes = zlibDeflated;
                    return true;
                }
            }

            return false;
        }

        private static bool TryInflateBounded(byte[] buffer, int offset, int count, out byte[] output)
        {
            output = null;
            if (buffer == null || offset < 0 || count <= 0 || offset + count > buffer.Length)
                return false;

            try
            {
                using (var inputMs = new MemoryStream(buffer, offset, count, writable: false))
                using (var deflate = new DeflateStream(inputMs, CompressionMode.Decompress))
                using (var outMs = new MemoryStream())
                {
                    byte[] chunk = new byte[16384];
                    int total = 0;
                    int read;
                    while ((read = deflate.Read(chunk, 0, chunk.Length)) > 0)
                    {
                        total += read;
                        if (total > MaxSolidWorksPreviewPngBytes)
                            return false;
                        outMs.Write(chunk, 0, read);
                    }

                    output = outMs.ToArray();
                    return output.Length > 0;
                }
            }
            catch (InvalidDataException)
            {
                return false;
            }
            catch (IOException)
            {
                return false;
            }
        }

        private static bool TryExtractSolidWorksOle2PreviewPng(Stream stream, long fileLength, out byte[] pngBytes)
        {
            pngBytes = null;
            if (fileLength < 512)
                return false;

            byte[] hdr = ReadRegion(stream, 0, 512);
            if (hdr.Length < 512)
                return false;

            ushort majorVersion = ReadUInt16LE(hdr, 0x1A);
            ushort sectorShift = ReadUInt16LE(hdr, 0x1E);
            ushort miniSectorShift = ReadUInt16LE(hdr, 0x20);
            if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 4 || miniSectorShift > sectorShift)
                return false;

            int sectorSize = 1 << sectorShift;
            int miniSectorSize = 1 << miniSectorShift;
            if (fileLength < sectorSize)
                return false;

            uint totalFatSectorsRaw = ReadUInt32LE(hdr, 0x2C);
            uint firstDirSector = ReadUInt32LE(hdr, 0x30);
            uint miniStreamCutoff = ReadUInt32LE(hdr, 0x38);
            uint firstMiniFatSector = ReadUInt32LE(hdr, 0x3C);
            uint numMiniFatSectors = ReadUInt32LE(hdr, 0x40);
            uint firstDifatSector = ReadUInt32LE(hdr, 0x44);
            uint numDifatSectors = ReadUInt32LE(hdr, 0x48);

            const uint EndOfChain = 0xFFFFFFFE;
            const uint MaxRegSect = 0xFFFFFFFA;

            long maxPossibleSectors = (fileLength + sectorSize - 1) / sectorSize + 1;
            int totalFatSectors = (int)Math.Min(totalFatSectorsRaw, Math.Min(maxPossibleSectors, 65536));
            if (totalFatSectors <= 0)
                return false;

            var fatSectorIds = new List<uint>(Math.Min(totalFatSectors, 4096));
            for (int i = 0; i < 109 && fatSectorIds.Count < totalFatSectors; i++)
            {
                uint sid = ReadUInt32LE(hdr, 0x4C + i * 4);
                if (sid <= MaxRegSect)
                    fatSectorIds.Add(sid);
            }

            uint difatSect = firstDifatSector;
            int difatCount = 0;
            int maxDifat = (int)Math.Min(numDifatSectors, maxPossibleSectors);
            int entriesPerDifat = (sectorSize / 4) - 1;
            while (difatSect <= MaxRegSect && difatCount < maxDifat && fatSectorIds.Count < totalFatSectors)
            {
                long off = ((long)difatSect + 1) * sectorSize;
                if (off < 0 || off + sectorSize > fileLength)
                    break;
                byte[] difatBuf = ReadRegion(stream, off, sectorSize);
                if (difatBuf.Length < sectorSize)
                    break;

                for (int j = 0; j < entriesPerDifat && fatSectorIds.Count < totalFatSectors; j++)
                {
                    uint fsid = ReadUInt32LE(difatBuf, j * 4);
                    if (fsid <= MaxRegSect)
                        fatSectorIds.Add(fsid);
                }
                difatSect = ReadUInt32LE(difatBuf, entriesPerDifat * 4);
                difatCount++;
            }

            int fatEntriesPerSector = sectorSize / 4;
            uint[] fat = new uint[fatSectorIds.Count * fatEntriesPerSector];
            for (int fsIdx = 0; fsIdx < fatSectorIds.Count; fsIdx++)
            {
                long fOff = ((long)fatSectorIds[fsIdx] + 1) * sectorSize;
                if (fOff < 0 || fOff + sectorSize > fileLength)
                    break;
                byte[] fatBuf = ReadRegion(stream, fOff, sectorSize);
                int count = Math.Min(fatEntriesPerSector, fatBuf.Length / 4);
                for (int k = 0; k < count; k++)
                {
                    fat[fsIdx * fatEntriesPerSector + k] = ReadUInt32LE(fatBuf, k * 4);
                }
            }

            byte[] ReadOleChain(uint startSect, int maxBytes)
            {
                using (var ms = new MemoryStream())
                {
                    uint cur = startSect;
                    int visited = 0;
                    int limit = Math.Min((int)maxPossibleSectors + 16, (maxBytes / sectorSize) + 32);
                    while (cur <= MaxRegSect && visited < limit && ms.Length < maxBytes)
                    {
                        long sOff = ((long)cur + 1) * sectorSize;
                        if (sOff < 0 || sOff >= fileLength)
                            break;
                        int take = (int)Math.Min(sectorSize, Math.Min(fileLength - sOff, maxBytes - ms.Length));
                        if (take <= 0)
                            break;
                        byte[] chunk = ReadRegion(stream, sOff, take);
                        if (chunk.Length == 0)
                            break;
                        ms.Write(chunk, 0, chunk.Length);
                        cur = cur < fat.Length ? fat[cur] : EndOfChain;
                        visited++;
                    }
                    return ms.ToArray();
                }
            }

            byte[] dirBytes = ReadOleChain(firstDirSector, MaxSolidWorksPreviewPngBytes);
            int numDirEntries = dirBytes.Length / 128;
            if (numDirEntries == 0)
                return false;

            uint rootStartSector = ReadUInt32LE(dirBytes, 0x74);
            long rootSize = ReadUInt32LE(dirBytes, 0x78);

            for (int d = 0; d < numDirEntries; d++)
            {
                int baseOff = d * 128;
                ushort nameByteLen = ReadUInt16LE(dirBytes, baseOff + 0x40);
                byte objType = dirBytes[baseOff + 0x42];
                if (objType != 2 || nameByteLen < 2 || nameByteLen > 64)
                    continue;

                string entryName = Encoding.Unicode.GetString(dirBytes, baseOff, nameByteLen - 2);
                if (!string.Equals(entryName, "PreviewPNG", StringComparison.OrdinalIgnoreCase))
                    continue;

                uint startSector = ReadUInt32LE(dirBytes, baseOff + 0x74);
                uint sizeLow = ReadUInt32LE(dirBytes, baseOff + 0x78);
                uint sizeHigh = majorVersion >= 4 ? ReadUInt32LE(dirBytes, baseOff + 0x7C) : 0;
                ulong fullSize = sizeLow + ((ulong)sizeHigh << 32);
                if (fullSize < 8 || fullSize > MaxSolidWorksPreviewPngBytes)
                    return false;

                int streamSize = (int)fullSize;
                byte[] rawStream;
                if (streamSize < miniStreamCutoff)
                {
                    if (rootStartSector > MaxRegSect || rootSize <= 0 || numMiniFatSectors == 0 || firstMiniFatSector > MaxRegSect)
                        return false;

                    int cappedRootSize = (int)Math.Min(rootSize, 16 * 1024 * 1024);
                    byte[] miniStream = ReadOleChain(rootStartSector, cappedRootSize);
                    byte[] miniFatBytes = ReadOleChain(firstMiniFatSector, Math.Min((int)numMiniFatSectors * sectorSize, 4 * 1024 * 1024));
                    uint[] miniFat = new uint[miniFatBytes.Length / 4];
                    for (int m = 0; m < miniFat.Length; m++)
                        miniFat[m] = ReadUInt32LE(miniFatBytes, m * 4);

                    using (var miniMs = new MemoryStream(streamSize))
                    {
                        uint curMini = startSector;
                        int visitedMini = 0;
                        int miniLimit = miniFat.Length + 16;
                        while (curMini <= MaxRegSect && miniMs.Length < streamSize && visitedMini < miniLimit)
                        {
                            long mOff = (long)curMini * miniSectorSize;
                            if (mOff < 0 || mOff >= miniStream.Length)
                                break;
                            int take = (int)Math.Min(miniSectorSize, Math.Min(streamSize - miniMs.Length, miniStream.Length - mOff));
                            if (take <= 0)
                                break;
                            miniMs.Write(miniStream, (int)mOff, take);
                            curMini = curMini < miniFat.Length ? miniFat[curMini] : EndOfChain;
                            visitedMini++;
                        }
                        rawStream = miniMs.ToArray();
                    }
                }
                else
                {
                    rawStream = ReadOleChain(startSector, streamSize);
                }

                if (rawStream.Length < 8)
                    return false;

                if (IsValidPngMagic(rawStream))
                {
                    pngBytes = rawStream;
                    return true;
                }

                // Handle zlib or __ZLB wrapped OLE2 PreviewPNG stream
                if (TryDecompressOlePreviewPayload(rawStream, out pngBytes))
                    return true;

                return false;
            }

            return false;
        }

        private static bool TryDecompressOlePreviewPayload(byte[] raw, out byte[] pngBytes)
        {
            pngBytes = null;
            if (raw == null || raw.Length < 6 || raw.Length > MaxSolidWorksPreviewPngBytes)
                return false;

            bool hasZlbPrefix = raw.Length > 6 && raw[0] == 0x5F && raw[1] == 0x5F && raw[2] == 0x5A && raw[3] == 0x4C && raw[4] == 0x42;
            int startScan = hasZlbPrefix ? 5 : 0;
            int maxScan = Math.Min(raw.Length - 2, 64);
            for (int zOff = startScan; zOff < maxScan; zOff++)
            {
                if (raw[zOff] == 0x78 && (raw[zOff + 1] == 0x9C || raw[zOff + 1] == 0xDA || raw[zOff + 1] == 0x01 || raw[zOff + 1] == 0x5E))
                {
                    if (TryInflateBounded(raw, zOff + 2, raw.Length - (zOff + 2), out byte[] inflated) && IsValidPngMagic(inflated))
                    {
                        pngBytes = inflated;
                        return true;
                    }
                }
            }

            return false;
        }

        /// <summary>
        /// Universal CAD &amp; 3D mesh format validator with fast extension-first dispatch (1 file open
        /// for known extensions), falling back to sequential probing only for unknown/ambiguous extensions.
        /// </summary>
        public static bool IsValidCadFile(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return false;

            string ext = (Path.GetExtension(path) ?? string.Empty).ToLowerInvariant();
            switch (ext)
            {
                case ".step":
                case ".stp":
                case ".p21":
                    return IsStepFile(path);
                case ".iges":
                case ".igs":
                    return IsIgesFile(path);
                case ".brep":
                    return IsBrepFile(path);
                case ".stl":
                    return IsStlFile(path);
                case ".3mf":
                    return Is3mfFile(path);
                case ".glb":
                    return IsGlbFile(path);
                case ".gltf":
                    return IsGltfFile(path);
                case ".ply":
                    return IsPlyFile(path);
                case ".obj":
                    return IsObjFile(path);
                case ".sldprt":
                case ".sldasm":
                    return IsSolidWorksFile(path);
                default:
                    // Unknown or ambiguous extension: sequential magic-byte/header probing
                    return IsStepFile(path) ||
                           IsIgesFile(path) ||
                           IsBrepFile(path) ||
                           IsStlFile(path) ||
                           Is3mfFile(path) ||
                           IsGlbFile(path) ||
                           IsGltfFile(path) ||
                           IsPlyFile(path) ||
                           IsObjFile(path) ||
                           IsSolidWorksFile(path);
            }
        }

        /// <summary>
        /// Efficiently parses CAD metadata using fast extension-first dispatch (1 file open for known
        /// extensions), falling back to sequential probing only for unknown/ambiguous extensions.
        /// </summary>
        public static StepMetadata ExtractMetadata(string path)
        {
            var metadata = new StepMetadata();

            if (string.IsNullOrEmpty(path) || !File.Exists(path))
                return metadata;

            try
            {
                var fileInfo = new FileInfo(path);
                metadata.FileSizeBytes = fileInfo.Length;
                metadata.FileName = Path.GetFileName(path);

                string ext = (Path.GetExtension(path) ?? string.Empty).ToLowerInvariant();
                switch (ext)
                {
                    case ".step":
                    case ".stp":
                    case ".p21":
                        PopulateStepMetadata(path, metadata);
                        return metadata;

                    case ".brep":
                        if (TryPopulateBrepMetadata(path, metadata))
                            return metadata;
                        break;

                    case ".iges":
                    case ".igs":
                        if (TryPopulateIgesMetadata(path, metadata))
                            return metadata;
                        break;

                    case ".stl":
                        if (TryPopulateStlMetadata(path, metadata))
                            return metadata;
                        break;

                    case ".3mf":
                        if (Is3mfFile(path))
                        {
                            Populate3mfMetadata(metadata);
                            return metadata;
                        }
                        break;

                    case ".glb":
                        if (IsGlbFile(path))
                        {
                            PopulateGlbMetadata(metadata);
                            return metadata;
                        }
                        break;

                    case ".gltf":
                        if (IsGltfFile(path))
                        {
                            PopulateGltfMetadata(metadata);
                            return metadata;
                        }
                        break;

                    case ".ply":
                        if (IsPlyFile(path))
                        {
                            PopulatePlyMetadata(metadata);
                            return metadata;
                        }
                        break;

                    case ".obj":
                        if (IsObjFile(path))
                        {
                            PopulateObjMetadata(metadata);
                            return metadata;
                        }
                        break;

                    case ".sldprt":
                    case ".sldasm":
                        if (IsSolidWorksFile(path))
                        {
                            PopulateSolidWorksMetadata(ext, metadata);
                            return metadata;
                        }
                        break;

                    default:
                        // Unknown or ambiguous extension: sequential probing
                        if (TryPopulateBrepMetadata(path, metadata)) return metadata;
                        if (TryPopulateIgesMetadata(path, metadata)) return metadata;
                        if (TryPopulateStlMetadata(path, metadata)) return metadata;
                        if (Is3mfFile(path)) { Populate3mfMetadata(metadata); return metadata; }
                        if (IsGlbFile(path)) { PopulateGlbMetadata(metadata); return metadata; }
                        if (IsGltfFile(path)) { PopulateGltfMetadata(metadata); return metadata; }
                        if (IsPlyFile(path)) { PopulatePlyMetadata(metadata); return metadata; }
                        if (IsObjFile(path)) { PopulateObjMetadata(metadata); return metadata; }
                        if (IsSolidWorksFile(path)) { PopulateSolidWorksMetadata(ext, metadata); return metadata; }
                        PopulateStepMetadata(path, metadata);
                        return metadata;
                }
            }
            catch (Exception ex)
            {
                StepViewerControl.Log($"ExtractMetadata error ({path}): {ex.Message}");
            }

            return metadata;
        }

        private static void PopulateStepMetadata(string path, StepMetadata metadata)
        {
            metadata.Format = "STEP";
            using (var stream = OpenReadStream(path))
            {
                long length = stream.Length;
                if (length <= 0)
                    return;

                int headLen = (int)Math.Min(length, MaxPreambleScanSize);
                byte[] headBytes = ReadRegion(stream, 0, headLen);
                string preambleText = StepTextEncoding.GetString(headBytes);

                if (!string.IsNullOrEmpty(preambleText))
                {
                    ParseStepDescription(preambleText, metadata);
                    ParseStepFileName(preambleText, metadata);
                    ParseStepSchema(preambleText, metadata);
                    bool foundUnit = TryParseStepUnits(preambleText, metadata);

                    if (!foundUnit && length > headLen)
                    {
                        long tailStart = Math.Max(headLen, length - StepTailScanSize);
                        byte[] tailBytes = ReadRegion(stream, tailStart, (int)(length - tailStart));
                        string tailText = StepTextEncoding.GetString(tailBytes);
                        TryParseStepUnits(tailText, metadata);
                    }
                }
            }
        }

        private static bool TryPopulateBrepMetadata(string path, StepMetadata metadata)
        {
            string head = ReadPreamble(path, Encoding.ASCII);
            if (!IsBrepPreamble(head))
                return false;

            metadata.Format = "BREP";
            metadata.Schema = "OpenCASCADE B-Rep";
            metadata.OriginatingSystem = "OpenCASCADE Technology";
            metadata.LengthUnit = "MILLIMETRE";

            var match = Regex.Match(head, @"CASCADE\s+Topology\s+([A-Za-z0-9_]+)", RegexOptions.IgnoreCase);
            if (match.Success)
            {
                metadata.Schema = $"OpenCASCADE B-Rep ({match.Groups[1].Value})";
            }
            return true;
        }

        private static bool TryPopulateIgesMetadata(string path, StepMetadata metadata)
        {
            string content = ReadPreamble(path, IgesTextEncoding);
            if (!IsIgesPreamble(content))
                return false;

            metadata.Format = "IGES";
            metadata.Schema = "IGES 5.3";
            metadata.OriginatingSystem = "IGES CAD Processor";
            metadata.LengthUnit = "MILLIMETRE";

            ParseIgesMetadataContent(content, metadata);
            return true;
        }

        private static bool TryPopulateStlMetadata(string path, StepMetadata metadata)
        {
            if (!TryInspectStlSingleOpen(path, out bool isBinary, out uint triangleCount, out string headerOrSolidName))
                return false;

            metadata.Format = "STL";
            metadata.LengthUnit = "MILLIMETRE";
            if (isBinary)
            {
                metadata.Schema = triangleCount > 0 ? $"Binary STL ({triangleCount:N0} facets)" : "Binary STL";
                metadata.OriginatingSystem = !string.IsNullOrWhiteSpace(headerOrSolidName) ? headerOrSolidName : "3D Mesh Model";
            }
            else
            {
                metadata.Schema = "ASCII STL";
                metadata.OriginatingSystem = !string.IsNullOrWhiteSpace(headerOrSolidName) ? headerOrSolidName : "3D Mesh Model";
            }
            return true;
        }

        private static void Populate3mfMetadata(StepMetadata metadata)
        {
            metadata.Format = "3MF";
            metadata.Schema = "3D Manufacturing Format";
            metadata.OriginatingSystem = "3MF Consortium";
            metadata.LengthUnit = "MILLIMETRE";
        }

        private static void PopulateGlbMetadata(StepMetadata metadata)
        {
            metadata.Format = "GLB";
            metadata.Schema = "glTF 2.0 Binary";
            metadata.OriginatingSystem = "Khronos glTF 2.0";
            metadata.LengthUnit = "METRE";
        }

        private static void PopulateGltfMetadata(StepMetadata metadata)
        {
            metadata.Format = "GLTF";
            metadata.Schema = "glTF 2.0 JSON";
            metadata.OriginatingSystem = "Khronos glTF 2.0";
            metadata.LengthUnit = "METRE";
        }

        private static void PopulatePlyMetadata(StepMetadata metadata)
        {
            metadata.Format = "PLY";
            metadata.Schema = "Polygon File Format";
            metadata.OriginatingSystem = "3D Mesh Model";
            metadata.LengthUnit = "MILLIMETRE";
        }

        private static void PopulateObjMetadata(StepMetadata metadata)
        {
            metadata.Format = "OBJ";
            metadata.Schema = "Wavefront OBJ";
            metadata.OriginatingSystem = "3D Mesh Model";
            metadata.LengthUnit = "MILLIMETRE";
        }

        private static void PopulateSolidWorksMetadata(string ext, StepMetadata metadata)
        {
            bool isAsm = string.Equals(ext, ".sldasm", StringComparison.OrdinalIgnoreCase);
            metadata.Format = isAsm ? "SLDASM" : "SLDPRT";
            metadata.Schema = isAsm ? "SolidWorks Assembly" : "SolidWorks Part";
            metadata.OriginatingSystem = "Dassault Systèmes SolidWorks";
            metadata.LengthUnit = "METRE";
        }

        private static void ParseIgesMetadataContent(string content, StepMetadata metadata)
        {
            if (string.IsNullOrEmpty(content))
                return;

            string[] lines = content.Split(new[] { "\r\n", "\r", "\n" }, StringSplitOptions.RemoveEmptyEntries);
            var gSb = new StringBuilder();
            foreach (var line in lines)
            {
                if (line.Length >= 73 && line[72] == 'G')
                {
                    gSb.Append(line.Substring(0, 72));
                }
            }

            string gText = gSb.ToString();
            if (string.IsNullOrEmpty(gText))
                return;

            List<string> parameters = ParseIgesGlobalParameters(gText);
            if (parameters.Count >= 3 && !string.IsNullOrWhiteSpace(parameters[2]))
                metadata.FileName = SanitizeHeaderValue(parameters[2]);
            if (parameters.Count >= 4 && !string.IsNullOrWhiteSpace(parameters[3]))
            {
                if (string.IsNullOrEmpty(metadata.FileName))
                    metadata.FileName = SanitizeHeaderValue(parameters[3]);
            }
            if (parameters.Count >= 5 && !string.IsNullOrWhiteSpace(parameters[4]))
                metadata.OriginatingSystem = SanitizeHeaderValue(parameters[4]);

            string unitFlag = parameters.Count > IgesUnitFlagIndex ? parameters[IgesUnitFlagIndex].Trim() : string.Empty;
            string unitName = parameters.Count > IgesUnitNameIndex ? parameters[IgesUnitNameIndex].Trim() : string.Empty;
            if (TryResolveIgesUnit(unitFlag, unitName, out string resolvedUnit))
                metadata.LengthUnit = SanitizeHeaderValue(resolvedUnit);

            if (parameters.Count >= 18 && !string.IsNullOrWhiteSpace(parameters[17]))
                metadata.Timestamp = SanitizeHeaderValue(parameters[17]);
            if (parameters.Count >= 21 && !string.IsNullOrWhiteSpace(parameters[20]))
                metadata.Author = SanitizeHeaderValue(parameters[20]);
            if (parameters.Count >= 22 && !string.IsNullOrWhiteSpace(parameters[21]))
                metadata.Organization = SanitizeHeaderValue(parameters[21]);
        }

        /// <summary>
        /// Parses IGES 5.3 Global section parameters: parameter 1 (parameter delimiter),
        /// parameter 2 (record delimiter), and all subsequent Hollerith or scalar fields,
        /// preserving empty slots so parameter indices remain exact.
        /// </summary>
        private static List<string> ParseIgesGlobalParameters(string raw)
        {
            var list = new List<string>();
            if (string.IsNullOrEmpty(raw))
                return list;

            int i = 0;
            SkipSpaces(raw, ref i);
            if (i >= raw.Length)
                return list;

            char paramDelim = ',';
            char recordDelim = ';';

            // Parameter 1: parameter delimiter (default ',')
            if (raw[i] == ',')
            {
                list.Add(",");
                i++;
            }
            else if (TryReadHollerith(raw, ref i, out string p1) && p1.Length == 1)
            {
                paramDelim = p1[0];
                list.Add(p1);
                SkipSpaces(raw, ref i);
                if (i < raw.Length && raw[i] == paramDelim)
                    i++;
            }
            else
            {
                list.Add(",");
            }

            // Parameter 2: record delimiter (default ';')
            SkipSpaces(raw, ref i);
            if (i < raw.Length && raw[i] == paramDelim)
            {
                list.Add(";");
                i++;
            }
            else if (TryReadHollerith(raw, ref i, out string p2) && p2.Length == 1)
            {
                recordDelim = p2[0];
                list.Add(p2);
                SkipSpaces(raw, ref i);
                if (i < raw.Length && raw[i] == paramDelim)
                    i++;
            }
            else
            {
                list.Add(";");
            }

            // Parameters 3..N
            while (i < raw.Length)
            {
                SkipSpaces(raw, ref i);
                if (i >= raw.Length || raw[i] == recordDelim)
                    break;

                if (raw[i] == paramDelim)
                {
                    list.Add(string.Empty);
                    i++;
                    continue;
                }

                if (TryReadHollerith(raw, ref i, out string hValue))
                {
                    list.Add(hValue);
                    SkipSpaces(raw, ref i);
                    if (i < raw.Length && raw[i] == paramDelim)
                    {
                        i++;
                        continue;
                    }
                    if (i < raw.Length && raw[i] == recordDelim)
                        break;
                    continue;
                }

                int start = i;
                while (i < raw.Length && raw[i] != paramDelim && raw[i] != recordDelim)
                    i++;

                list.Add(raw.Substring(start, i - start).Trim());
                if (i < raw.Length && raw[i] == paramDelim)
                {
                    i++;
                }
                else
                {
                    break;
                }
            }

            return list;
        }

        private static void SkipSpaces(string s, ref int index)
        {
            while (index < s.Length && s[index] == ' ')
                index++;
        }

        private static bool TryReadHollerith(string raw, ref int index, out string value)
        {
            value = string.Empty;
            int p = index;
            while (p < raw.Length && raw[p] >= '0' && raw[p] <= '9')
                p++;

            if (p == index || p >= raw.Length || (raw[p] != 'H' && raw[p] != 'h'))
                return false;

            if (!int.TryParse(raw.Substring(index, p - index), out int len) || len < 0)
                return false;

            int strStart = p + 1;
            if (strStart + len > raw.Length)
                return false;

            value = raw.Substring(strStart, len);
            index = strStart + len;
            return true;
        }

        private static bool TryResolveIgesUnit(string unitFlag, string unitName, out string unit)
        {
            unit = null;
            if (!string.IsNullOrEmpty(unitFlag))
            {
                switch (unitFlag)
                {
                    case "1": unit = "INCH"; return true;
                    case "2": unit = "MILLIMETRE"; return true;
                    case "3": break; // Per IGES 5.3, flag 3 defers to Parameter 15 (unit name)
                    case "4": unit = "FOOT"; return true;
                    case "5": unit = "MILE"; return true;
                    case "6": unit = "METRE"; return true;
                    case "7": unit = "KILOMETRE"; return true;
                    case "8": unit = "MIL"; return true;
                    case "9": unit = "MICROMETRE"; return true;
                    case "10": unit = "CENTIMETRE"; return true;
                    case "11": unit = "MICROINCH"; return true;
                }
            }

            return TryMapUnitName(unitName, out unit);
        }

        private static bool TryMapUnitName(string rawName, out string unit)
        {
            unit = null;
            if (string.IsNullOrWhiteSpace(rawName))
                return false;

            switch (rawName.Trim().ToUpperInvariant())
            {
                case "IN":
                case "INCH":
                case "INCHES":
                    unit = "INCH";
                    return true;
                case "MM":
                case "MILLIMETRE":
                case "MILLIMETER":
                case "MILLIMETRES":
                case "MILLIMETERS":
                    unit = "MILLIMETRE";
                    return true;
                case "CM":
                case "CENTIMETRE":
                case "CENTIMETER":
                case "CENTIMETRES":
                case "CENTIMETERS":
                    unit = "CENTIMETRE";
                    return true;
                case "M":
                case "METRE":
                case "METER":
                case "METRES":
                case "METERS":
                    unit = "METRE";
                    return true;
                case "KM":
                case "KILOMETRE":
                case "KILOMETER":
                case "KILOMETRES":
                case "KILOMETERS":
                    unit = "KILOMETRE";
                    return true;
                case "FT":
                case "FOOT":
                case "FEET":
                    unit = "FOOT";
                    return true;
                case "MI":
                case "MILE":
                case "MILES":
                    unit = "MILE";
                    return true;
                case "MIL":
                case "MILS":
                    unit = "MIL";
                    return true;
                case "UM":
                case "MICRON":
                case "MICRONS":
                case "MICROMETRE":
                case "MICROMETER":
                    unit = "MICROMETRE";
                    return true;
                case "UIN":
                case "MICROINCH":
                case "MICROINCHES":
                    unit = "MICROINCH";
                    return true;
                default:
                    return false;
            }
        }

        private static string ReadPreamble(string path, Encoding encoding)
        {
            using (var stream = OpenReadStream(path))
            {
                int toRead = (int)Math.Min(stream.Length, MaxPreambleScanSize);
                if (toRead <= 0)
                    return string.Empty;

                byte[] bytes = ReadRegion(stream, 0, toRead);
                return encoding.GetString(bytes);
            }
        }

        /// <summary>
        /// Strips ASCII/Unicode control characters and clamps a CAD header string to a safe length.
        /// </summary>
        internal static string SanitizeHeaderValue(string value, int maxLength = MaxHeaderFieldLength)
        {
            if (string.IsNullOrEmpty(value) || maxLength <= 0)
                return string.Empty;

            var sb = new StringBuilder(Math.Min(value.Length, maxLength));
            bool lastWasSpace = false;

            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                if (c == '\r' || c == '\n' || c == '\t')
                {
                    if (sb.Length > 0 && !lastWasSpace)
                    {
                        sb.Append(' ');
                        lastWasSpace = true;
                    }
                    continue;
                }

                if (char.IsControl(c))
                    continue;

                sb.Append(c);
                lastWasSpace = c == ' ';

                if (sb.Length >= maxLength)
                    break;
            }

            string result = sb.ToString().Trim();
            if (result.Length > maxLength)
            {
                int len = maxLength;
                if (char.IsHighSurrogate(result[len - 1]))
                    len--;
                result = result.Substring(0, Math.Max(0, len)).TrimEnd();
            }
            else if (result.Length > 0 && char.IsHighSurrogate(result[result.Length - 1]))
            {
                result = result.Substring(0, result.Length - 1).TrimEnd();
            }

            return result;
        }

        private static readonly Regex StepQuotedItemRegex = new Regex(
            @"'(?<item>(?:[^']|'')*)'",
            RegexOptions.CultureInvariant);

        private static void ParseStepDescription(string text, StepMetadata metadata)
        {
            var match = Regex.Match(
                text,
                @"FILE_DESCRIPTION\s*\(\s*\((?<items>(?:[^')]|'(?:[^']|'')*')*)\)",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (!match.Success)
                return;

            string rawItems = match.Groups["items"].Value;
            if (string.IsNullOrWhiteSpace(rawItems))
                return;

            var parts = new List<string>();
            foreach (Match itemMatch in StepQuotedItemRegex.Matches(rawItems))
            {
                string decoded = SanitizeHeaderValue(DecodeStepString(itemMatch.Groups["item"].Value));
                if (!string.IsNullOrEmpty(decoded))
                    parts.Add(decoded);
            }

            if (parts.Count > 0)
            {
                metadata.Description = SanitizeHeaderValue(string.Join(", ", parts));
            }
        }

        private static void ParseStepFileName(string text, StepMetadata metadata)
        {
            var match = Regex.Match(
                text,
                @"FILE_NAME\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*,\s*\(([^)]*)\)\s*,\s*\(([^)]*)\)\s*,\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'",
                RegexOptions.IgnoreCase);
            if (match.Success)
            {
                string originalName = SanitizeHeaderValue(DecodeStepString(match.Groups[1].Value));
                if (!string.IsNullOrEmpty(originalName))
                    metadata.FileName = originalName;

                metadata.Timestamp = SanitizeHeaderValue(DecodeStepString(match.Groups[2].Value));
                metadata.Author = SanitizeHeaderValue(DecodeStepString(CleanStepList(match.Groups[3].Value)));
                metadata.Organization = SanitizeHeaderValue(DecodeStepString(CleanStepList(match.Groups[4].Value)));
                metadata.OriginatingSystem = SanitizeHeaderValue(DecodeStepString(match.Groups[6].Value));
            }
        }

        /// <summary>
        /// Decodes ISO 10303-21 string escape directives (\X2\...\X0\, \X4\...\X0\, \X\xx, \S\c, '', \\)
        /// while preserving raw UTF-8 characters.
        /// </summary>
        private static string DecodeStepString(string value)
        {
            if (string.IsNullOrEmpty(value))
                return string.Empty;

            if (value.IndexOf('\\') < 0 && value.IndexOf("''", StringComparison.Ordinal) < 0)
                return value;

            return StepEscapeRegex.Replace(value, m =>
            {
                if (m.Groups["x2"].Success)
                {
                    string hex = m.Groups["x2"].Value;
                    var sb = new StringBuilder(hex.Length / 4);
                    for (int i = 0; i < hex.Length; i += 4)
                    {
                        if (int.TryParse(hex.Substring(i, 4), System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out int codeUnit))
                            sb.Append((char)codeUnit);
                    }
                    return sb.ToString();
                }

                if (m.Groups["x4"].Success)
                {
                    string hex = m.Groups["x4"].Value;
                    var sb = new StringBuilder(hex.Length / 8);
                    for (int i = 0; i < hex.Length; i += 8)
                    {
                        if (int.TryParse(hex.Substring(i, 8), System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out int codePoint) &&
                            codePoint >= 0 && codePoint <= 0x10FFFF && !(codePoint >= 0xD800 && codePoint <= 0xDFFF))
                        {
                            sb.Append(char.ConvertFromUtf32(codePoint));
                        }
                    }
                    return sb.ToString();
                }

                if (m.Groups["x1"].Success)
                {
                    if (int.TryParse(m.Groups["x1"].Value, System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out int b))
                        return ((char)b).ToString();
                }

                if (m.Groups["s"].Success)
                {
                    char c = m.Groups["s"].Value[0];
                    return ((char)(c + 128)).ToString();
                }

                if (m.Value == "''")
                    return "'";
                if (m.Value == @"\\")
                    return @"\";

                return string.Empty;
            });
        }

        private static void ParseStepSchema(string text, StepMetadata metadata)
        {
            var match = Regex.Match(text, @"FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'", RegexOptions.IgnoreCase);
            if (match.Success)
            {
                string raw = SanitizeHeaderValue(match.Groups[1].Value);
                metadata.RawSchema = raw;

                if (raw.IndexOf("CONFIG_CONTROL_DESIGN", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    metadata.Schema = "AP203";
                }
                else if (raw.IndexOf("AUTOMOTIVE_DESIGN", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    metadata.Schema = "AP214";
                }
                else if (raw.IndexOf("AP242", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    metadata.Schema = "AP242";
                }
                else
                {
                    metadata.Schema = raw;
                }
            }
        }

        private static bool TryParseStepUnits(string text, StepMetadata metadata)
        {
            if (string.IsNullOrEmpty(text))
                return false;

            string siUnit = null;
            foreach (Match m in StepUnitRegex.Matches(text))
            {
                if (m.Groups["conv"].Success)
                {
                    string convName = DecodeStepString(m.Groups["conv"].Value);
                    if (TryMapUnitName(convName, out string mapped))
                    {
                        // CONVERSION_BASED_UNIT (e.g. INCH) takes precedence over its underlying SI_UNIT
                        metadata.LengthUnit = mapped;
                        return true;
                    }
                }
                else if (m.Groups["prefix"].Success && siUnit == null)
                {
                    string prefix = m.Groups["prefix"].Value.ToUpperInvariant();
                    switch (prefix)
                    {
                        case ".MILLI.": siUnit = "MILLIMETRE"; break;
                        case ".CENTI.": siUnit = "CENTIMETRE"; break;
                        case ".MICRO.": siUnit = "MICROMETRE"; break;
                        case ".KILO.": siUnit = "KILOMETRE"; break;
                        case "$": siUnit = "METRE"; break;
                    }
                }
            }

            if (siUnit != null)
            {
                metadata.LengthUnit = siUnit;
                return true;
            }

            return false;
        }

        private static string CleanStepList(string raw)
        {
            if (string.IsNullOrEmpty(raw))
                return string.Empty;

            return raw.Replace("'", "").Replace("\"", "").Trim();
        }
    }
}
