# ADR 0008: SolidWorks Stateful MFC CArchive VisualStates & Forward DisplayLists Per-Face Appearance Decoding

## Status
Accepted

## Context
In STP-Quicklook v3.0, SolidWorks (`.SLDPRT` / `.SLDASM`) appearance decoding in `Assets/js/solidworksLoader.js` relied on two brittle byte-scanning heuristics that failed on real multi-colored SolidWorks parts and assemblies:

1. **Misidentified Dynamic MFC Class Tag (`0x09 0x80`):**
   `extractAppearancePalette` scanned `ThirdPtyStore/VisualStates` for the literal byte sequence `0x09 0x80 [R, G, B, 0x00]`, assuming `0x8009` was a fixed magic constant for painted appearances. In reality, `0x8009` is a dynamic MFC `CArchive` existing-class tag (`0x8000 | classId`) whose meaning depends entirely on the order in which classes were first serialized in that archive. In assemblies such as `ChilickAssem.SLDASM`, `classId = 9` is `moExtFeature_c`, immediately followed by two 16-bit MFC object back-references (`0c 00 0d 00`), which the heuristic falsely decoded as `RGB(12, 0, 13)`.
2. **Default Base Color Overwrite:**
   `extractAppearanceColor` overwrote default SolidWorks steel (`RGB(202, 209, 238)`) with `paintedColors[0]`, painting entire bodies in a single face accent color when per-face appearances were present.
3. **Backwards DisplayLists Scanning & Round-Robin Color Assignment:**
   In `Contents/DisplayLists`, SolidWorks serializes each `uoTempFaceTessData_c` face record as a **6-descriptor triangle strip table FOLLOWED BY face metadata and its UTF-16LE `mo*SurfIdRep_c` identifier**. `extractPerFaceAppearances` scanned *backwards* before `tbl.start`, which was systematically off-by-one (missing Table 0 and attaching Table `i-1`'s `SurfIdRep_c` to Table `i`), and then assigned colors round-robin (`paintedColors[nextColorIdx % paintedColors.length]`) instead of resolving actual face/feature bindings.
4. **Transient Face IDs Post-Rebuild:**
   After feature rebuilds (e.g., Shell or Cut-Extrude operations in `BackStand.SLDPRT`), transient numeric `faceId` values stored in `moFaceRef_c` can diverge from `Contents/DisplayLists`, whereas topological `SurfIdRep_c` strings (e.g., `moShellSurfIdRep_c,40,<moFromSktEntSurfIdRep_c,37,10>`) remain invariant.

## Decision
Replace heuristic byte scanning and backwards table scanning in `Assets/js/solidworksLoader.js` with a clean-room, general-purpose stateful MFC `CArchive` parser and forward `DisplayLists` binder:

1. **Stateful MFC `CArchive` Parser (`parseVisualStates`):**
   - Read `docVersion` dynamically as `u32` at offset `0` (never hardcode SolidWorks release numbers such as `17000` / `0x4268`), verifying the `u32(0)` header guard at offset `4` and root `visStateKeyData_c` at offset `8`.
   - Maintain 1-based MFC `CArchive` `nextId`, `classById`, and `objById` tables:
     - `0x0000`: NULL pointer (preserving NULL `moVisualProperties_c` attributes so assembly components cleanly inherit part-level appearances).
     - `0xFFFF`: new class definition (`u16 schema`, `u16 nameLen`, ASCII `className`), allocating `classId = nextId++` and `objId = nextId++`.
     - `tag & 0x8000`: instance of existing `classId = tag & 0x7FFF`, allocating `objId = nextId++`.
     - `0 < tag < 0x8000`: back-reference to previously serialized `objById.get(tag)`, resolving shared `visStateVisualPropertiesAttribute_c` / `moVisualProperties_c` colors without duplication.
   - Parse both archive sections following `visStateKeyData_c`'s 32-byte header, UTF-16LE display state name, and 12 zero bytes:
     - **Section 1 (assembly component-context overrides; count is `0` in `.SLDPRT`):** `moContextChainComponent_c` -> component instance name + attributes (`visStateVisualPropertiesAttribute_c`, `visStateVisualStateAttribute_c`, `visStateDisplayStateAttribute_c`). Non-null visual properties populate `componentColorsByName`; NULL attributes cleanly inherit part-level colors and `brepFaces`.
     - **Section 2 (document/part entries):**
       - `moCompHolder_c` -> `baseColor` (part/body default appearance).
       - `moCompFeature_c` -> `featureColorsById` (`featId -> RGB`).
       - `moCompFace_c` -> `moFaceRef_c` (`faceId` at `+16`, primary recursive `SurfIdRep_c` at `+38`, followed by `0x0000`-terminated neighbor `SurfIdRep_c` list) -> `faceColorsById` and `faceColorsBySurfKey`.
   - Recursively serialize `SurfIdRep_c` subclasses (`moFromSktEntSurfIdRep_c`, `moEndFaceSurfIdRep_c`, `moShellSurfIdRep_c`, `moFromSktEnt3IntSurfIdRep_c`, and 2/4-int variants) into canonical comma-separated keys matching `Contents/DisplayLists`.
   - Keep legacy ASCII `moVisualProperties_c` + text regex scanning strictly as a fallback in `extractAppearanceColor` **only** when no structured `visStateKeyData_c` MFC archive is present. Never overwrite default steel with painted face colors.

2. **Forward `DisplayLists` Scanner (`extractPerFaceAppearances`):**
   - For each non-empty `range` in `tableRanges`, scan **forward** in `[tbl.end .. nextTableStart)` (or `dlData.length` for the final table) for MFC UTF-16LE strings (`FF FE FF <len>`) containing `"SurfIdRep_c"`.
   - Take the final match in the range, normalizing `surfKey = str.trim().replace(/,\s*$/, '')`, and read `dlFaceId = readU32LE(dlData, hitOff - 20)` and `dlFeatId = readU32LE(dlData, hitOff - 16)`.
   - Resolve each face's color using exact SolidWorks appearance precedence:
     1. `faceColorsBySurfKey.get(surfKey)` (topological `SurfIdRep_c`, rebuild-resilient)
     2. `faceColorsById.get(dlFaceId)` (transient face ID)
     3. `featureColorsById.get(dlFeatId)` (feature-level override)
     4. `baseColor || DEFAULT_COLOR` (part base appearance)

## Consequences
### Positive
- Eliminates false-positive colors (such as `RGB(12, 0, 13)` in `.SLDASM` assemblies) caused by dynamic MFC class indices.
- Accurately resolves per-face colors even across SolidWorks rebuilds where numeric face IDs drift, using canonical recursive `SurfIdRep_c` keys.
- Preserves exact part base colors (including default steel) and cleanly supports shared face appearances via MFC object back-references, NULL attribute inheritance, and genuine assembly-level `moContextChainComponent_c` overrides.
- Maintains full backward compatibility with non-MFC synthetic or legacy text appearance streams via isolated fallback.

### Negative
- Unrecognized custom `SurfIdRep_c` or `visState*Attribute_c` MFC subclasses added in future SolidWorks releases will gracefully halt sequential parsing at the unknown class (returning all entries parsed up to that point) until their field widths are added to `parseVisualStates`.
