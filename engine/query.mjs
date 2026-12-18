// Shared pure query filter, bitset aggregator, and JSON v1 View builder (§7.1, §8.2).
// Runs identically against in-memory fictional fixtures and local compact facts.

import {
  CONTRACT_VERSION,
  canonicalizeQuery,
  compareCodeUnits,
  computeQueryDigest
} from '../contracts/canonical.mjs';
import { validateQuery, validateView } from '../contracts/validate.mjs';
import { computeCellIncidence } from './incidence.mjs';
import { classifyAbility, orderUtilityCandidates } from './utility.mjs';
import { hasWeapon, normalizeWeaponId, summarizeWeaponPossession } from './possession.mjs';
import { summarizeAngleWindows } from './angles.mjs';
import { timeBinOf } from './contact.mjs';
import { buildPracticeCall } from './advice.mjs';
import { buildVetoTable } from './veto.mjs';

/**
 * Compute sorted 5-agent multiset for a team in a round (§7.1).
 * @param {any[]} actors
 * @param {string} teamId
 * @returns {string[]}
 */
export function teamComposition(actors, teamId) {
  return (actors ?? [])
    .filter((a) => a.team === teamId)
    .map((a) => String(a.agent).toLowerCase())
    .sort(compareCodeUnits);
}

function compsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Test a single round against every non-time filter dimension (§7.1).
 * OR within one dimension, AND across dimensions.
 * Player and agent must belong to the SAME participant!
 * For ability frequency, eligibility depends on agent/team, NEVER on whether the cast occurred.
 *
 * @param {any} round
 * @param {ReturnType<typeof canonicalizeQuery>} q
 * @param {{ ignoreDimension?: string | null }} [opts]
 */
export function roundMatchesQuery(round, q, opts = {}) {
  const skip = opts.ignoreDimension ?? null;

  // Map match
  if (skip !== 'map' && String(round.map ?? '').toLowerCase() !== q.map.toLowerCase()) {
    return false;
  }

  // League match
  if (skip !== 'leagues' && q.leagues.length > 0) {
    const rLeague = String(round.league ?? '');
    if (!q.leagues.includes(rLeague)) return false;
  }

  // Patch match (exact string or explicit list)
  if (skip !== 'patches' && q.patches.length > 0) {
    if (!q.patches.includes(String(round.patch ?? ''))) return false;
  }

  // Actor team must be present
  const teamActors = (round.actors ?? []).filter((a) => a.team === q.team);
  if (teamActors.length === 0) return false;

  // Opponent filter: must be the OTHER team in this round
  if (skip !== 'opponents' && q.opponents.length > 0) {
    const oppTeams = new Set((round.actors ?? []).filter((a) => a.team !== q.team).map((a) => a.team));
    if (!q.opponents.some((op) => oppTeams.has(op))) return false;
  }

  // Side filter (per round)
  if (skip !== 'sides' && q.sides.length > 0) {
    const teamSide = teamActors[0].side;
    if (!q.sides.includes(teamSide)) return false;
  }

  // Composition filter (sorted 5-character multiset at barrier)
  if (skip !== 'comp' && q.comp.length > 0) {
    const actualComp = teamComposition(round.actors, q.team);
    const matchesAny = q.comp.some((targetComp) =>
      compsEqual(
        actualComp,
        targetComp.map((a) => a.toLowerCase()).sort(compareCodeUnits)
      )
    );
    if (!matchesAny) return false;
  }

  // Player + Agent filter: MUST belong to the SAME participant (§7.1)
  const checkPlayers = skip !== 'players' && q.players.length > 0;
  const checkAgents = skip !== 'agents' && q.agents.length > 0;
  if (checkPlayers || checkAgents) {
    const playerSet = new Set(q.players);
    const agentSet = new Set(q.agents.map((a) => a.toLowerCase()));
    const participantOk = teamActors.some((a) => {
      const pOk = !checkPlayers || playerSet.has(a.id);
      const aOk = !checkAgents || agentSet.has(String(a.agent).toLowerCase());
      return pOk && aOk;
    });
    if (!participantOk) return false;
  }

  // Weapon filter (barrier | ever | contact) when explicitly filtering by weapons
  if (skip !== 'weapons' && q.weapons.length > 0 && q.layer !== 'hold') {
    const weaponTargets = q.weapons.map(normalizeWeaponId);
    const matchingParticipants = teamActors.filter((a) => {
      const pOk = q.players.length === 0 || q.players.includes(a.id);
      const aOk = q.agents.length === 0 || q.agents.map((x) => x.toLowerCase()).includes(String(a.agent).toLowerCase());
      return !q.samePlayer || (pOk && aOk);
    });

    const participantHasWeaponScope = (actor) => {
      if (q.weaponScope === 'barrier') {
        return weaponTargets.some((w) => hasWeapon(actor.items, w) === true);
      }
      if (q.weaponScope === 'ever') {
        const barrierHit = weaponTargets.some((w) => hasWeapon(actor.items, w) === true);
        if (barrierHit) return true;
        return (round.weaponEvents ?? []).some(
          (e) => !e.reversed && e.kind === 'pickup' && e.playerId === actor.id && weaponTargets.includes(normalizeWeaponId(e.itemId))
        );
      }
      // contact
      const dmgHit = (round.damages ?? []).some(
        (d) => d.actorId === actor.id && !d.ambiguousSource && weaponTargets.includes(normalizeWeaponId(d.source))
      );
      if (dmgHit) return true;
      return (round.kills ?? []).some(
        (k) => !k.reversed && k.actorId === actor.id && k.weapons?.some((w) => weaponTargets.includes(normalizeWeaponId(w)))
      );
    };

    if (!matchingParticipants.some(participantHasWeaponScope)) return false;
  }

  return true;
}

