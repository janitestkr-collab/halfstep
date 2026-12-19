# Halfstep — AI-Powered Workflow Story (Best AI-Powered Workflow Story Entry)

> **Honest Summary:** How a single honest one-line note from **JetBrains Junie CLI (`26.12.2`)** caught a subtle pro-VALORANT Bo3/Bo5 perma-ban domain flaw in our own specification—turning a naive `picks + bans <= matchN` invariant into a verified, zero-dependency veto validator backed by 15 new unit tests (`74 -> 89` passing tests) and enforced in CI by **JetBrains Qodana** (`failThreshold: 0`).

---

## 1. The Real Problem & Why It Matters to a VALORANT Coach

In **Halfstep**, the Bo3/Bo5 Map Veto Prep desk (`engine/veto.mjs`) aggregates each map's historical matches (`matchN`), wins, explicit draft picks (`team-picked-map`), and explicit draft bans (`team-banned-map`).

Before our Junie session, `engine/veto.mjs` had **no dedicated unit test suite** and did not validate corrupt draft-action totals or duplicate map-pool inputs cleanly. A coaching staff preparing for a VCT Americas or Game Changers Bo3 cannot afford silently corrupted pick/ban counts—or a crash when evaluating a map the opponent **perma-bans** every match.

---

## 2. Isolated JetBrains Environment (Zero Licensed Data Exposure)

Per GRID `LICENSE.md` §4(c), all AI coding runs and CI checks ran in an **isolated source + synthetic-fixture git worktree** with zero access to proprietary GRID files:

- `STL_DATA_DIR=""` and `HALFSTEP_CACHE_DIR=""`
- `--share-anonymous-statistics=false`
- Tool versions pinned in [`proof/toolchain.lock.json`](proof/toolchain.lock.json):
  - **JetBrains Junie CLI** `26.12.2 (4327.4)` (authenticated via JetBrains AI Ultimate hackathon license)
  - **JetBrains Air CLI** `3.2.0` (`commit 5f7ac758088344773cb2d246d7a90d1002f9ff31`, installed & verified locally)
  - **JetBrains Qodana** (`JetBrains/qodana-action@v2025.2`, `jetbrains/qodana-js`, `failThreshold: 0`, verified by `tools/verify-sarif.mjs`)
  - Project guardrails codified in [`.junie/guidelines.md`](.junie/guidelines.md)

---

## 3. Session 1: Junie CLI TDD Run + The Honest Edge-Case Note (`3m 49s`)

- **Base commit:** `032ab2df295e1d5053ede637c40659789b7b1bef` (`74/74` tests passing)
- **Window:** `2026-12-18T18:06:14Z` -> `2026-12-18T18:10:03Z` (`229s`, exit `0`)
- **Task SHA-256:** `d7ebe4f3be419da66544165e7e75c1d409bb0ddaa64a264e63895c19ae4c6f1a` (exact prompt in [`proof/example.task.txt`](proof/example.task.txt))

We tasked Junie CLI to audit `engine/veto.mjs`, deduplicate user-selected map pools preserving first-seen order, break sorting ties deterministically, and reject `picks + bans > matchN` with a structured `CORRUPT` error—strictly restricted to `engine/veto.mjs` and `test/veto.test.mjs`.

**What Junie actually did:**
1. Inspected `engine/veto.mjs`, `contracts/v1.schema.json`, `contracts/validate.mjs`, and `engine/query.mjs` to match the repo's exact error code (`CORRUPT`) and zero-dependency ESM style.
2. Created `test/veto.test.mjs` **first** and observed it fail (`red`).
3. Implemented `validateVetoCounts({ matchN, picks, bans })` in `engine/veto.mjs` (`+27` lines) and verified `13/13` veto tests and `87/87` full-suite tests passing (`green`).
4. **Crucially, Junie surfaced a one-line warning in its own Notes:**
   > *"Draft actions on maps with no recorded played series are rejected under the requested `matchN` bound."*

---

## 4. The Human Domain Correction: Why Perma-Ban Maps Break `picks + bans <= matchN`

Reading Junie's warning immediately exposed a **real esports domain flaw in our own prompt**:

In professional VALORANT Bo3/Bo5 vetoes, a team's **perma-ban map** (for example, banning a map in 3 out of 4 series) has **`bans = 3` and `matchN = 0`**—precisely *because* it was banned and never played! Rejecting `picks + bans > matchN` would throw `CORRUPT` on the single most important map in a coach's veto sheet.

