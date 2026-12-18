// Operator, Odin, Outlaw, and Marshal possession, economy, recovery, and shifts (§5.1).

import { compareCodeUnits } from '../contracts/canonical.mjs';

export const TRACKED_WEAPONS = Object.freeze(['operator', 'odin', 'outlaw', 'marshal']);
export const OP_TRIGGER_CREDITS = 4700;
export const RECOVERY_MAX_MS = 2000;
export const RECOVERY_MAX_CM = 300; // 3 m

/**
 * Build an actor predicate matching optional player ID and agent filters.
 * @param {string[] | null | undefined} players
 * @param {string[] | null | undefined} agents
 * @returns {(actor: { id: string, agent?: string }) => boolean}
 */
export function createSubjectMatcher(players, agents) {
  const playerSet = Array.isArray(players) && players.length > 0 ? new Set(players) : null;
  const agentSet =
    Array.isArray(agents) && agents.length > 0
      ? new Set(agents.map((a) => String(a).toLowerCase()))
      : null;
  return (actor) => {
    if (playerSet && !playerSet.has(actor.id)) return false;
    return !agentSet || agentSet.has(String(actor.agent).toLowerCase());
  };
}

/**
 * Normalize a weapon ID (exact match only — NEVER infer Operator from tour-de-force!).
 * @param {string | null | undefined} id
 */
export function normalizeWeaponId(id) {
  return String(id ?? '').trim().toLowerCase();
}

/**
 * Check if an actor's item list includes a specific weapon ID.
 * Returns null when inventory is unknown/missing.
 * @param {string[] | null | undefined} items
 * @param {string} weaponId
 * @returns {boolean | null}
 */
export function hasWeapon(items, weaponId) {
  if (!Array.isArray(items)) return null;
  const target = normalizeWeaponId(weaponId);
  for (const it of items) {
    if (normalizeWeaponId(it) === target) return true;
  }
  return false;
}

/**
 * Build disjoint half-open possession intervals [startMs, endMs) for a weapon in a single round (§5.1.4).
 *
 * Rules:
 * - Freeze-end snapshot establishes initial ownership (`basis: 'barrier'` or `'carry'` when passed).
 * - `pickup` opens an interval; `drop` or `death` closes it.
 * - `revive` reopens only with confirmed inventory containing `weaponId`.
 * - A damage or kill by a player outside an active interval adds a conflict flag (never retroactive ownership!).
 * - If player A drops/dies and player B picks up the same weapon within 2 s and 3 m with a UNIQUE
 *   predecessor, records a dotted `likely recovery` shift (ally / enemy / ambiguous).
 *
 * @param {any} round
 * @param {string} weaponId
 * @param {{ prevRoundSurvivors?: Set<string> | null }} [opts]
 */
