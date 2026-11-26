# ADR 0012: Dual-Plane Stencil Bitmasks and SolidWorks `.SLDASM` Configuration Geometry Preservation

## Status
Accepted (STP-Quicklook v4.0.0 — Wave 1B / Wave 2)

## Context
Two distinct correctness issues in v3.x affected solid sectioning and SolidWorks assembly fidelity:

1. **Dual-Plane Section Capping Stencil Interference:**
   ADR 0004 introduced two-pass stencil buffer capping (`IncrementWrapStencilOp` / `DecrementWrapStencilOp`) for a single clipping plane. When extending sectioning to simultaneous dual-plane (or orthogonal half-section / box-clip) cuts, sharing a single 8-bit stencil counter across two clipping planes causes back-face/front-face counts from Plane A and Plane B to cancel or alias each other, corrupting cap visibility where the two cut planes intersect.

2. **SolidWorks `.SLDASM` Configuration Geometry Clobbering (Q7):**
   In v3.x `solidworksLoader.js`, when an assembly component existed in the `.SLDASM` container's `FaceTessellations/*` chunks **and** a sibling `.SLDPRT` file was found on disk, the loader unconditionally replaced the assembly's `FaceTessellations` mesh with the sibling `.SLDPRT` mesh whenever the sibling had painted `brepFaces`. Because a `.SLDPRT` file only stores its last-saved active configuration in `Contents/DisplayLists`, while the `.SLDASM`'s `FaceTessellations` stores the exact configuration-specific geometry (e.g., an M6x20 bolt vs. M6x40 bolt or a suppressed boss configuration) referenced by the assembly, overwriting `FaceTessellations` with sibling `.SLDPRT` geometry silently displayed the wrong part configuration!

## Decision
1. **Dual-Plane Stencil Bitmasks (`0x01` / `0x02`):**
   - Partition the 8-bit stencil buffer into independent per-plane bitmasks:
     - **Plane A:** `stencilWriteMask = 0x01`, `stencilFuncMask = 0x01` (bit 0)
     - **Plane B:** `stencilWriteMask = 0x02`, `stencilFuncMask = 0x02` (bit 1)
   - Each section plane performs its back-face / front-face parity toggle (`InvertStencilOp` under its own bitmask) without altering the other plane's bit, and each cap plane tests `NotEqualStencilFunc` against `0` masked by its own bit (`0x01` or `0x02`) while clipped by the other active plane.
   - This eliminates stencil crosstalk between planes while keeping stencil clear cost to a single `clearStencil()` per frame.

2. **SolidWorks `.SLDASM` `FaceTessellations` Geometry Preservation (Q7):**
   - When an `.SLDASM` component has valid tessellation in `FaceTessellations/*`, its geometry (`position`, `normal`, `triangles`) is **always preserved** as the authoritative configuration geometry.
   - Sibling `.SLDPRT` files (fetched via `/cad-sibling?name=...&id=<tokenId>`) are consulted **only** to inject appearance metadata (part base color, optical transparency/shininess, and per-face `brepFaces` colors when face counts/topology match) unless `FaceTessellations` geometry is absent or empty, in which case the sibling `.SLDPRT` geometry serves as a fallback.
   - Assembly cache keys in `ModelCache_v8` incorporate a deterministic fingerprint of sibling `.SLDPRT` sizes/hashes so updating a sibling part invalidates the cached assembly cleanly.

## Consequences
- **Positive:** Dual-plane section caps render without stencil aliasing; multi-configuration SolidWorks assemblies always display the exact geometry saved for the active assembly configuration while still inheriting per-face colors and optical properties from sibling `.SLDPRT` files.
- **Trade-offs:** When a sibling `.SLDPRT` has a different face count than the assembly's configuration-specific `FaceTessellations` mesh, only the part-level base color and optical properties are injected (per-face index mapping is skipped rather than misapplying colors to wrong faces).