/**
 * Identify the most restrictive single filter dimension when eligible N === 0 (§7.1),
 * enabling a one-click clear recommendation.
 *
 * @param {any[]} allRounds
 * @param {ReturnType<typeof canonicalizeQuery>} q
 */
export function findMostRestrictiveFilter(allRounds, q) {
  const dimensions = ['comp', 'players', 'agents', 'patches', 'opponents', 'weapons', 'sides', 'leagues'];
  let bestDim = null;
  let bestCount = 0;

  for (const dim of dimensions) {
    const val = q[dim];
    if (!Array.isArray(val) || val.length === 0) continue;
    let count = 0;
    for (const r of allRounds) {
      if (roundMatchesQuery(r, q, { ignoreDimension: dim })) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      bestDim = dim;
    }
  }
  return { dimension: bestDim, recoveredRounds: bestCount };
}

/**
 * Build a human-readable denominator sentence for the active query (§7.1).
 * @param {ReturnType<typeof canonicalizeQuery>} q
 * @param {number} eligible
 */
export function formatDenominatorSentence(q, eligible) {
  const parts = [`${eligible} eligible rounds`, `map ${q.map}`];
  if (q.sides.length > 0) parts.push(q.sides.join('/'));
  if (q.agents.length > 0) parts.push(`agent ${q.agents.join('/')}`);
  if (q.players.length > 0) parts.push(`player ${q.players.join('/')}`);
  if (q.patches.length > 0) parts.push(`patch ${q.patches.join('/')}`);
  return parts.join(' · ');
}

/**
 * Execute a deterministic query over in-memory rounds (fictional or local) and emit a
 * strictly validated JSON v1 `View` payload (§7.1, §8.2).
 *
 * @param {{
 *   mode: 'fiction' | 'local',
 *   corpus: string,
 *   revision: number,
 *   scope?: 'partial' | 'complete',
 *   query: any,
 *   rounds: any[],
 *   games?: any[],
 *   draftActions?: any[],
 *   exclusions?: Array<{ reason: string, n: number }>,
 *   selfScout?: boolean
 * }} input
 */
