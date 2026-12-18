# Halfstep Methodology

This document summarizes the data ingestion, spatial quality, statistical calibration, weapon-economy, and causal-abstention methodology implemented in `local/` and `engine/`.

> Match data provided by GRID. Not endorsed by Riot Games.

---

## 1. Session-Scoped Streaming ETL and Reconciliation

Halfstep streams compressed series feeds line-by-line (`node:zlib` zstd decompressor + bounded UTF-8 line splitting with a 32 MiB hard stop) without expanding raw JSONL files to disk.

- **Scoped indexing (`local/indexes.mjs`):** RFC-4180 CSV parsing handles UTF-8 BOM, quoted commas, doubled quotes, CRLF, and explicit `True`/`False` tokens. All metadata joins are scoped by `(title, id)` with canonical descendant path validation (`local/paths.mjs`) rejecting traversal, symlinks, and unexpected file patterns.
- **Independent feed sessions (`local/reducer.mjs`):** Each `grid-started-feed` to `grid-ended-feed` span is reduced independently. Sequence restarts reset session state cleanly. Byte-identical duplicate envelopes are suppressed; timestamp reversals preserve feed order while flagging intervals that cross clock inversions so they are excluded from timing statistics.
- **Authoritative state vs. partial patches vs. delta tombstones:** `includesFullState === true && seriesState != null` replaces authoritative state; state-less end markers never erase the last full state. Partial updates merge entity arrays by scoped ID while preserving untouched siblings and keeping explicit `null` distinct from missing keys. Item drops (`player-dropped-item`) apply typed delta tombstones without deleting unrelated inventory items.
- **Reversible event journal (`local/undo.mjs`):** Inverse events (`!`) retract the matching prior entry and re-reconcile state. When repeated correlation keys leave an ambiguous inverse candidate, the affected round scope is quarantined rather than guessed. Reversed game or round starts tombstone their entire attempt.
- **Session-close commitment:** Only final games and finished round segments matching the metadata whitelist and consistent winner/side checks are committed. Exclusions are counted explicitly by reason.

---

## 2. Spatial Quality Ladder

Cast poses joined from ability supplements are graded strictly (`local/quality.mjs`):

1. **Per-game sampling inference:** Robust median positive paired-frame span $\Delta$ distinguishes 5 Hz vs. 1 Hz feeds and enforces the gap cap $\max(500\text{ ms}, 1.2\Delta)$. Fewer than 20 pairs defaults to low confidence.
2. **Quality tiers:**
   - `ok`: finite bracketing frames within cap, non-zero view vector, in-bounds interpolated pose. Eligible for hard hotspot membership and model fitting.
   - `gap_exceeded`: interpolation ignored; nearest in-limit same-round frame yields a hollow origin only.
   - `missing_after`: recent in-phase before-frame may extrapolate velocity $\times (-\text{offset\_ms}/1000)$ as degraded pose only.
   - `missing_before`: recent in-phase after-frame supplies hollow observation only; never backfilled across rounds.
   - `missing_both` / `unmatched` / `invalid`: no spatial point; non-spatial cast counts and exact timestamps are preserved.
3. **Out-of-bounds quarantine:** Coordinates outside a game's declared map rectangle are never clamped to the border. If more than 2% of a game's `ok` origins fall outside bounds, spatial layers for that game are disabled until map version alignment is resolved.

---

## 3. Utility Prioritization and Impact-Zone Calibration

### 3.1 Placeable-First Priority (`engine/utility.mjs`)
Candidates are ordered lexicographically by tactical tier (**Placeable** $\to$ **Recon** $\to$ **Smokes** $\to$ **Reactive stall/damage** $\to$ **Flashes**), quality, supported round count, series count, and stable cell key unless overridden by an explicit ability filter. This ensures high-volume damage spells never displace sentinel setup patterns from the primary coaching view.

Directional placeable casts render an adjustable 0–8 m candidate search corridor and bracketing-frame sensitivity fan with **no probability label**, suppressed for near-vertical aim (horizontal norm $< 0.05$), clock reversals, remote placement, or $> 45^\circ$ frame disagreement.

### 3.2 Impact-Zone Proxy and Conformal Calibration (`engine/labels.mjs`, `engine/fit.mjs`, `engine/uncertainty.mjs`)
Because true landing coordinates are not provided in telemetry, Halfstep models an empirical **first-observed-damage XY proxy** on live, in-bounds, `ok` casts matched to the earliest opposing-team single-source damage event within $[0, 8\text{ s}]$, rejecting ambiguous multi-cast windows and counting DoT/multi-victim bursts once.

Given horizontal origin $p$, unit 3D view $v$, horizontal unit aim $u = v_{xy}/\|v_{xy}\|$, and caster velocity $w$:

$$
d = \max\!\left(0,\ \overline{u \cdot (y - p)}_{\text{train}}\right), \qquad \text{Ray} = p + d u
$$

$$
b = s v_z + \alpha w_z, \qquad T = \min\!\left(2.5,\ \frac{b + \sqrt{b^2 + 2gh}}{g}\right) \quad (h = 1.5\text{ m})
$$

$$
B = p + (s v_{xy} + \alpha w_{xy}) T, \qquad \hat{y} = (1 - \lambda) B + \lambda \text{Ray}
$$

