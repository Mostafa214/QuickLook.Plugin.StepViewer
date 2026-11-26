using System;
using System.IO;
using System.Text;
using Xunit;
using QuickLook.Plugin.StepViewer;

namespace QuickLook.Plugin.StepViewer.Tests
{
    public class Wave1AMetadataParserTests : IDisposable
    {
        private readonly string _tempDir;

        public Wave1AMetadataParserTests()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "StepViewerWave1AMeta_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_tempDir);
        }

        public void Dispose()
        {
            if (Directory.Exists(_tempDir))
            {
                try
                {
                    Directory.Delete(_tempDir, recursive: true);
                }
                catch (IOException)
                {
                    // Temp directory cleanup best-effort on Windows
                }
            }
        }

        private static string BuildIgesFile(string globalSectionData, string startText = "IGES Start Section")
        {
            var sb = new StringBuilder();
            sb.Append(startText.PadRight(72).Substring(0, 72));
            sb.Append("S      1\r\n");

            int seq = 1;
            for (int offset = 0; offset < globalSectionData.Length; offset += 72)
            {
                int take = Math.Min(72, globalSectionData.Length - offset);
                string chunk = globalSectionData.Substring(offset, take).PadRight(72);
                sb.Append(chunk);
                sb.Append('G');
                sb.Append(seq.ToString().PadLeft(7));
                sb.Append("\r\n");
                seq++;
            }

            return sb.ToString();
        }

        private static byte[] CreateOle2WithUtf16Markers(int totalLength, params string[] utf16Markers)
        {
            byte[] data = new byte[totalLength];
            byte[] magic = { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 };
            Array.Copy(magic, data, magic.Length);

            int offset = 512;
            foreach (string marker in utf16Markers)
            {
                byte[] encoded = Encoding.Unicode.GetBytes(marker);
                if (offset + encoded.Length <= data.Length)
                {
                    Array.Copy(encoded, 0, data, offset, encoded.Length);
                    offset += encoded.Length + 16;
                }
            }

            return data;
        }

        #region 1. IGES Global Section Exact Parameter Unit Parsing

        [Fact]
        public void ExtractMetadata_IgesMillimetres_NotCorruptedByStray1Or6Tokens()
        {
            // Param 9 = 6 (float precision), Param 16 = 1 (line weight gradations),
            // Param 14 = 2 (MILLIMETRE), Param 15 = 2HMM.
            // Previously, stray "1" or "6" later in the Global section overwrote LengthUnit.
            string global =
                "1H,,1H;,8Hgear.igs,8Hgear.igs,10HSolidWorks,6HVer1.0," +
                "32,38,6,308,15,8Hgear.igs,1.0,2,2HMM,1,0.001," +
                "15H20250101.120000,0.0001,100.0,4HJane,4HCorp,11,0,15H20250101.120000;";

            string path = Path.Combine(_tempDir, "gear_mm.igs");
            File.WriteAllText(path, BuildIgesFile(global), Encoding.ASCII);

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("IGES", meta.Format);
            Assert.Equal("MILLIMETRE", meta.LengthUnit);
            Assert.Equal("gear.igs", meta.FileName);
            Assert.Equal("SolidWorks", meta.OriginatingSystem);
            Assert.Equal("Jane", meta.Author);
            Assert.Equal("Corp", meta.Organization);
        }

        [Fact]
        public void ExtractMetadata_IgesInches_WithStray2And6Tokens_ReturnsInch()
        {
            // Param 14 = 1 (INCH), Param 15 = 4HINCH; Param 9 = 6, Param 16 = 2 (stray tokens).
            string global =
                "1H,,1H;,10Hflange.igs,10Hflange.igs,5HCATIA,4HV5R6," +
                "32,38,6,308,15,10Hflange.igs,1.0,1,4HINCH,2,0.001," +
                "15H20250102.080000,0.0001,50.0,3HBob,4HAcme,11,0,15H20250102.080000;";

            string path = Path.Combine(_tempDir, "flange_in.iges");
            File.WriteAllText(path, BuildIgesFile(global), Encoding.ASCII);

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("IGES", meta.Format);
            Assert.Equal("INCH", meta.LengthUnit);
        }