export function executeViewQuery(input) {
  const qCheck = validateQuery(input.query);
  if (!qCheck.ok) {
    const err = new Error(`Invalid query: ${qCheck.errors.join('; ')}`);
    err.code = 'INVALID_QUERY';
    throw err;
  }

  const q = canonicalizeQuery(input.query);
  const digest = computeQueryDigest({
    v: CONTRACT_VERSION,
    mode: input.mode,
    corpus: input.corpus,
    query: q
  });

  // 1. Filter eligible rounds into an ordered bitset/list once
  const eligibleRounds = [];
  for (const r of input.rounds ?? []) {
    if (roundMatchesQuery(r, q)) {
      eligibleRounds.push(r);
    }
  }

  // 2. Build cell incidence marks per ability (priority-ordered Placeable first unless manual filter, §4.1)
  const targetAbilities = new Set(q.abilities.map((a) => a.toLowerCase()));
  const abilityFilterActive = targetAbilities.size > 0;
  const targetPlayers = new Set(q.players);
  const targetAgents = new Set(q.agents.map((a) => a.toLowerCase()));

  // Discover abilities present across eligible rounds (or requested abilities)
  const abilitySet = new Set(q.abilities.map((a) => a.toLowerCase()));
  if (!abilityFilterActive) {
    for (const r of eligibleRounds) {
      for (const c of r.casts ?? []) {
        if (c.ability && c.teamId === q.team) {
          abilitySet.add(String(c.ability).toLowerCase());
        }
      }
    }
  }

  const castMatchesTimeAndSubject = (cast, round) => {
    if (cast.teamId !== q.team) return false;
    const actor = (round.actors ?? []).find((a) => a.id === cast.actorId);
    if (targetPlayers.size > 0 && !targetPlayers.has(cast.actorId)) return false;
    if (targetAgents.size > 0 && (!actor || !targetAgents.has(String(actor.agent).toLowerCase()))) return false;
    if (q.phase !== null && cast.phase !== q.phase) return false;
    if (q.bin !== 'all') {
      const cBin = cast.phase === 'prep' ? 'prep' : timeBinOf(cast.tMs);
      if (cBin !== q.bin) return false;
    }
    return true;
  };

  const markCandidates = [];
  for (const ab of abilitySet) {
    const preparedRounds = eligibleRounds.map((r) => {
      const teamLoadout = (r.actors ?? [])
        .filter((a) => a.team === q.team && typeof a.loadout === 'number')
        .reduce((acc, a) => acc + a.loadout, 0);

      const qualifyingCasts = (r.casts ?? [])
        .filter((c) => String(c.ability ?? '').toLowerCase() === ab && castMatchesTimeAndSubject(c, r))
        .map((c) => ({
          eventId: c.eventId,
          actorId: c.actorId,
          ability: ab,
          tMs: c.tMs,
          ordinal: c.ordinal,
          xyCm: c.quality?.rawPosCm ?? null,
          eligibleSpatial: Boolean(c.quality?.eligibleForHardHotspot && c.quality?.rawPosCm)
        }));

      return {
        key: r.key,
        seriesId: r.seriesId,
        gameId: r.gameId,
        patch: r.patch,
        scheduledStart: r.scheduledStart,
        teamLoadout,
        winnerTeamId: r.winnerTeamId,
        focalTeamId: q.team,
        bounds: r.bounds,
        qualifyingCasts
      };
    });

    const inc = computeCellIncidence({
      eligibleRounds: preparedRounds,
      polygonMm: q.polygon
    });

    for (const cell of inc.cells) {
      if (q.cell && (cell.cell[0] !== q.cell[0] || cell.cell[1] !== q.cell[1])) {
        continue;
      }
      const meta = classifyAbility(ab);
      const kind =
        q.layer === 'estimate'
          ? 'estimate'
          : q.layer === 'contact'
            ? 'contact'
            : meta.tier === 1 && meta.directional
              ? 'origin'
              : 'origin';
      markCandidates.push({
        ability: ab,
        quality: 'ok',
        hits: cell.stat.hits,
        series: cell.stat.series,
        key: `${ab}:${cell.key}`,
        mark: {
          key: `${ab}:${cell.key}`,
          at: cell.atMm,
          cell: cell.cell,
          stat: cell.stat,
          evidence: cell.evidence,
          exceptions: cell.exceptions,
          kind
        }
      });
    }
  }

  const orderedMarks = orderUtilityCandidates(markCandidates, {
    manualAbilities: q.abilities
  }).map((c) => c.mark);

  // 3. Build Weapon profiles (Operator & Odin default, or requested weapons; always all 3 time bins per §8.2)
  const profileWeapons = q.weapons.length > 0 ? q.weapons.map(normalizeWeaponId) : ['operator', 'odin'];
  const sideForProfile = q.sides.length === 1 ? q.sides[0] : null;
  const profiles = profileWeapons.map((wId) => {
    const poss = summarizeWeaponPossession({
      rounds: eligibleRounds,
      teamId: q.team,
      side: sideForProfile,
      weaponId: wId
    });
    const ang = summarizeAngleWindows({
      rounds: eligibleRounds,
      teamId: q.team,
      side: sideForProfile ?? 'defender',
      weaponId: wId,
      locationCell: q.cell,
      locationPolygonMm: q.polygon
    });

    return {
      id: wId,
      team: poss.team,
      holder: poss.holder,
      carriers: poss.carriers,
      rich: poss.rich,
      low: poss.low,
      saved: poss.saved,
      withWin: poss.withWin,
      withoutWin: poss.withoutWin,
      windows: ang.windows,
      shifts: poss.shifts,
      contacts: ang.contacts,
      neverContact: ang.neverContact
    };
  });

  // 4. Build Bo3/Bo5 veto table
  const veto = buildVetoTable({
    games: input.games ?? [],
    draftActions: input.draftActions ?? [],
    teamId: q.team
  });

  // 5. Build deterministic coaching Call
  const primaryProfile = profiles.find((p) => p.team.hits > 0) ?? profiles[0] ?? null;
  const call = buildPracticeCall({
    topMark: orderedMarks[0] ?? null,
    weaponProfile: q.layer === 'hold' || q.layer === 'contact' ? primaryProfile : null,
    selectedComp: q.comp[0] ?? [],
    leadMs: q.leadMs,
    selfScout: input.selfScout ?? false
  });

  const view = {
    v: CONTRACT_VERSION,
    mode: input.mode,
    corpus: input.corpus,
    digest,
    revision: input.revision,
    query: q,
    scope: input.scope ?? 'partial',
    marks: orderedMarks,
    profiles,
    veto,
    call,
    exclusions: (input.exclusions ?? [])
      .slice()
      .sort((a, b) => compareCodeUnits(a.reason, b.reason))
  };

  const vCheck = validateView(view);
  if (!vCheck.ok) {
    const err = new Error(`Generated view failed contract validation: ${vCheck.errors.join('; ')}`);
    err.code = 'CORRUPT';
    throw err;
  }

  return view;
}
