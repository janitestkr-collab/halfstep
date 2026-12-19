# Halfstep

**One map, one clock, one persistent selection for VALORANT and Game Changers coaching preparation.**

Halfstep is a zero-runtime-dependency tactical CAD workbench (Node 24 ESM + native browser ESM + Canvas 2D) built for scrim preparation. Organized around four direct lenses (**1. Utility Atlas**, **2. Operator & Odin**, **3. Round Replay + Compare**, **4. Anti-Strat & Veto**), coaches inspect recurring setup frequencies and weapon holds, compare paired rounds side by side at identical map scale and elapsed clock (**Hold Space**), rehearse counter-utility lead timings without mutating historical outcomes, and print a one-page practice brief.

> Match data provided by GRID. Not endorsed by Riot Games.

---

## Two Strictly Separated Modes

Halfstep enforces a hard boundary between the public coaching tools and authorized local telemetry:

| Aspect | Public Workbench (`dist/`) | Authorized Local Mode (`local/serve.mjs`) |
| --- | --- | --- |
| **Data source** | Pro Brief aggregates, in-memory practice files, and deterministic Seed `2627` 40-round evidence fixture (`fiction/create.mjs`) plus isolated scripted 5v5 drill pairs (`fiction/drills.mjs`), never mixed in denominators or digests | Judge or participant's own local `STL_DATA_DIR` checkout (outside Git); scripted drills and calibrated demo are omitted |
| **Map base layer** | Original architectural CAD floor plans (`Quarry`, `Foundry`, `Harbor` — internal key `canal`, 10 m scale bar vs 8 m analysis cells) | Monochrome empirical 2 m movement footprint (`>= 3` distinct rounds, `Unobserved` outside; never invents walls, sites, barriers, or sight cones) |
| **Network calls** | Zero external requests, zero `localhost` / loopback references | Same-origin loopback (`127.0.0.1`) only; `Host`, `Origin`, per-process nonce, strict CSP, `Cache-Control: no-store` |
| **Provenance badge** | `Synthetic example` for built-in evidence, GRID attribution on Pro Brief, separate practice board | `Local licensed` with fail-closed license-expiry and terms guards |
| **Build artifact** | Pure static HTML/CSS/ESM with deterministic SHA-256 manifest | External private zstd-compressed shards (`../halfstep-private-cache`) |

No raw GRID files, starter CSVs, real match IDs, official map assets or team logos ship with the workbench.

---

## Quickstart: Public Workbench (Zero Data Required)

Requires **Node.js >= 24.0.0** (no `npm install` or `node_modules` needed).

```bash
# 1. Verify privacy/isolation guard and full test suite
npm run guard
npm test

# 2. Build the deterministic static public demo into dist/
npm run build:public

# 3. Verify performance targets (warm query p95 & 60fps replay lookup)
npm run bench
```

Serve `dist/` with any static HTTP server (or run the 3-tier Chrome QA harness `node qa/macro.mjs`, `node qa/meso.mjs`, `node qa/micro.mjs`).

### Pro Brief and Drill Studio

Open **Pro Brief** and choose a map and squad. Compare defender buys on Lotus or Corrode, look for 8 m cast origins on Haven and Pearl, or choose **All maps** for full-buy Operator win rates and early contact. These are derived observations across 82 series. **Start drill** carries the practice call onto a fictional floor.

In **Drill Studio**, choose **New**, pick a floor, select a marker and click to place it. Click again at the same time to move it. Advance the clock for a new position. Pair a utility or Operator origin with a target to preview a wall-clipped cone or sightline. Enter a callout for the selected marker and time. **Play** holds each position until its next update. **Brief** jumps to individual cues.

**Template** downloads a two-round example. Drop a CSV or JSON file into the studio or use **Load CSV / JSON**. Files stay in tab memory. **Save JSON** exports every round for later import. Save before refreshing.

- CSV header `round,team,map,time,marker,x,y,callout` or a JSON array with those keys. One marker per row, one team and floor per round. Use strings for round IDs, team, map, marker and callout.
- Use `quarry`, `foundry` or `canal` (Harbor), metres from the lower left, seconds after barrier (0–150 in tenths), and markers `A1`–`A5`, `D1`–`D5`, `U`/`Aim`, `Op`/`End`. Limit files to 2 MB and 5,000 rows. Callouts fit 160 characters on one line.

