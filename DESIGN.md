# Halfstep Design System (Apple Pro x Shapr3D CAD Workbench)

## Visual Philosophy
Halfstep is a tactical CAD surface for esports coaches preparing scrims: one map, one clock, one persistent selection. Every pixel serves spatial orientation, round proof, or direct comparison. No decorative neon, no chatbot prompt boxes, no dashboard card walls.

## Color Tokens
| Token | Value | Role |
| --- | --- | --- |
| `--color-canvas` | `#F5F5F7` | Primary CAD workspace ground (cool architectural neutral) |
| `--color-paper` | `#FFFFFF` | Floating inspector, top command strip, bottom timeline rail, print sheet |
| `--color-surface-subtle` | `#EFEFF2` | Segmented control track, secondary chips, synthetic badge |
| `--color-hairline` | `#E0E0E0` | 1px precision dividers, borders, table rules |
| `--color-ink` | `#1D1D1F` | Primary headings, architectural walls, active figures, defender marks |
| `--color-ink-muted` | `#515154` | Secondary captions, denominators, axis ticks (>= 7:1 contrast on `#FFFFFF`) |
| `--color-accent` | `#0066CC` | Single interactive accent: primary action, active lane hatch, selected mark, playhead |
| `--color-accent-hover` | `#0052A3` | Hover state for primary accent |
| `--color-accent-ink` | `#FFFFFF` | Text on primary accent surfaces |
| `--color-accent-wash` | `rgba(0, 102, 204, 0.10)` | Search corridor fill and selected row tint |
| `--color-focus` | `#0066CC` | Instant 2px `:focus-visible` outline |

## Neutrality and Accent Budget
- >= 90% of the rendered viewport remains neutral (`#F5F5F7`, `#FFFFFF`, `#E0E0E0`, `#1D1D1F`, `#515154`).
- `#0066CC` is the sole chromatic signal. Never encode evidence quality by color alone: pair with dash patterns, hollow vs solid geometry, and explicit text labels (`gap`, `held`, `withheld`).

## Typography
- Primary UI family: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif` (zero external font fetches).
- Numeric figures: `font-variant-numeric: tabular-nums` on every count, ratio, timestamp, and table column.
- Scale:
  - Headline count: `40px / 44px`, weight `600`, letter-spacing `-0.02em`
  - Primary action / call: `17px / 23px`, weight `600`
  - UI body / controls: `14px / 20px`, weight `500`
  - Supporting metadata / captions: `13px / 18px`, weight `400`
  - Minimum legal size anywhere: `12px / 16px` (never uppercase tracked caps).

## Spatial Discipline and Canvas Budget
- At `1440 x 900` (`1,296,000 px^2`):
  - Top command strip: `48px` height (`69,120 px^2`)
  - Bottom timeline rail: `76px` height (`109,440 px^2`)
  - Single top-right floating inspector card: `256px` wide, max `240px` tall (`<= 61,440 px^2`), carrying the single elevation shadow (`0 8px 24px rgba(29, 29, 31, 0.08)`).
  - Unobscured map canvas + breathing room: `>= 1,056,000 px^2` (`>= 81%`, exceeding the `>= 75%` floor).
- Secondary evidence, economy, impact diagnostics, rehearsal controls, and Bo3/Bo5 veto tables live inside an on-demand Inspect drawer (closed at initial load).
- Mobile (`390 x 844` and `360 x 800`): `44px` top strip, `92px` bottom rail, compact inspector pill + full-width bottom sheet on demand, all tap targets `>= 44px`, zero horizontal overflow (`overflow-x: clip`).

## Motion and Accessibility
- 160ms exponential ease-out opacity handoff between selected marks; camera stays locked during Hold Space compare.
- Canvas 2D playback targets 60fps with static offscreen architectural base layer + single `requestAnimationFrame` foreground.
- `prefers-reduced-motion: reduce` disables transitions, ease curves, and autoplay while retaining exact discrete frame stepping.
- Full keyboard parity: `Space` hold-to-compare (plus pointer/touch latch), `Left`/`Right` arrow `+-1s` seek, `[`/`]` event stepping, `Tab` focus restoration, live `aria-live` announcements, and accessible equivalent evidence lists.

## Synthetic Provenance Rule
- Public builds display `Synthetic example` visibly in the top command strip, replay frame, and 1-page print brief.
- Never display Riot logos, minimaps, game assets, macOS traffic lights, or invented empirical claims.
