# STP-Quicklook Design System (`DESIGN.md`)

## 1. Identity & Aesthetic Philosophy
**Cold Industrial Precision CAD Workbench** — inspired by **Shapr3D**, **Plasticity**, and **Teenage Engineering**.

STP-Quicklook is an engineering inspection instrument, not a consumer web app. Every pixel outside the 3D viewport must justify its existence by serving mechanical inspection, metrological accuracy, or rapid keyboard-driven workflow.

- **Viewport-First Hierarchy:** The 3D CAD model commands >88% of the screen area. Top and center regions of the viewport remain completely unobstructed.
- **Tactile Matte Surfaces:** Inspector panels, popovers, and modals use solid, high-contrast matte surfaces with `1px solid` hairline borders instead of stacked glassmorphism blurs.
- **High-Signal Accent:** A single high-visibility **Technical Engineering Orange (`#EA580C`)** marks active tools, datum planes, measurement callouts, and interactive focus rings against neutral graphite and slate surfaces.

---

## 2. Theme Architecture & Color Palette
The workbench operates in two calibrated themes controlled via `data-theme="dark"` (default) and `data-theme="light"` (alongside `.theme-light` class compatibility on `<html>` and `<body>`).

Strict discipline: **3 neutral surface tiers + 1 technical accent + semantic status tokens**.

### 2.1 Industrial Dark (`data-theme="dark"` — Default)
| Token | Value | Role |
| :--- | :--- | :--- |
| `--token-bg-canvas` | `radial-gradient(circle at 50% 42%, #1A1E26 0%, #111317 100%)` | 3D Viewport Backdrop |
| `--token-bg-canvas-solid` | `#111317` | Solid Viewport Fallback |
| `--token-bg-panel` | `#15181E` | Matte Inspector Drawer, Cards, Popovers, Modals |
| `--token-bg-panel-solid` | `#15181E` | Opaque Surface Base |
| `--token-bg-panel-elevated` | `#1C2028` | Elevated Controls, Inputs, Segmented Buttons |
| `--token-bg-panel-translucent` | `rgba(21, 24, 30, 0.88)` | Bottom-Left Floating Dock & Command Palette (`blur(8px)`) |
| `--token-border-subtle` | `#262B35` | `1px solid` Hairline Structural Border |
| `--token-border-medium` | `#323846` | Control & Input Outlines |
| `--token-border-strong` | `#434B5C` | Emphasized Dividers & Active Outlines |
| `--token-text-primary` | `#F8FAFC` | Primary Titles, Dimension Readouts (15.8:1 contrast) |
| `--token-text-secondary` | `#CBD5E1` | Body Copy, Tree Nodes, Secondary Values |
| `--token-text-muted` | `#94A3B8` | Labels, Units, Inactive Icon Strokes |
| `--token-text-faint` | `#64748B` | Keybinding Hints & Disabled Text |

### 2.2 Studio Light (`data-theme="light"` / `.theme-light`)
| Token | Value | Role |
| :--- | :--- | :--- |
| `--token-bg-canvas` | `radial-gradient(circle at 50% 38%, #F1F4F9 0%, #E2E8F0 100%)` | Studio Light Viewport Backdrop |
| `--token-bg-canvas-solid` | `#F1F4F9` | Solid Viewport Fallback |
| `--token-bg-panel` | `#F8FAFC` | Matte Inspector Drawer, Cards, Popovers, Modals |
| `--token-bg-panel-solid` | `#F8FAFC` | Opaque Surface Base |
| `--token-bg-panel-elevated` | `#FFFFFF` | Elevated Controls, Inputs, Segmented Buttons |
| `--token-bg-panel-translucent` | `rgba(248, 250, 252, 0.90)` | Bottom-Left Floating Dock & Command Palette (`blur(8px)`) |
| `--token-border-subtle` | `#CBD5E1` | `1px solid` Hairline Structural Border |
| `--token-border-medium` | `#94A3B8` | Control & Input Outlines |
| `--token-border-strong` | `#64748B` | Emphasized Dividers & Active Outlines |
| `--token-text-primary` | `#0F172A` | Primary Titles, Dimension Readouts (17.4:1 contrast) |
| `--token-text-secondary` | `#334155` | Body Copy, Tree Nodes, Secondary Values |
| `--token-text-muted` | `#475569` | Labels, Units, Inactive Icon Strokes |
| `--token-text-faint` | `#64748B` | Keybinding Hints & Disabled Text |

### 2.3 Primary Technical Accent & Semantic Status Tokens
| Token | Value | Role |
| :--- | :--- | :--- |
| `--token-accent` | `#EA580C` | Primary Technical Engineering Orange |
| `--token-accent-primary` | `#EA580C` | Alias for Primary Accent |
| `--token-accent-hover` | `#F97316` | Hover / High-Luminance Accent |
| `--token-accent-active` | `#C2410C` | Pressed / Active State |
| `--token-accent-subtle` | `rgba(234, 88, 12, 0.14)` | Active Tool Pill & Selection Fill |
| `--token-border-active` | `rgba(249, 115, 22, 0.45)` | Active Control Hairline Border |
| `--token-focus-ring` | `0 0 0 2px rgba(234, 88, 12, 0.35)` | Keyboard Focus Ring |
| `--token-status-success-text` | `#10B981` (Dark) / `#059669` (Light) | Watertight / Safe Draft / Pass |
| `--token-status-warning-text` | `#F59E0B` (Dark) / `#B45309` (Light) | Marginal Draft / Isolation Banner |
| `--token-status-error-text` | `#EF4444` (Dark) / `#DC2626` (Light) | Undercut / Non-Manifold / Fault |

---

## 3. Spatial Layout & 1024×768 QuickLook Ergonomics