For $b < 0$, flight time uses the cancellation-free form $2h / (\sqrt{b^2 + 2gh} - b)$. Parameters $(s, g, \alpha, \lambda)$ are fit over a fixed 360-point deterministic grid with chronological series-level **fit / calibration / test** splits (zero within-series leakage).

Calibration residuals $r_i = \|\hat{y}_i - y_i\|$ yield a split-conformal 95% radius at ascending one-indexed rank $\lceil (m+1) \cdot 0.95 \rceil$; if $\text{rank} > m$, the radius returns `null` rather than capping at the maximum sample. Promotion requires passing sample minimums, $\ge 90\%$ test coverage, $\le 10\%$ abstentions, and paired series-cluster bootstrap (`xorshift32` fixed seed) improvement over baseline. Without a promoted class whose $r_{95}$ is at most half the lane width, production landing pins are **withheld** (`level: "abstain"` / `"diagnostic"`).

---

## 4. Operator and Odin Desk (`engine/possession.mjs`, `engine/angles.mjs`, `engine/contact.mjs`)

- **Possession intervals:** Disjoint half-open intervals $[\text{start}, \text{end})$ are constructed from freeze-end snapshots, pickups, drops, deaths, revives with confirmed inventory, and round end. Team possession is counted once per eligible team-round; player exposure once per `(round, player, weapon)`. Without explicit purchase events, new barrier items are labeled `"new at barrier"` or `"carry"`, never fabricated purchases.
- **Economy trigger:** The $\$4{,}700$ Operator threshold separates no-Op players at prep start into $\ge 4{,}700$ vs. $< 4{,}700$, plus a conservative `"saved into range"` subset across consecutive regulation rounds. Low-credit holders serve as an explicit falsification against treating credits alone as deterministic.
- **Formation depth & time at risk:** Using defender and attacker barrier centroids $D, A$ (requiring $\ge 10\text{ m}$ separation), depth score $f(x) = \|x - D\| - \|x - A\|$ classifies within-bin stable pairs ($0.3\text{–}2.0\text{ s}$ apart, displacement $\le 1\text{ m}$) across `[0, 20s)`, `[20, 40s)`, and `[40s, end)` as `forward` (any midpoint $F \ge +3\text{ m}$), `deep` (all $F \le -3\text{ m}$), `mixed`, or `unknown`. Every window satisfies $\text{forward} + \text{deep} + \text{mixed} = \text{observable} \le \text{atRisk} \le \text{start}$, and $\sum \text{firstContact} + \text{neverContact} = \text{start}$.
- **Pixel-angle candidate:** Requires deep stability $\ge 1\text{ s}$ within $0.5\text{ m}$ plus two independently timed same-weapon contacts $\ge 300\text{ ms}$ apart from within $1\text{ m}$ of the hold at range $\ge 15\text{ m}$ with bearings within $5^\circ$.

---

## 5. Anti-Strat Decisions and Causal Abstention (`engine/advice.mjs`, `engine/trial.mjs`, `engine/bootstrap.mjs`, `engine/veto.mjs`)

- **Deterministic coaching calls:** Calls map measured evidence to a concise action, earliest valid drill time (25th percentile of first contacts minus configurable lead when $\ge 10$ contacts across $\ge 3$ series exist), supporting round, and contradicting exception round, constrained by the selected composition's available counter-utility (printing `"No matching utility in this comp"` when absent).
- **Target-trial causal abstention:** Counter-utility win-rate estimation uses landmark trials ($\ell \in \{0, 5, 10, 15, 20\}\text{ s}$) with clone-censor-weight over four $250\text{ ms}$ steps under a uniform stochastic initiation policy $q_{1j} = 1/(4-j)$, $q_{0j} = 0$, fitted with prior-only ridge logistic initiation hazards. Estimates are strictly suppressed (`status: "insufficient"`, displaying `"Effect unknown"`) whenever rounds per arm $< 30$, series per arm $< 8$, effective sample size $< 25$, positivity falls outside $[0.05, 0.95]$, extreme weights $> 20$, baseline standardized imbalance $> 0.10$, unknown exposure $> 10\%$, or leave-one-series-out sign flips.
- **Veto prep & multiplicity:** Bo3/Bo5 tables report explicit pick/ban events only (`null` when absent). Exploratory over-index screening applies two-sided Fisher exact tests with Bonferroni correction across all tested cell $\times$ ability $\times$ time hypotheses.

---

## 6. Map Projection, Empirical Footprint, and 60fps Replay (`web/camera.mjs`, `web/footprint.mjs`, `web/cursor.mjs`)

- **Exact world-to-screen transform:** Letterboxed uniform scaling $s = \min((W - 2P)/X, (H - 2P)/Y)$ in `float64` with world-space hit-testing and round-trip error $\le 10^{-6}\text{ m}$.
- **No invented walls:** Local licensed mode renders only a monochrome empirical 2 m-bin movement footprint thresholded at $\ge 3$ distinct rounds per bin, leaving unsampled space blank.
- **Honest gap-aware playback:** One monotonic barrier-anchored clock (`0:00 Barrier`) drives map, scoreboard, and timeline. Player interpolation runs strictly within continuous alive/possession spans where adjacent samples are $\le 2\text{ s}$ apart and implied speed $\le 9\text{ m/s}$; beyond that, markers render hollow for up to $0.5\text{ s}$ and then transition to an explicit `gap` state. Future events and outcomes remain hidden until their timestamp is reached.
