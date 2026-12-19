# Halfstep Design System (Apple Pro x Shapr3D CAD Workbench — v2)

## Visual Philosophy
Halfstep is a tactical CAD surface for esports coaches preparing scrims: one orthographic floor plan, one shared round clock, and four direct lenses (**1. Utility Atlas**, **2. Operator & Odin**, **3. Round Replay + Compare**, **4. Anti-Strat & Veto**). Every pixel serves spatial orientation, round proof, or side-by-side comparison. No dark themes, decorative neon, chatbot boxes, or dashboard card walls.

## Color Tokens
| Token | Value | Role |
| --- | --- | --- |
| `--color-canvas` | `#F5F5F7` | Primary CAD workspace ground (cool architectural neutral) |
| `--color-paper` | `#FFFFFF` | Top command strip, active lens tab, on-demand panels, bottom timeline rail, print sheet |
| `--color-surface-subtle` | `#EFEFF2` | Segmented control track, secondary chips, synthetic provenance pill |
| `--color-hairline` | `#E0E0E0` | 1px precision dividers, borders, table rules |
| `--color-border-strong` | `#C7C7CC` | Secondary button and form borders |
| `--color-field-border` | `#86868B` | High-contrast (`>= 3:1`) toolbar selector outlines |
| `--color-ink` | `#1D1D1F` | Primary headings, architectural double cut walls, active figures, defender marks (`D1–D5`) |
| `--color-ink-muted` | `#515154` | Secondary captions, denominators, axis ticks (`>= 7:1` contrast on `#FFFFFF`) |
| `--color-accent` | `#0066CC` | Single chromatic accent: primary `Watch round` action, active lane hatch, active lens underline, playhead, combat vectors |
| `--color-accent-hover` | `#0052A3` | Hover state for primary accent |
| `--color-accent-ink` | `#FFFFFF` | Text on primary accent surfaces |
| `--color-accent-wash` | `rgba(0, 102, 204, 0.10)` | Search corridor tint and active row/plan highlight |
| `--color-focus` | `#0066CC` | Instant 2px `:focus-visible` outline |

## Neutrality and Accent Budget
- `>= 90%` of the rendered viewport remains neutral (`#F5F5F7`, `#FFFFFF`, `#E3E4E7`, `#E0E0E0`, `#1D1D1F`, `#515154`).
- `#0066CC` is the sole chromatic accent. Evidence state and sides are never encoded by color alone: defenders use solid cut triangles (`D1–D5`), attackers use hollow diamonds (`A1–A5`), damage uses open target rings, kills use arrowheads plus death crosses (`×`), telemetry gaps use hollow rings plus `<= 14 px` wall-clipped stubs (zero gap chords), and rehearsal plans use dashed outlines.

## Typography
- Primary UI family: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif` (zero external font fetches).
- Numeric figures: `font-variant-numeric: tabular-nums` on every count, ratio, timestamp, range, and table column.
- Scale:
  - Headline count: `28px / 30px` (`stat-figure`) and `24px / 28px` (`stat-pct`), weight `600`, letter-spacing `-0.02em`
  - Lens title: `15px / 20px`, weight `600` (active) / `500`
  - UI body / command controls: `14px / 20px`, weight `500`
  - Supporting metadata / captions: `12px–13px / 16px–18px`
  - Minimum legal size anywhere: `12px / 16px`.

## Spatial Discipline and Effective Map Budget
- At `1440 × 900` (`1,296,000 px^2`):
  - Top command strip: `48px` height (`Quarry/Foundry/Harbor`, squad, side, Filters, Self-Scout, Undo, Reset, Fit, Inspect, Print, `Synthetic example`)
  - 4-lens navigation strip: `56px` height (4 equal columns with sibling sub-action shortcuts and 2px active `#0066CC` bottom indicator)
  - Bottom transport rail: `76px` height (`Play/Prev/Next`, `0.25x/1x/2x`, `Skip gaps`, barrier-anchored scrubber, `5v5 drill A ⇄ Evidence` toggle in fiction mode)
  - Borderless stage margins: left callout (`<= 248 × 112 px`) and right 3-row windowed event feed (`<= 248 × 132 px`), leaving **`>= 75%` effective map + breathing area** subtracting ALL permanent UI.
  - On-demand workspace panels (`Impact QA`, `$4,700+`, `Carriers`, `Rehearse`, `Bo3 / Bo5`) and `Filters`/`Inspect` open only when requested; during **Hold Space** split compare, both margin overlays fold away so equal-scale left/right viewports share the full stage.
- **Scale & Grid Distinction:** The CAD reference bar always draws `10 m` (with `5 m` tick) via `camera.scaleBar10mPx()`, distinct from the `8 m` floor-masked origin heatmap analysis cells.
- **Mobile (`390 × 844` and `360 × 800`) & 200% Zoom:** `44px` command strip (with visible provenance badge), `44px` 4-part lens bar (`Atlas`, `Op/Odin`, `Replay`, `Prep`), compact `44px` call strip + full-width bottom sheet on demand, `92px` two-row transport rail, all tap targets `>= 44px`, zero horizontal overflow (`overflow-x: clip`), and vertical-scroll wrap support at `200%` zoom (`720 × 450`).

## Motion, Rendering & Accessibility
- Canvas 2D renders an offscreen static CAD base (or local empirical `2 m` footprint) plus a strict 8-layer foreground at 60fps (`requestAnimationFrame`), with zero per-frame DOM `replaceChildren()`.
- `prefers-reduced-motion: reduce` disables transitions (`0.01ms`) and continuous autoplay while retaining exact discrete event stepping.
- Full keyboard parity: `Space` hold-to-compare (`>= 220 ms` hold, short tap/Enter latch), `K` play/pause, `Left`/`Right` arrow `±1 s`, `[`/`]` strict event step, `F`/`0` fit, `Escape` cancel/close with deterministic focus restoration, `aria-live` announcements, and keyboard-accessible actor/event lists.

## Provenance & Mode Boundaries
- Public builds display `Synthetic example` visibly on desktop, mobile, and the 1-page print brief, and map internal key `canal` to `Harbor` exclusively in fiction mode.
- Scripted `5v5 drill A/B` pairs and synthetic `Calibrated demo` circles are strictly public-fiction features and are never exposed or drawn in authorized local mode.
- Never display Riot logos, official minimaps, game assets, or unpromoted landing predictions.