The mathematically accurate Bo3/Bo5 invariant is two separate bounds:
1. `picks <= matchN` (a played map pick cannot exceed distinct series played on that map), and
2. `(picks ?? 0) + (bans ?? 0) <= totalSeries` (total picks + bans on a map cannot exceed the distinct series count across all `games` and `draftActions`).

---

## 5. Session 2: Corrected Perma-Ban Invariant via Junie CLI (`3m 32s`)

- **Window:** `2026-12-18T18:16:16Z` -> `2026-12-18T18:19:48Z` (`212s`, exit `0`)
- **Task SHA-256:** `347f59ed4dc0c9ec06cdbd058676c66d796cfae46ee760254f89a0116c74b7cc`
- **Accepted Commit:** `c8a3fd292f0ac5b57d738d6ad6212493c664024e`
- **Accepted Diff SHA-256 (`032ab2d..c8a3fd2`):** `ce3e3ad397196e7ec6a481cb588474be69c9a135a4bff20cfe31d8b412caf701`

One practical friction we hit and documented honestly: our first attempt at Session 2 paused waiting for confirmation before editing; adding `--disable-plan-mode` resolved non-interactive execution cleanly.

Junie again followed strict Red -> Green TDD:
1. Updated `test/veto.test.mjs` first with an unplayed perma-ban case (`matchN = 0, bans = 3, totalSeries = 4 -> valid`) and an impossible-ban case (`bans > totalSeries -> CORRUPT`), confirming the old validator failed with `errors: ['picks + bans > matchN']`.
2. Updated `validateVetoCounts` and `buildVetoTable` in `engine/veto.mjs` (`+34 / -1` lines total from `032ab2d`) to compute distinct `totalSeries` across games and draft actions and enforce both invariants.
3. Re-ran `node --test test/veto.test.mjs` (**15/15 PASS**) and the full suite `node --test` (**89/89 PASS**, `0` failures, `0` skips).
4. Even noted one remaining boundary accurately: *"Draft actions without series IDs cannot contribute additional distinct series."*

---

## 6. Independent Verification & Tool Attribution Table

| Tool / Contributor | Role in Halfstep | Concrete Verified Artifact |
|---|---|---|
| **JetBrains Junie CLI `26.12.2`** | Isolated TDD hardening of Bo3/Bo5 veto invariants & edge-case tests | Commit `c8a3fd2` (`engine/veto.mjs` +34/−1, `test/veto.test.mjs` +196; `74 -> 89` passing tests) |
| **JetBrains Qodana (`qodana-js`)** | Automated static analysis gate (`failThreshold: 0`) + strict SARIF verifier (resolved 40/40 findings -> 0 problems on live Ubuntu CI) | [CI Run #50367310313 (`0 problem detected`)](https://github.com/janitestkr-collab/halfstep/actions/runs/50367310313), `qodana.yaml`, `.github/workflows/qodana.yml`, `tools/verify-sarif.mjs` |
| **JetBrains Air CLI `3.2.0`** | Installed & verified locally as agent gateway CLI (`proof/toolchain.lock.json`) | Verified binary hash & version; authoring executed directly via Junie CLI |
| **Multi-Agent Architecture / Adversarial Review** | Architecture specification, parallel Canvas 2D / Node 24 zstd implementation, and 6-round independent adversarial code reviews | 25 independent review counterexamples fixed (`test/audit-regressions.test.mjs`, `qa/{macro,meso,micro}.mjs`) |
| **Human Maintainer** | Prompt scoping, perma-ban esports domain catch, diff review, license isolation | Session 2 domain correction (`picks <= matchN` & `picks + bans <= totalSeries`), `guard.mjs --all` (`0` violations) |

### Reproduce the Accepted Diff Locally
```bash
git checkout c8a3fd292f0ac5b57d738d6ad6212493c664024e
STL_DATA_DIR="" HALFSTEP_CACHE_DIR="" node --test
node tools/guard.mjs --all
```
- **Observed Result:** `89/89` tests passing (`0` failed, `0` skipped), `guard.mjs --all` PASS (`101` files scanned, `0` violations).
- **Privacy Guarantee:** Zero raw GRID data, zero private IDs, zero tokens, and zero unverified claims appear in any file or session trace.