QuickLook preview windows default to compact desktop dimensions (often `1024×768` or smaller). The spatial layout prevents overlap at all viewport sizes:

1. **Bottom-Left Floating Compact Dock (`#toolbar-dock`):**
   - Anchored at `bottom: 14px; left: 14px;`.
   - Leaves the top and center of the 3D canvas 100% unobstructed.
   - **Never hides functional tool groups** (`[data-segment="display"]`, `[data-segment="hierarchy"]`) when the Right Inspector Drawer opens.
2. **Top-Left Minimalist Telemetry Badge (`#info-badge`):**
   - Anchored at `top: 14px; left: 14px;`.
   - Displays part filename, bounding envelope (`L × W × H`), and parse/topology status with `user-select: text` enabled for copying.
3. **Top-Right HUD Cluster & Interactive 3D ViewCube (`#hud-top-right`, `#viewcube-container`):**
   - Shifts smoothly left by `360px` (`--token-drawer-width`) when the Right Inspector Drawer opens.
4. **3D Orientation Triad (`#triad-container`):**
   - Positioned cleanly above the bottom-left dock (`bottom: 68px; left: 14px;`) using `z-index: var(--token-z-triad)` (no inline `z-index: 999`).
5. **Right Inspector Drawer (`#inspector-drawer`):**
   - Matte solid `#15181E` (Dark) / `#F8FAFC` (Light) panel, `360px` wide, `1px solid` left border, housing 6 workbench tabs: **Tree**, **Measure**, **Section**, **Mass**, **Analysis**, and **Export (Capture Studio)**.
6. **`Ctrl+K` Command Palette (`#command-palette-modal`):**
   - Instant keyboard-first launcher for all tools, display modes (**Shaded + Edges**, **Shaded**, **Wireframe**, **Hidden Line Removed (HLR)**, **Matcap Studio**, **Zebra Stripes**), camera orientations, unit switching, and Capture Studio presets.

---

## 4. Typography & Numeric Precision
- **UI Sans Font Stack:** `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`
- **Technical Monospace Stack:** `'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, ui-monospace, monospace`
- **Tabular Numerals:** `font-variant-numeric: tabular-nums` is enforced on all dimension readouts, coordinates, bounding boxes, angles, mass/volume figures, triangle counts, and progress percentages so columns never jitter during live manipulation.
- **Direct Copyability (`user-select: text`):** Measurement values (`#measure-dist`, `#measure-deltas`, `#measure-extra`, `#measure-angle`, `.measure-pin-item`), physical properties (`#prop-vol`, `#prop-area`, `#prop-bbox`, `#active-mat-weight`, `#com-coords-readout`), and file metadata (`#badge-filename`, `#dim-text`, `#status-text`) explicitly enable `user-select: text`.

---

## 5. Z-Index Stacking Scale (`--token-z-*`)
All floating layers adhere strictly to a 10-step token scale with zero ad-hoc inline `z-index` overrides:

| Token | Value | Layer |
| :--- | :--- | :--- |
| `--token-z-triad` | `200` | 3D Orientation Triad & Safe Frame Viewfinder Overlay |
| `--token-z-hints` | `300` | Bottom Shortcuts Bar |
| `--token-z-viewcube` | `500` | 3D Interactive ViewCube |
| `--token-z-toolbar` | `600` | Bottom-Left Floating Compact Tool Dock |
| `--token-z-isolate` | `700` | Isolate Mode Status Banner |
| `--token-z-hud` | `800` | Top-Left Telemetry Badge, Top-Right HUD, Draft Legend |
| `--token-z-drawer` | `1000` | Right Inspector Drawer |
| `--token-z-popover` | `1200` | Unit Selector Menu & Body Appearance Popover |
| `--token-z-updater` | `1300` | In-App Auto-Updater Pill |
| `--token-z-modal` | `1800` | 2D Blueprint Studio Modal & `Ctrl+K` Command Palette |
| `--token-z-tooltip` | `2000` | Smart Snap Cursor Tooltip & Toast Notifications |

---

## 6. Anti-Slop Engineering Rules
1. **Zero Raw OS Emojis:** No Unicode emojis (`🌳`, `👁️`, `👻`, `🎨`, `🎯`, `💥`, `📐`, `🔲`, `🔝`, `➡️`, `⚖️`, `🖨️`, `🔍`, `⚠️`) in HTML or UI JavaScript. All icons use crisp `1.5px`–`1.8px` monochrome technical SVG vector paths with `currentColor`.
2. **Backdrop Blur Discipline:** `backdrop-filter: blur(8px)` is restricted exclusively to the **Bottom-Left Floating Dock** and the **Command Palette** overlay. All inspector drawers, cards, popovers, and badges use solid matte surfaces.
3. **Strict CSP Compliance:** Zero inline `<script>` blocks and zero inline `onclick="..."` attributes in `viewer.html`. `script-src` is locked to `'self' https://step-viewer.local` without `'unsafe-inline'`.
4. **3-Mode Capture Studio:**
   - **Mode 1 — Studio Render (`studio` / `clean`):** Zero-clutter 1×/2×/4K render with Transparent, Studio Dark, Technical White, or Blueprint backdrop.
   - **Mode 2 — Engineering Review Shot (`review`):** Calibrated real-world dynamic scale bar, active 3D dimensions, and optional 2D engineering callout pin/banner.
   - **Mode 3 — ISO 7200 Technical Spec Sheet (`spec_sheet` / `full`):** Hairline `1px` ISO 7200 drawing frame and structured title block with accurate multi-unit dimensions (`mm`, `cm`, `m`, `in`, `ft`), summed multi-body assembly mass, format standard, optional 2×2 4-View Contact Sheet (`Iso`, `Front`, `Top`, `Right`), and opt-in monochrome QR cell (off by default).