### First 10 Seconds on the Synthetic Board
1. **0–3 s (1. Utility Atlas — First Decision):** Cold open on fictional **Quarry** (`5v5 drill A` paused at `+12.2 s`) displays the hatched 8 m West Cut origin cell (`14/20 · 70%`, `"Clear West before entry"`), 10 live actors (`D1–D5` solid cut triangles, `A1–A5` hollow diamonds), a clipped sight wedge, and the 3-row chronological event feed (`+10.8 Jun · Screen`, `+11.9 Kyle · Flash cast`, `+12.1 West screen clears`). Switch to **Impact QA** for analytical `Geometry QA` (`10.0 m · 0.500 s`) or the illustrative synthetic residuals `Calibrated demo` (`n=39 -> r95 1.90 m`, `n=18 -> Withheld`); production landing remains withheld in all modes.
2. **3–6 s (Watch Round -> 2. Operator & Odin):** Click **Watch round** to jump from the scripted 5v5 drill into verified synthetic **Evidence R1** at `+12.4 s` (`Soren hit Voss · 11.0 m · Op`, separate from stationary `0.22 m` hold), explicit hollow telemetry `gap` markers (zero gap chords), clickable time-bin holds (`8/10 · 1/10 · 2/8`), `$4,700+` affordability step curve (hidden for Odin), and **Carriers** shifts.
3. **6–8 s (3. Round Replay + Compare — Hold Space):** Hold **Space** (`>= 220 ms`, or short tap to latch) to split the canvas into equal-scale synchronized left/right panes (`5v5 drill A` vs `B`, or `Evidence R1` vs `R9` / `R1` vs `R15`) on a single shared clock, with a faint dashed ghost on the paired pane and `"Other round ended at +37.9 s"` when the paired round finishes early.
4. **8–10 s (4. Anti-Strat & Veto & Print Brief):** Use **Rehearse** to drag the counter-utility lead slider (`0–6 s`, `0.5 s` steps, **Align**) against the contact clock, switch **Self-Scout** or **Bo3 / Bo5** map prep (`Quarry`, `Foundry`, `Harbor`; Bo5 shows `3/5 available · 2 open`), and print a one-page practice brief (`Synthetic example` watermarked; never prints scripted drills as evidence).

### Mode Limits & Provenance Guarantees
- **5v5 scripted drills vs verified evidence:** Drills are isolated synthetic coaching pairs (`5v5 drill A` / `B`) available only on default compatible synthetic maps (`Quarry`, `Foundry`, `Harbor`; `#map=harbor` normalizes to canonical `canal`). Clicking evidence, narrowing filters, switching squads/sides, enabling observed-only mode, or running authorized local mode immediately uses verified evidence only.
- **10 m scale vs 8 m analysis cells:** Every CAD view renders a `10 m` reference scale bar (with `5 m` tick) derived from the invertible camera transform, distinct from the `8 m` floor-masked origin heatmap grid cells.
- **Local-mode honesty:** Authorized local sessions render empirical `2 m` visited bins only (no fabricated walls, sight cones, or synthetic calibration circles), withhold unpromoted projectile landing estimates, and purge all client state atomically on `EXPIRED`.

---

## Judge Walkthrough: Authorized Local Mode

Judges and authorized participants with their own local starter dataset checkout (`stl-hackathon-2026-grid-starter`, placed **outside** this Git repository) can reproduce real coaching insights locally on loopback.

Halfstep fails closed by default: it ships **no default consent** and **no assumed license expiry date**. Before running any local command, follow these steps:

1. **Verify authorization and `LICENSE.md`:** Confirm your external starter checkout contains `LICENSE.md` and review its permitted hackathon judging/verification scope and official license end timestamp.
2. **Export the required local-mode environment variables** (using the real verified UTC end timestamp from your official hackathon/GRID terms — never a placeholder):