export function buildPossessionIntervals(round, weaponId, opts = {}) {
  const target = normalizeWeaponId(weaponId);
  const endMs = Math.max(0, Math.trunc(round.endMs ?? 0));
  const actorById = new Map();
  for (const a of round.actors ?? []) {
    actorById.set(a.id, a);
  }

  /** @type {Map<string, { playerId: string, teamId: string, agent: string, startMs: number, basis: string, from: string | null, opening: boolean }>} */
  const active = new Map();
  /** @type {Array<{ playerId: string, teamId: string, agent: string, startMs: number, endMs: number, basis: string, from: string | null, opening: boolean, endReason: string }>} */
  const closed = [];
  /** @type {Array<{ playerId: string, teamId: string, pos: { x: number, y: number } | null, tMs: number, ordinal: number, kind: string }>} */
  const recentLosses = [];
  /** @type {Array<{ from: string | null, to: string, kind: 'ally' | 'enemy' | 'ambiguous', ref: any }>} */
  const recoveries = [];
  const conflicts = [];

  // 1. Freeze-end (t = 0) ownership
  for (const a of round.actors ?? []) {
    if (hasWeapon(a.items, target) === true) {
      const hadAtPrep = hasWeapon(a.prepItems, target);
      const survivedPrev = opts.prevRoundSurvivors?.has(a.id) ?? false;
      let basis = 'barrier';
      if (hadAtPrep === true && survivedPrev) {
        basis = 'carry';
      }
      active.set(a.id, {
        playerId: a.id,
        teamId: a.team,
        agent: a.agent,
        startMs: 0,
        basis,
        from: null,
        opening: true
      });
    }
  }

  // 2. Process weapon events (pickup, drop, death, revive) in feed order during live phase
  const events = (round.weaponEvents ?? [])
    .filter((e) => !e.reversed && (e.tMs ?? 0) >= 0)
    .slice()
    .sort((a, b) => (a.tMs !== b.tMs ? a.tMs - b.tMs : a.ordinal - b.ordinal));

  for (const ev of events) {
    const pid = ev.playerId;
    const actor = actorById.get(pid);
    const tMs = Math.max(0, Math.min(endMs, Math.trunc(ev.tMs)));

    if (ev.kind === 'death') {
      const cur = active.get(pid);
      if (cur) {
        closed.push({ ...cur, endMs: tMs, endReason: 'death' });
        active.delete(pid);
        recentLosses.push({
          playerId: pid,
          teamId: cur.teamId,
          pos: ev.pos ?? null,
          tMs,
          ordinal: ev.ordinal,
          kind: 'death'
        });
      }
    } else if (ev.kind === 'drop' && normalizeWeaponId(ev.itemId) === target) {
      const cur = active.get(pid);
      if (cur) {
        closed.push({ ...cur, endMs: tMs, endReason: 'drop' });
        active.delete(pid);
        recentLosses.push({
          playerId: pid,
          teamId: cur.teamId,
          pos: ev.pos ?? null,
          tMs,
          ordinal: ev.ordinal,
          kind: 'drop'
        });
      }
    } else if (ev.kind === 'pickup' && normalizeWeaponId(ev.itemId) === target) {
      if (!active.has(pid)) {
        // Check for unique predecessor within 2 s and 3 m (§5.1.4)
        const candidates = recentLosses.filter((loss) => {
          if (loss.playerId === pid) return false;
          const dt = tMs - loss.tMs;
          if (dt < 0 || dt > RECOVERY_MAX_MS) return false;
          if (!loss.pos || !ev.pos) return false;
          const dist = Math.hypot(ev.pos.x - loss.pos.x, ev.pos.y - loss.pos.y);
          return dist <= RECOVERY_MAX_CM;
        });

        let fromId = null;
        if (candidates.length === 1) {
          const pred = candidates[0];
          fromId = pred.playerId;
          const sameTeam = actor && pred.teamId === actor.team;
          recoveries.push({
            from: pred.playerId,
            to: pid,
            kind: sameTeam ? 'ally' : 'enemy',
            ref: {
              round: round.key,
              subject: pid,
              event: ev.eventId || null,
              ms: tMs,
              ordinal: ev.ordinal
            }
          });
        } else if (candidates.length > 1) {
          recoveries.push({
            from: null,
            to: pid,
            kind: 'ambiguous',
            ref: {
              round: round.key,
              subject: pid,
              event: ev.eventId || null,
              ms: tMs,
              ordinal: ev.ordinal
            }
          });
        }

        active.set(pid, {
          playerId: pid,
          teamId: actor?.team ?? ev.teamId ?? '',
          agent: actor?.agent ?? 'unknown',
          startMs: tMs,
          basis: ev.uncertain ? 'uncertain' : 'pickup',
          from: fromId,
          opening: false
        });
      }
    } else if (ev.kind === 'revive') {
      if (!active.has(pid) && hasWeapon(ev.confirmedItems, target) === true) {
        active.set(pid, {
          playerId: pid,
          teamId: actor?.team ?? ev.teamId ?? '',
          agent: actor?.agent ?? 'unknown',
          startMs: tMs,
          basis: 'uncertain',
          from: null,
          opening: false
        });
      }
    }
  }

  // Close remaining intervals at round end
  for (const cur of active.values()) {
    closed.push({ ...cur, endMs, endReason: 'round_end' });
  }
  active.clear();

  // Check weapon damage/kill outside active intervals -> point observation + conflict flag (§5.1.4)
  const inInterval = (pid, tMs) =>
    closed.some((iv) => iv.playerId === pid && tMs >= iv.startMs && tMs <= iv.endMs);

  for (const d of round.damages ?? []) {
    if (normalizeWeaponId(d.source) === target && !inInterval(d.actorId, d.tMs)) {
      conflicts.push({ kind: 'damage_outside_interval', playerId: d.actorId, tMs: d.tMs, ordinal: d.ordinal });
    }
  }
  for (const k of round.kills ?? []) {
    if (k.weapons?.some((w) => normalizeWeaponId(w) === target) && !inInterval(k.actorId, k.tMs)) {
      conflicts.push({ kind: 'kill_outside_interval', playerId: k.actorId, tMs: k.tMs, ordinal: k.ordinal });
    }
  }

  closed.sort((a, b) =>
    a.startMs !== b.startMs ? a.startMs - b.startMs : compareCodeUnits(a.playerId, b.playerId)
  );

  return { intervals: closed, recoveries, conflicts };
}