        [Fact]
        public void ExtractMetadata_IgesMetres_WithStray1And2Tokens_ReturnsMetre()
        {
            // Param 14 = 6 (METRE), Param 15 = 1HM; Param 16 = 1, Param 23 = 2.
            string global =
                "1H,,1H;,8Hhull.igs,8Hhull.igs,5HRhino,3H8.0," +
                "32,38,6,308,15,8Hhull.igs,1.0,6,1HM,1,0.001," +
                "15H20250103.090000,0.0001,250.0,3HAli,4HYard,2,0,15H20250103.090000;";

            string path = Path.Combine(_tempDir, "hull_m.igs");
            File.WriteAllText(path, BuildIgesFile(global), Encoding.ASCII);

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("IGES", meta.Format);
            Assert.Equal("METRE", meta.LengthUnit);
        }

        [Fact]
        public void ExtractMetadata_IgesCustomDelimitersAndHollerithWithEmbeddedCommas_PreservesIndices()
        {
            // Custom param delimiter '|' and record delimiter '$'.
            // Also includes an omitted parameter (empty slot) and Hollerith string containing ',' and ';'.
            string global =
                "1H||1H$|12Hpart,1;2.igs||9HCustomCAD|4H1.0 |32|38|6|308|15|12Hpart,1;2.igs|1.0|1|2HIN|2|0.01|15H20250201.000000$";

            string path = Path.Combine(_tempDir, "custom_delim.igs");
            File.WriteAllText(path, BuildIgesFile(global), Encoding.ASCII);

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("IGES", meta.Format);
            Assert.Equal("INCH", meta.LengthUnit);
            Assert.Equal("part,1;2.igs", meta.FileName);
            Assert.Equal("CustomCAD", meta.OriginatingSystem);
        }

        [Fact]
        public void ExtractMetadata_IgesUnitFlag3_UsesParameter15UnitName()
        {
            // Flag 3 defers to parameter 15 (unit name). Omitted params 1 and 2 use defaults (',' and ';').
            string global =
                ",,9Hblock.igs,9Hblock.igs,3HNX ,4H2206,32,38,6,308,15,9Hblock.igs,1.0,3,2HCM,1,0.001;";

            string path = Path.Combine(_tempDir, "flag3_cm.igs");
            File.WriteAllText(path, BuildIgesFile(global), Encoding.ASCII);

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("IGES", meta.Format);
            Assert.Equal("CENTIMETRE", meta.LengthUnit);
        }

        #endregion

        #region 2. >8 KB .gltf Validation

        [Fact]
        public void IsGltfFile_AcceptsValidGltf_WithAssetAfterFirst8KB()
        {
            // Place >16 KB of nodes/extras before the "asset" object.
            var sb = new StringBuilder();
            sb.Append("{\"extras\":{\"padding\":\"");
            sb.Append(new string('A', 20000));
            sb.Append("\"},\"scenes\":[{\"nodes\":[]}],\"asset\":{\"version\":\"2.0\",\"generator\":\"UnitTest\"}}");

            string path = Path.Combine(_tempDir, "large_header.gltf");
            File.WriteAllText(path, sb.ToString(), Encoding.UTF8);

            Assert.True(StepMetadataParser.IsGltfFile(path));
            Assert.True(StepMetadataParser.IsValidCadFile(path));
            Assert.Equal("GLTF", StepMetadataParser.ExtractMetadata(path).Format);
        }

        [Fact]
        public void IsGltfFile_RejectsLargeNonGltfJsonWithoutAsset()
        {
            var sb = new StringBuilder();
            sb.Append("{\"data\":\"");
            sb.Append(new string('B', 16000));
            sb.Append("\",\"version\":\"1.0\"}");

            string path = Path.Combine(_tempDir, "not_gltf.gltf");
            File.WriteAllText(path, sb.ToString(), Encoding.UTF8);

            Assert.False(StepMetadataParser.IsGltfFile(path));
        }

