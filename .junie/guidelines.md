# Halfstep — Junie Guidelines

1. **Zero Runtime Dependencies (Node 24 ESM):** Use standard Node.js v24 built-ins (`node:zlib`, `node:crypto`, `node:http`, `node:test`) and native browser ES modules + Canvas 2D. Never introduce `node_modules` or external CDN scripts/fonts.
2. **Strict GRID `LICENSE.md` Isolation:** Never read, reference, commit, or embed raw GRID `.zst`, `.jsonl`, `meta/*.csv`, private team/series IDs, or private cache shards inside this repository or its tests. Run all Junie/CI tasks with `STL_DATA_DIR=""` and `HALFSTEP_CACHE_DIR=""` using synthetic fixtures only.
3. **Closed JSON v1 Contract:** Preserve strict schema invariants in `contracts/v1.schema.json` and `contracts/validate.mjs`. Never relax assertions or weaken tests to pass a check.
4. **Domain Integrity (VALORANT & Game Changers):**
   - Separate per-map played series (`matchN`) from overall filtered distinct series (`totalSeries`): unplayed perma-ban maps validly have `matchN === 0` and `bans > 0`.
   - Maintain half-open possession intervals `[start, end)` and fail-closed local license checks.
5. **Verification Gate:** Always run `node --test` and `node tools/guard.mjs --all` after edits and report exact pass counts.