/**
 * Label acquisition source for a barrier weapon holder (§5.1.2).
 * Never fabricates a purchase from credit subtraction.
 *
 * @param {{ prepItems: string[] | null, items: string[] | null, id: string }} actor
 * @param {string} weaponId
 * @param {{ prevAliveWithWeapon?: boolean, explicitPurchase?: boolean }} [ctx]
 * @returns {'purchase' | 'new at barrier' | 'carry' | 'source unknown'}
 */
export function classifyAcquisitionSource(actor, weaponId, ctx = {}) {
  if (ctx.explicitPurchase) return 'purchase';
  const atBarrier = hasWeapon(actor.items, weaponId);
  const atPrep = hasWeapon(actor.prepItems, weaponId);
  if (atBarrier !== true) return 'source unknown';
  if (atPrep === false) return 'new at barrier';
  if (atPrep === true && ctx.prevAliveWithWeapon === true) return 'carry';
  return 'source unknown';
}

/**
 * Summarize weapon possession, $4,700+ save-to-Op trigger, conservative saved-into-range proxy,
 * Odin 500-credit bins, primary/co-primary holders, and between-round A->B transitions (§5.1).
 *
 * @param {{
 *   rounds: any[],
 *   teamId: string,
 *   side?: 'attacker' | 'defender' | null,
 *   weaponId: string
 * }} params
 */