        #endregion

        #region 3. UTF-8 STEP Title & Escapes + Tail Unit Scanning

        [Fact]
        public void ExtractMetadata_StepUtf8FileNameAndEscapes_ArePreserved()
        {
            string step =
                "ISO-10303-21;\r\n" +
                "HEADER;\r\n" +
                "FILE_DESCRIPTION(('UTF-8 model'),'2;1');\r\n" +
                "FILE_NAME('歯車アセンブリ_Geh\\X2\\00E4\\X0\\use.step','2025-03-01T10:00:00',('Müller'),('株式会社テスト'),'PRE','SolidWorks 2025','');\r\n" +
                "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\r\n" +
                "ENDSEC;\r\n" +
                "DATA;\r\n" +
                "#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\r\n" +
                "ENDSEC;\r\n" +
                "END-ISO-10303-21;\r\n";

            string path = Path.Combine(_tempDir, "utf8_model.step");
            File.WriteAllText(path, step, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("STEP", meta.Format);
            Assert.Equal("AP214", meta.Schema);
            Assert.Equal("歯車アセンブリ_Gehäuse.step", meta.FileName);
            Assert.Equal("Müller", meta.Author);
            Assert.Equal("株式会社テスト", meta.Organization);
            Assert.Equal("MILLIMETRE", meta.LengthUnit);
        }

        [Fact]
        public void ExtractMetadata_LargeStepFile_FindsUnitsInTailChunk()
        {
            var sb = new StringBuilder();
            sb.AppendLine("ISO-10303-21;");
            sb.AppendLine("HEADER;");
            sb.AppendLine("FILE_DESCRIPTION(('Large STEP'),'2;1');");
            sb.AppendLine("FILE_NAME('tail_unit_part.step','2025-03-01T10:00:00',('Eng'),('Org'),'PRE','CAD','');");
            sb.AppendLine("FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));");
            sb.AppendLine("ENDSEC;");
            sb.AppendLine("DATA;");

            // Emit >64 KB of geometry points before any unit entities (beyond 32 KB preamble cap).
            for (int i = 1; i <= 1500; i++)
            {
                sb.Append('#').Append(i).Append("=CARTESIAN_POINT('P").Append(i).Append("',(1.23456,2.34567,3.45678));\r\n");
            }

            // Place unit definitions at the tail, including a DEGREE conversion unit that must not override length.
            sb.AppendLine("#9990=CONVERSION_BASED_UNIT('DEGREE',#9991);");
            sb.AppendLine("#9992=(CONVERSION_BASED_UNIT('INCH',#9993)LENGTH_UNIT()NAMED_UNIT(#9994));");
            sb.AppendLine("#9995=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));");
            sb.AppendLine("ENDSEC;");
            sb.AppendLine("END-ISO-10303-21;");

            string path = Path.Combine(_tempDir, "large_tail_inch.step");
            File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("STEP", meta.Format);
            Assert.Equal("AP242", meta.Schema);
            Assert.Equal("INCH", meta.LengthUnit);
        }

        [Fact]
        public void ExtractMetadata_LargeStepFile_FindsMetreSiUnitInTailChunk()
        {
            var sb = new StringBuilder();
            sb.AppendLine("ISO-10303-21;");
            sb.AppendLine("HEADER;");
            sb.AppendLine("FILE_NAME('tail_metre.step','2025-03-01',('A'),('O'),'P','S','');");
            sb.AppendLine("FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));");
            sb.AppendLine("ENDSEC;");
            sb.AppendLine("DATA;");
            for (int i = 1; i <= 1500; i++)
            {
                sb.Append('#').Append(i).Append("=CARTESIAN_POINT('V").Append(i).Append("',(0.0,0.0,0.0));\r\n");
            }
            sb.AppendLine("#9990=CONVERSION_BASED_UNIT('DEGREE',#9991);");
            sb.AppendLine("#9992=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));");
            sb.AppendLine("ENDSEC;");
            sb.AppendLine("END-ISO-10303-21;");

            string path = Path.Combine(_tempDir, "large_tail_metre.step");
            File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));

