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
        public string Schema { get; set; } = "STEP CAD";
        public string RawSchema { get; set; } = string.Empty;
        public string LengthUnit { get; set; } = "MILLIMETRE";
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
                metadata.FileName = parameters[2].Trim();
            if (parameters.Count >= 4 && !string.IsNullOrWhiteSpace(parameters[3]))
            {
                if (string.IsNullOrEmpty(metadata.FileName))
                    metadata.FileName = parameters[3].Trim();
            }
            if (parameters.Count >= 5 && !string.IsNullOrWhiteSpace(parameters[4]))
                metadata.OriginatingSystem = parameters[4].Trim();

            string unitFlag = parameters.Count > IgesUnitFlagIndex ? parameters[IgesUnitFlagIndex].Trim() : string.Empty;
            string unitName = parameters.Count > IgesUnitNameIndex ? parameters[IgesUnitNameIndex].Trim() : string.Empty;
            if (TryResolveIgesUnit(unitFlag, unitName, out string resolvedUnit))
                metadata.LengthUnit = resolvedUnit;

            if (parameters.Count >= 18 && !string.IsNullOrWhiteSpace(parameters[17]))
                metadata.Timestamp = parameters[17].Trim();
            if (parameters.Count >= 21 && !string.IsNullOrWhiteSpace(parameters[20]))
                metadata.Author = parameters[20].Trim();
            if (parameters.Count >= 22 && !string.IsNullOrWhiteSpace(parameters[21]))
                metadata.Organization = parameters[21].Trim();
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

        private static void ParseStepFileName(string text, StepMetadata metadata)
        {
            var match = Regex.Match(
                text,
                @"FILE_NAME\s*\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*,\s*\(([^)]*)\)\s*,\s*\(([^)]*)\)\s*,\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'",
                RegexOptions.IgnoreCase);
            if (match.Success)
            {
                string originalName = DecodeStepString(match.Groups[1].Value).Trim();
                if (!string.IsNullOrEmpty(originalName))
                    metadata.FileName = originalName;

                metadata.Timestamp = DecodeStepString(match.Groups[2].Value).Trim();
                metadata.Author = DecodeStepString(CleanStepList(match.Groups[3].Value));
                metadata.Organization = DecodeStepString(CleanStepList(match.Groups[4].Value));
                metadata.OriginatingSystem = DecodeStepString(match.Groups[6].Value).Trim();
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
                string raw = match.Groups[1].Value.Trim();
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