export function summarizeWeaponPossession(params) {
  const { rounds, teamId, side, weaponId } = params;
  const target = normalizeWeaponId(weaponId);
  const isOpThreshold = target === 'operator';
  const subjectMatches = createSubjectMatcher(params.players, params.agents);

  let eligibleTeamRounds = 0;
  let observedTeamRounds = 0;
  let teamWeaponRounds = 0;
  let winsWith = 0;
  let winsWithout = 0;
  let totalWith = 0;
  let totalWithout = 0;

  let holderExposureHits = 0;
  let eligiblePlayerRounds = 0;
  let observedPlayerRounds = 0;

  // $4,700+ threshold (Operator)
  let richEligible = 0;
  let richNewHits = 0;
  let lowEligible = 0;
  let lowNewHits = 0;
  let savedEligible = 0;
  let savedNewHits = 0;

  // 500-credit affordability bins (Odin / general)
  const creditBins = new Map(); // binStart -> { eligible, newHits }

  const seriesSet = new Set();
  const gameSet = new Set();
  const holderSeriesSet = new Set();
  const holderGameSet = new Set();

  const carrierCounts = new Map(); // `${playerId}\0${agent}` -> { player, agent, n }
  const agentCounts = new Map(); // agent -> n
  const betweenShifts = new Map(); // `${from}\0${to}` -> { from, to, n, refs }
  const recoveryShifts = new Map(); // `${kind}\0${from}\0${to}` -> { from, to, kind, n, refs }

  // Group rounds by gameId ordered by round number for consecutive carry / saved-into-range / shift checks
  const byGame = new Map();
  for (const r of rounds) {
    let list = byGame.get(r.gameId);
    if (!list) {
      list = [];
      byGame.set(r.gameId, list);
    }
    list.push(r);
  }

  for (const gameRounds of byGame.values()) {
    gameRounds.sort((a, b) => a.number - b.number);
    let prevRound = null;
    let prevSide = null;
    let prevSingleHolder = null;
    const prevAliveWithWeapon = new Set();
    const prevPlayerBarrier = new Map(); // playerId -> { credits, loadout, hadWeapon, alive }

    for (const r of gameRounds) {
      const teamActors = (r.actors ?? []).filter((a) => a.team === teamId);
      if (teamActors.length === 0) {
        prevRound = null;
        prevSingleHolder = null;
        prevAliveWithWeapon.clear();
        prevPlayerBarrier.clear();
        continue;
      }

      const roundSide = teamActors[0].side;
      const consecutiveSameHalf =
        prevRound !== null &&
        r.number === prevRound.number + 1 &&
        prevSide === roundSide &&
        r.number !== 1 &&
        r.number !== 13 &&
        r.number <= 24; // regulation same half only

      // Track who died in this round to carry over to next round
      const diedIds = new Set(
        (r.kills ?? []).filter((k) => !k.reversed).map((k) => k.targetId)
      );

      if (!side || roundSide === side) {
        eligibleTeamRounds++;
        seriesSet.add(r.seriesId);
        gameSet.add(r.gameId);

        const knownInventories = teamActors.filter((a) => Array.isArray(a.items));
        const teamKnown = knownInventories.length > 0;
        if (teamKnown) observedTeamRounds++;

        const holders = teamActors.filter((a) => hasWeapon(a.items, target) === true);
        const teamHas = holders.length > 0;
        const won = r.winnerTeamId === teamId;

        if (teamKnown) {
          if (teamHas) {
            teamWeaponRounds++;
            totalWith++;
            if (won) winsWith++;
          } else {
            totalWithout++;
            if (won) winsWithout++;
          }
        }

        // Between-round A -> B transition (only consecutive same-side single different holders, §5.1.5)
        const curSingleHolder = holders.length === 1 ? holders[0].id : null;
        if (consecutiveSameHalf && prevSingleHolder && curSingleHolder && prevSingleHolder !== curSingleHolder) {
          const sk = `${prevSingleHolder}\u0000${curSingleHolder}`;
          let entry = betweenShifts.get(sk);
          if (!entry) {
            entry = { from: prevSingleHolder, to: curSingleHolder, kind: 'between', n: 0, refs: [] };
            betweenShifts.set(sk, entry);
          }
          entry.n++;
          entry.refs.push({
            round: r.key,
            subject: curSingleHolder,
            event: null,
            ms: 0,
            ordinal: 0
          });
        }
        prevSingleHolder = curSingleHolder;

        // Recoveries within round
        const ivBuilt = buildPossessionIntervals(r, target, { prevRoundSurvivors: prevAliveWithWeapon });
        for (const rec of ivBuilt.recoveries) {
          const rk = `${rec.kind}\u0000${rec.from ?? ''}\u0000${rec.to ?? ''}`;
          let entry = recoveryShifts.get(rk);
          if (!entry) {
            entry = { from: rec.from, to: rec.to, kind: rec.kind, n: 0, refs: [] };
            recoveryShifts.set(rk, entry);
          }
          entry.n++;
          entry.refs.push(rec.ref);
        }

        for (const a of teamActors) {
          if (!subjectMatches(a)) continue;
          eligiblePlayerRounds++;
          const hasAtBarrier = hasWeapon(a.items, target);
          if (hasAtBarrier !== null) observedPlayerRounds++;

          if (hasAtBarrier === true) {
            holderExposureHits++;
            holderSeriesSet.add(r.seriesId);
            holderGameSet.add(r.gameId);
            const ck = `${a.id}\u0000${a.agent}`;
            let ce = carrierCounts.get(ck);
            if (!ce) {
              ce = { player: a.id, agent: a.agent, n: 0 };
              carrierCounts.set(ck, ce);
            }
            ce.n++;
            agentCounts.set(a.agent, (agentCounts.get(a.agent) ?? 0) + 1);
          }

          // No-weapon-at-prep economy threshold check (§5.1.3)
          const hasAtPrep = hasWeapon(a.prepItems, target);
          if (
            hasAtBarrier !== null &&
            hasAtPrep === false &&
            typeof a.prepCredits === 'number' &&
            Number.isFinite(a.prepCredits)
          ) {
            const newlyHolding = hasAtBarrier === true;
            // $4,700 threshold applies strictly to Operator (§5.1.3)
            if (isOpThreshold) {
              if (a.prepCredits >= OP_TRIGGER_CREDITS) {
                richEligible++;
                if (newlyHolding) richNewHits++;
              } else {
                lowEligible++;
                if (newlyHolding) lowNewHits++;
              }

              // Conservative "saved into range" proxy (§5.1.3):
              // consecutive same half regulation, prior barrier credits >= 2000, prior loadout <= 2000,
              // no prior Op exposure, current prep credits >= 4700
              if (consecutiveSameHalf && a.prepCredits >= OP_TRIGGER_CREDITS) {
                const prevInfo = prevPlayerBarrier.get(a.id);
                if (
                  prevInfo &&
                  prevInfo.credits !== null &&
                  prevInfo.credits >= 2000 &&
                  prevInfo.loadout !== null &&
                  prevInfo.loadout <= 2000 &&
                  prevInfo.hadWeapon === false
                ) {
                  savedEligible++;
                  if (newlyHolding) savedNewHits++;
                }
              }
            }

            // 500-credit bin (Odin / general affordability curve)
            const binStart = Math.floor(a.prepCredits / 500) * 500;
            let bin = creditBins.get(binStart);
            if (!bin) {
              bin = { binStart, eligible: 0, hits: 0 };
              creditBins.set(binStart, bin);
            }
            bin.eligible++;
            if (newlyHolding) bin.hits++;
          }
        }
      } else {
        prevSingleHolder = null;
      }

      // Update carry/prior-round tracking for next round
      prevRound = r;
      prevSide = roundSide;
      prevAliveWithWeapon.clear();
      prevPlayerBarrier.clear();
      for (const a of teamActors) {
        const hadW = hasWeapon(a.items, target) === true;
        const aliveAtEnd = !diedIds.has(a.id);
        if (hadW && aliveAtEnd) prevAliveWithWeapon.add(a.id);
        prevPlayerBarrier.set(a.id, {
          credits: a.barrierCredits ?? null,
          loadout: a.loadout ?? null,
          hadWeapon: hadW,
          alive: aliveAtEnd
        });
      }
    }
  }

  const carriers = Array.from(carrierCounts.values()).sort((a, b) => {
    if (a.n !== b.n) return b.n - a.n;
    const pCmp = compareCodeUnits(a.player, b.player);
    return pCmp !== 0 ? pCmp : compareCodeUnits(a.agent, b.agent);
  });

  const maxCarrierN = carriers[0]?.n ?? 0;
  const primaryHolders = maxCarrierN > 0 ? carriers.filter((c) => c.n === maxCarrierN) : [];

  const primaryAgentEntries = Array.from(agentCounts.entries()).sort((a, b) =>
    a[1] !== b[1] ? b[1] - a[1] : compareCodeUnits(a[0], b[0])
  );

  const shifts = [
    ...Array.from(betweenShifts.values()),
    ...Array.from(recoveryShifts.values())
  ].sort((a, b) => (a.n !== b.n ? b.n - a.n : compareCodeUnits(`${a.kind}:${a.from}:${a.to}`, `${b.kind}:${b.from}:${b.to}`)));

  return {
    id: target,
    team: {
      unit: 'round',
      hits: teamWeaponRounds,
      eligible: eligibleTeamRounds,
      observed: observedTeamRounds,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: eligibleTeamRounds - observedTeamRounds,
      win: winsWith,
      lowBp: null,
      highBp: null
    },
    holder: {
      unit: 'holderRound',
      hits: holderExposureHits,
      eligible: eligiblePlayerRounds,
      observed: observedPlayerRounds,
      series: holderSeriesSet.size,
      games: holderGameSet.size,
      unknown: eligiblePlayerRounds - observedPlayerRounds,
      win: null,
      lowBp: null,
      highBp: null
    },
    carriers,
    primaryHolders,
    primaryAgents: primaryAgentEntries.map(([agent, n]) => ({ agent, n })),
    rich: {
      unit: 'playerRound',
      hits: richNewHits,
      eligible: richEligible,
      observed: richEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null
    },
    low: {
      unit: 'playerRound',
      hits: lowNewHits,
      eligible: lowEligible,
      observed: lowEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null
    },
    saved: {
      unit: 'playerRound',
      hits: savedNewHits,
      eligible: savedEligible,
      observed: savedEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null
    },
    withWin: {
      unit: 'round',
      hits: winsWith,
      eligible: totalWith,
      observed: totalWith,
      series: holderSeriesSet.size,
      games: holderGameSet.size,
      unknown: 0,
      win: winsWith,
      lowBp: null,
      highBp: null
    },
    withoutWin: {
      unit: 'round',
      hits: winsWithout,
      eligible: totalWithout,
      observed: totalWithout,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: winsWithout,
      lowBp: null,
      highBp: null
    },
    creditBins: Array.from(creditBins.values()).sort((a, b) => a.binStart - b.binStart),
    shifts
  };
}