```powershell
# PowerShell (run from repository root)
$env:STL_DATA_DIR = "D:\path\to\stl-hackathon-2026-grid-starter"
$env:HALFSTEP_TERMS_ACK = "true"                                  # Set only after personally reading LICENSE.md
$env:HALFSTEP_LICENSE_EXPIRES_AT = "<verified-ISO-8601-UTC>"      # Strict calendar UTC e.g. YYYY-MM-DDTHH:MM:SSZ
# Optional: $env:HALFSTEP_PROJECT_PURPOSE = "hackathon-judging"   # hackathon-project | hackathon-judging | local-verification
# Optional: $env:HALFSTEP_CACHE_DIR = "D:\path\to\halfstep-private-cache"
```

```bash
# Bash / zsh (run from repository root)
export STL_DATA_DIR="/path/to/stl-hackathon-2026-grid-starter"
export HALFSTEP_TERMS_ACK="true"                                  # Set only after personally reading LICENSE.md
export HALFSTEP_LICENSE_EXPIRES_AT="<verified-ISO-8601-UTC>"      # Strict calendar UTC e.g. YYYY-MM-DDTHH:MM:SSZ
# Optional: export HALFSTEP_PROJECT_PURPOSE="hackathon-judging"
# Optional: export HALFSTEP_CACHE_DIR="/path/to/halfstep-private-cache"
```

3. **Ingest, verify, and launch loopback:**

```bash
# 1. Ingest the focal squad pilot presets into ../halfstep-private-cache
npm run pilot

# 2. Run the standalone pilot diagnostic verification
npm run verify:pilot

# 3. (Optional) Full corpus ingestion (--jobs 1 single writer) and audit
npm run ingest
npm run verify:corpus

# 4. Launch the loopback-only local server (127.0.0.1)
npm start
```

Open the printed `http://127.0.0.1:4173/` URL in your browser:
- The server injects a per-process cryptographic nonce and strict CSP headers strictly into the loopback response, never into tracked files or `dist/`.
- Local Quickstart loads the focal defensive Lotus setup view with exact hits, eligible denominator, tracked coverage, supporting rounds, and comparable counterexamples.
- Switch layers (`Setup Origins`, `Long-Gun Holds`), click any supporting or exception clip to cold-extract its validated round replay from the local compressed feed, or switch squads in **Filters** (with automatic incompatible-filter reset and **Undo**).
- Fail-closed license enforcement operates at two distinct stages:
  - **Startup rejection:** Starting `node local/cli.mjs serve` (or `pilot` / `ingest` / `verify:pilot` / `verify:corpus`) with `HALFSTEP_LICENSE_STATUS=expired` or an already-expired `HALFSTEP_LICENSE_EXPIRES_AT` exits immediately with code `1` and `EXPIRED` (`license_status_expired` or `license_expired`) before binding HTTP. (Changing environment variables in a parent shell does not propagate to an already-running server process.)
  - **Mid-session runtime expiry:** Verify runtime expiry synthetically via `node qa/macro.mjs`, or let a live local session clock reach `HALFSTEP_LICENSE_EXPIRES_AT` (or revoke/expire the external cache receipt). On the next request, the server clears volatile memory and returns `403 EXPIRED` on `/` and every `/v1/*` endpoint (code-only static assets carry no telemetry), and the browser purges views, replays, filters, timeline playback, accessibility announcements, and the print brief.

### Local-Mode License & Startup Error Remedies

