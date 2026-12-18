# Halfstep

**One map, one clock, one persistent selection for VALORANT and Game Changers coaching preparation.**

Halfstep is a zero-runtime-dependency tactical CAD workbench (Node 24 ESM + native browser ESM + Canvas 2D) built for scrim preparation. Coaches select a recurring utility setup or weapon hold, inspect the exact denominator and contributing rounds, press **Space** (**Hold to compare**) to overlay a comparable counterexample at the same phase timestamp, and print a one-page practice brief.

> Match data provided by GRID. Not endorsed by Riot Games.

---

## Two Strictly Separated Modes

Halfstep enforces a hard boundary between public synthetic assets and authorized local telemetry:

| Aspect | Public Synthetic Demo (`dist/`) | Authorized Local Mode (`local/serve.mjs`) |
| --- | --- | --- |
| **Data source** | Deterministic Seed `2627` hand-authored scenario generator (`fiction/`) | Judge or participant's own local `STL_DATA_DIR` checkout (outside Git) |
| **Map base layer** | Original architectural floor plans (`Quarry`, `Foundry`, `Canal`) | Monochrome empirical 2 m movement footprint only (never invents walls) |
| **Network calls** | Zero external requests, zero `localhost` / loopback references | Same-origin loopback (`127.0.0.1`) only; `Host`, `Origin`, per-process nonce, strict CSP, `Cache-Control: no-store` |
| **Provenance badge** | `Synthetic example` visible on screen, replay, and print | `Local licensed` with fail-closed license-expiry and terms guards |
| **Build artifact** | Pure static HTML/CSS/ESM with deterministic SHA-256 manifest | External private zstd-compressed shards (`../halfstep-private-cache`) |

No GRID files, raw JSONL rows, starter CSVs, real match/team/player IDs, real data summaries, map-bounds tables, or Riot art assets exist anywhere in this repository or in `dist/`.

---

## Quickstart: Public Synthetic Demo (Zero Data Required)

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

### First 10 Seconds on the Synthetic Board
1. **0–3 s (View A — The Decision):** Cold open on fictional **Quarry** shows **14/20 rounds**, `"Clear West before entry"`, and `"Setup origins (4 matches)"` next to the hatched West Cut search lane and directional sensitivity fan.
2. **3–6 s (Watch Round -> View B):** Click **Watch round** to jump into synced replay at `+12.4 s` with the long-rifle defender trajectory, explicit hollow telemetry `gap` markers, and time-bin breakdown (`8/10 · 1/10 · 2/8` across `0-20s`, `20-40s`, `40s+`).
3. **6–10 s (Hold to Compare):** Hold **Space** (or click the **Compare** latch) to overlay the paired exception round on the same locked map camera and elapsed clock without cutting the timeline.
4. **Inspect Drawer & Print Brief:** Open **Inspect** for the complete supporting/exception round lists, economy `$4,700` threshold table and hypothetical budget slider, self-scout/rehearsal composition switcher, Bo3/Bo5 veto prep table, and one-page printable brief.

---

## Judge Walkthrough: Authorized Local Mode

Judges and authorized participants with their own local starter dataset checkout (`stl-hackathon-2026-grid-starter`, placed **outside** this Git repository) can reproduce real coaching insights locally on loopback:

```bash
# Point STL_DATA_DIR to your authorized starter checkout outside this repo
# PowerShell:
$env:STL_DATA_DIR = "D:\path\to\stl-hackathon-2026-grid-starter"
# Bash/zsh:
export STL_DATA_DIR="/path/to/stl-hackathon-2026-grid-starter"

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
- To verify fail-closed license enforcement, set `HALFSTEP_LICENSE_STATUS=expired` or an expired `HALFSTEP_LICENSE_EXPIRES_AT` timestamp; all local endpoints immediately clear volatile memory and return `403 EXPIRED`.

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