            var meta = StepMetadataParser.ExtractMetadata(path);
            Assert.Equal("METRE", meta.LengthUnit);
        }

        #endregion

        #region 4. Tightened IGES Preamble & Gen 1 OLE2 SolidWorks Check

        [Fact]
        public void IsIgesFile_RejectsLooseTextAndMalformed80ColumnHeaders()
        {
            string plainIgesMention = Path.Combine(_tempDir, "notes.iges");
            File.WriteAllText(plainIgesMention, "This plain text file just mentions IGES format somewhere in the body and is over eighty characters long for testing.\r\n");

            string badSequence = Path.Combine(_tempDir, "badseq.igs");
            File.WriteAllText(badSequence, "Start section text".PadRight(72) + "S  ABC1\r\n");

            string shortLine = Path.Combine(_tempDir, "short.igs");
            File.WriteAllText(shortLine, "Short line\r\n" + "Second line".PadRight(72) + "S      1\r\n");

            string directoryFirst = Path.Combine(_tempDir, "dirfirst.igs");
            File.WriteAllText(directoryFirst, "Directory entry".PadRight(72) + "D      1\r\n");

            string validStart = Path.Combine(_tempDir, "valid.igs");
            File.WriteAllText(validStart, "Valid IGES Start".PadRight(72) + "S      1\r\n");

            Assert.False(StepMetadataParser.IsIgesFile(plainIgesMention));
            Assert.False(StepMetadataParser.IsIgesFile(badSequence));
            Assert.False(StepMetadataParser.IsIgesFile(shortLine));
            Assert.False(StepMetadataParser.IsIgesFile(directoryFirst));
            Assert.True(StepMetadataParser.IsIgesFile(validStart));
        }

        [Fact]
        public void IsSolidWorksFile_RejectsRenamedNonSolidWorksOle2_AcceptsSolidWorksOle2()
        {
            string renamedWordDoc = Path.Combine(_tempDir, "renamed_doc.sldprt");
            File.WriteAllBytes(renamedWordDoc, CreateOle2WithUtf16Markers(4096, "Root Entry", "WordDocument", "1Table"));

            string renamedExcel = Path.Combine(_tempDir, "renamed_xls.sldasm");
            File.WriteAllBytes(renamedExcel, CreateOle2WithUtf16Markers(4096, "Root Entry", "Workbook", "SummaryInformation"));

            string bareOle2 = Path.Combine(_tempDir, "bare_ole2.sldprt");
            File.WriteAllBytes(bareOle2, CreateOle2WithUtf16Markers(4096));

            string validSwPart = Path.Combine(_tempDir, "real_gen1.sldprt");
            File.WriteAllBytes(validSwPart, CreateOle2WithUtf16Markers(4096, "Root Entry", "swXmlContents", "Contents"));

            string validSwAsm = Path.Combine(_tempDir, "real_gen1.sldasm");
            File.WriteAllBytes(validSwAsm, CreateOle2WithUtf16Markers(4096, "Root Entry", "Contents", "Preview"));

            string wrongExtWithMarkers = Path.Combine(_tempDir, "actually_sw.doc");
            File.WriteAllBytes(wrongExtWithMarkers, CreateOle2WithUtf16Markers(4096, "Root Entry", "SldWorks", "Contents"));

            Assert.False(StepMetadataParser.IsSolidWorksFile(renamedWordDoc));
            Assert.False(StepMetadataParser.IsSolidWorksFile(renamedExcel));
            Assert.False(StepMetadataParser.IsSolidWorksFile(bareOle2));
            Assert.True(StepMetadataParser.IsSolidWorksFile(validSwPart));
            Assert.True(StepMetadataParser.IsSolidWorksFile(validSwAsm));
            Assert.False(StepMetadataParser.IsSolidWorksFile(wrongExtWithMarkers));
        }

        #endregion
    }
}