| Error Code / Reason | Cause | Action |
| --- | --- | --- |
| `EXPIRED` (`terms_unacknowledged` / `terms_ack_unknown`) | `HALFSTEP_TERMS_ACK` is missing, `false`, or unrecognized (and no valid cache receipt acknowledges terms). | Read `$STL_DATA_DIR/LICENSE.md` and explicitly set `HALFSTEP_TERMS_ACK=true` only if authorized under those terms. |
| `EXPIRED` (`expiry_unknown` / `expiry_unparseable` / `expiry_invalid_calendar_date`) | `HALFSTEP_LICENSE_EXPIRES_AT` is missing, malformed, lacks UTC/offset timezone, or is not a real calendar date (e.g. Feb 30). | Set `HALFSTEP_LICENSE_EXPIRES_AT` to your verified official license end timestamp in strict ISO-8601 UTC (`YYYY-MM-DDTHH:MM:SSZ`). |
| `EXPIRED` (`license_expired` / `license_status_*`) | Current UTC clock is at/past the earliest verified deadline (environment or cache receipt), or `HALFSTEP_LICENSE_STATUS` is not `active`. | Immediately halt all local Data use (Halfstep fails closed). Per `LICENSE.md`, stopping use is mandatory upon expiration, whereas deleting local copies or cache shards is required **only upon written notice/request** (any manual cache removal is otherwise optional housekeeping). |
| `EXPIRED` (`receipt_revoked` / `corrupt_license_receipt`) | `<HALFSTEP_CACHE_DIR>/license-receipt.json` is revoked, inactive, or unreadable. Enforced identically across `local/cli.mjs`, `local/serve.mjs`, `tools/verify-pilot.mjs`, and `tools/verify-corpus.mjs`. | Do not override; immediately cease all local Data use. Per `LICENSE.md`, stopping use is mandatory, whereas deleting local copies or cache shards is required **only upon written notice/request** (any manual cache cleanup is otherwise optional housekeeping). |
| `EXPIRED` (`starter_license_missing`) | `LICENSE.md` was not found inside `STL_DATA_DIR`. | Point `STL_DATA_DIR` to the root of your external starter dataset checkout containing `LICENSE.md`. |
| `OUT_OF_SCOPE` (`disallowed_purpose_*`) | `HALFSTEP_PROJECT_PURPOSE` is outside permitted hackathon scope. | Use one of `hackathon-project`, `hackathon-judging`, or `local-verification`. |

---

## Architecture

```text
halfstep/
  contracts/   Closed JSON v1 schema, pure canonical serializer, SHA-256, validator
  engine/      Pure domain analytics (incidence, utility priority, impact fit/calibration,
               possession/economy, formation depth, contact, target-trial, bootstrap, advice, veto)
  local/       Authorized loopback runtime only (CSV indexer, zstd streamer, session reducer,
               reversible undo journal, quality ladder, compact external shards, expiry, HTTP server)
  fiction/     Deterministic Seed 2627 synthetic scenario generator & original CAD floor plans
  web/         Apple Pro x Shapr3D CAD workbench (Canvas 2D, camera, 60fps playback cursor,
               Hold-to-Compare controller, accessible DOM controls, print brief)
  tools/       build-public, guard, bench, verify-pilot, verify-corpus, verify-sarif
  test/        Zero-dependency node:test suite (contracts, reducer, quality, geometry, calibration,
               possession, angles, target trial, filters, replay, privacy, fiction, performance, integration)
  qa/          Live Chrome CDP 3-tier QA (macro, meso, micro across 1440 / 390 / 360 px + reduced motion)
```

### Key Architectural Guarantees
- **Zero runtime dependencies:** Pure Node 24 built-ins (`node:zlib` zstd, `node:http`, `node:crypto`, `node:test`) and native browser ES modules.
- **Closed v1 wire contract:** Every `View`, `Replay`, and `ErrorEnvelope` produced by both `web/adapters/fiction.mjs` and `local/serve.mjs` is checked against `contracts/validate.mjs` with exact closed keys and mathematical invariants.
- **Mechanical isolation guard:** `tools/guard.mjs --all` scans tracked, staged, and workspace files for forbidden extensions, binary magic signatures (zstd/SQLite/Parquet/DuckDB even if renamed), source maps, raw GRID headers/envelopes, starter SHA-256 fingerprints, and cross-boundary imports.
- **Static analysis CI:** `qodana.yaml` and `.github/workflows/qodana.yml` configure JetBrains Qodana JS/TS (`failThreshold: 0`) plus `tools/verify-sarif.mjs` strictly on source + fiction with zero licensed data access.

---

## License & Attribution

- Original code in this repository is licensed under the [MIT License](./LICENSE).
- Match data provided by GRID. Not endorsed by Riot Games.
- Methodology details are documented in [METHODOLOGY.md](./METHODOLOGY.md).
- Design tokens and spatial rules are documented in [DESIGN.md](./DESIGN.md).
