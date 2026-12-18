// Bo3/Bo5 map preparation & veto table (§7.1).
// Uses explicit `team-picked-map` and `team-banned-map` actions only — NEVER infers from order.

import { compareCodeUnits } from '../contracts/canonical.mjs';

/**
 * Validate per-map draft counts against map and total series support.
 * @param {{ matchN: number, picks: number | null, bans: number | null, totalSeries?: number }} counts
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateVetoCounts({ matchN, picks, bans, totalSeries = matchN }) {
  const errors = [];
  const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
  if (!isCount(matchN)) errors.push('matchN: expected nonnegative integer');
  if (picks !== null && !isCount(picks)) errors.push('picks: expected nonnegative integer or null');
  if (bans !== null && !isCount(bans)) errors.push('bans: expected nonnegative integer or null');
  if (!isCount(totalSeries)) errors.push('totalSeries: expected nonnegative integer');
  if (errors.length === 0) {
    if ((picks ?? 0) > matchN) errors.push('picks > matchN');
    if ((picks ?? 0) + (bans ?? 0) > totalSeries) errors.push('picks + bans > totalSeries');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Build deterministic `MapRow[]` for Bo3/Bo5 prep matching JSON v1 `MapRow` schema (§7.1, §8.2).
 * Rejects picks exceeding map support and total draft counts exceeding series support.
 *
 * @param {{
 *   games: Array<{
 *     seriesId: string,
 *     gameId: string,
 *     map: string,
 *     patch: string | null,
 *     winnerTeamId: string | null,
 *     teams: Array<{ id: string }>,
 *     rounds?: any[]
 *   }>,
 *   draftActions?: Array<{ type: 'pick' | 'ban', teamId: string, map: string, seriesId?: string }>,
 *   teamId: string,
 *   allowedPool?: string[] | null,
 *   pinnedMaps?: string[],
 *   removedMaps?: string[],
 *   setupByMap?: Map<string, any>
 * }} params
 * @throws {Error} With code CORRUPT and structured errors if draft counts are inconsistent.
 */
export function buildVetoTable(params) {
  const { games, teamId } = params;
  const draftActions = params.draftActions ?? [];
  const seriesIds = new Set();
  for (const item of [...(games ?? []), ...draftActions]) {
    if (item.seriesId != null) seriesIds.add(item.seriesId);
  }
  const allowedPool =
    Array.isArray(params.allowedPool) && params.allowedPool.length > 0
      ? new Set(params.allowedPool.map((m) => String(m).toLowerCase()))
      : null;
  const removed = new Set((params.removedMaps ?? []).map((m) => String(m).toLowerCase()));
  const pinned = new Set((params.pinnedMaps ?? []).map((m) => String(m).toLowerCase()));

  const mapStats = new Map();
  const ensureMap = (mapName) => {
    const key = String(mapName).toLowerCase();
    let entry = mapStats.get(key);
    if (!entry) {
      entry = {
        map: key,
        series: new Set(),
        games: new Set(),
        wins: 0,
        picks: null,
        bans: null,
        lastPatch: null,
        eligibleRounds: 0,
        observedRounds: 0,
        setupHits: 0
      };
      mapStats.set(key, entry);
    }
    return entry;
  };

  if (allowedPool) {
    for (const m of allowedPool) {
      if (!removed.has(m)) ensureMap(m);
    }
  }

  for (const g of games ?? []) {
    const m = String(g.map ?? 'unknown').toLowerCase();
    if (removed.has(m)) continue;
    if (allowedPool && !allowedPool.has(m)) continue;
    const teamPresent = (g.teams ?? []).some((t) => String(t.id) === String(teamId));
    if (!teamPresent) continue;

    const entry = ensureMap(m);
    entry.series.add(g.seriesId);
    entry.games.add(g.gameId);
    if (g.winnerTeamId && String(g.winnerTeamId) === String(teamId)) {
      entry.wins++;
    }
    if (g.patch && (!entry.lastPatch || compareCodeUnits(entry.lastPatch, g.patch) < 0)) {
      entry.lastPatch = g.patch;
    }
  }

  // Explicit pick/ban counts only when draft actions exist (§7.1: never infer from order!)
  const hasExplicitDrafts = draftActions.length > 0;
  if (hasExplicitDrafts) {
    for (const act of draftActions) {
      if (String(act.teamId) !== String(teamId)) continue;
      const m = String(act.map ?? '').toLowerCase();
      if (removed.has(m)) continue;
      if (allowedPool && !allowedPool.has(m)) continue;
      const entry = ensureMap(m);
      if (act.type === 'pick') entry.picks = (entry.picks ?? 0) + 1;
      if (act.type === 'ban') entry.bans = (entry.bans ?? 0) + 1;
    }
  }

  const rows = [];
  for (const entry of mapStats.values()) {
    const countCheck = validateVetoCounts({ matchN: entry.series.size, picks: entry.picks, bans: entry.bans, totalSeries: seriesIds.size });
    if (!countCheck.ok) {
      const err = new Error(`Invalid veto counts for ${entry.map}: ${countCheck.errors.join('; ')}`);
      err.code = 'CORRUPT';
      err.map = entry.map;
      err.errors = countCheck.errors;
      throw err;
    }
    const customSetup = params.setupByMap?.get(entry.map) ?? null;
    const setup = customSetup ?? {
      unit: 'round',
      hits: entry.setupHits,
      eligible: entry.eligibleRounds,
      observed: entry.observedRounds,
      series: entry.series.size,
      games: entry.games.size,
      unknown: entry.eligibleRounds - entry.observedRounds,
      win: null,
      lowBp: null,
      highBp: null
    };

    rows.push({
      map: entry.map,
      matchN: entry.series.size,
      gameN: entry.games.size,
      wins: entry.wins,
      picks: entry.picks,
      bans: entry.bans,
      patch: entry.lastPatch,
      setup
    });
  }

  rows.sort((a, b) => {
    const pa = pinned.has(a.map) ? 0 : 1;
    const pb = pinned.has(b.map) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (a.gameN !== b.gameN) return b.gameN - a.gameN;
    return compareCodeUnits(a.map, b.map);
  });

  return rows;
}
