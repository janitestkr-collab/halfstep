// Matched first-damage impact label extraction (§4.2).

import { compareCodeUnits } from '../contracts/canonical.mjs';

export const IMPACT_WINDOW_MS = 8000;
export const PILOT_MIN_HORIZ_NORM = 1e-6;
export const PROD_MIN_HORIZ_NORM = 0.05;

function inBounds(xy, bounds) {
  if (!xy || !bounds?.min || !bounds?.max) return false;
  if (!Number.isFinite(xy.x) || !Number.isFinite(xy.y)) return false;
  return xy.x >= bounds.min.x && xy.x <= bounds.max.x && xy.y >= bounds.min.y && xy.y <= bounds.max.y;
}

function isFiniteVec3(v) {
  return v != null && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/**
 * Extract matched first-damage impact labels for damaging projectile casts in a set of rounds (§4.2).
 *
 * Rules:
 * - Live phase (`tMs >= 0` / `phase !== 'prep'`), in-bounds caster origin, `quality.q === 'ok'`,
 *   finite position/view/velocity, horizontal view norm >= minHorizNorm (1e-6 pilot, 0.05 prod).
 * - Production mode additionally requires clean clocks (no timestamp reversals) and unique kill corroboration.
 * - Earliest `player-damaged-player` with same game/attempt, actor, opposing team, single source
 *   name === ability, positive damage, and t in [cast, min(cast + 8000, roundEnd)]. Ties by targetId.
 * - Reject if first victim is out of bounds (never search for a more convenient second victim!).
 * - Reject if >1 same-caster/same-ability cast occurred in that victim's preceding inclusive 8 s
 *   window `[t_hit - 8000, t_hit]`.
 * - A burst, multiple victims, or DoT ticks supply ONE label per cast.
 * - Mark `k = 1` if that first victim dies to that actor at that exact ms with compatible or absent weapon key.
 * - Weight = `1 + k` without duplicating the row.
 *
 * @param {any[]} rounds
 * @param {{ abilities?: string[] | Set<string> | null, mode?: 'pilot' | 'production' }} [opts]
 */
export function extractImpactLabels(rounds, opts = {}) {
  const mode = opts.mode ?? 'pilot';
  const minHorizNorm = mode === 'production' ? PROD_MIN_HORIZ_NORM : PILOT_MIN_HORIZ_NORM;
  const abilityFilter = opts.abilities
    ? opts.abilities instanceof Set
      ? opts.abilities
      : new Set(opts.abilities)
    : null;

  const labels = [];
  const rejected = {
    nonLive: 0,
    notOk: 0,
    nonFiniteKinematics: 0,
    nearVertical: 0,
    clockReversal: 0,
    noMatchingDamage: 0,
    victimOutOfBounds: 0,
    ambiguousMultiCast: 0,
    ambiguousKill: 0
  };

  for (const round of rounds) {
    const bounds = round.bounds;
    const roundEndMs = round.endMs;
    const allCasts = round.casts ?? [];
    const damages = round.damages ?? [];
    const kills = round.kills ?? [];

    for (const cast of allCasts) {
      if (abilityFilter && !abilityFilter.has(cast.ability)) continue;

      // Live casts only (in feed order, phase !== 'prep')
      if (cast.phase === 'prep') {
        rejected.nonLive++;
        continue;
      }
      if (mode === 'production' && (round.timestampReversals ?? 0) > 0) {
        rejected.clockReversal++;
        continue;
      }

      const q = cast.quality;
      if (!q || q.q !== 'ok' || !q.eligibleForFitting) {
        rejected.notOk++;
        continue;
      }

      const pos = q.rawPosCm;
      const view = q.rawView;
      const vel = q.rawVelCmS;
      if (!isFiniteVec3(pos) || !isFiniteVec3(view) || !isFiniteVec3(vel) || !inBounds(pos, bounds)) {
        rejected.nonFiniteKinematics++;
        continue;
      }

      const hNorm = Math.hypot(view.x, view.y);
      if (!Number.isFinite(hNorm) || hNorm < minHorizNorm) {
        rejected.nearVertical++;
        continue;
      }

      const windowEndMs = Math.min(cast.tMs + IMPACT_WINDOW_MS, roundEndMs);
      const matchingDmgs = damages.filter(
        (d) =>
          d.actorId === cast.actorId &&
          d.actorTeam !== d.targetTeam &&
          !d.ambiguousSource &&
          d.source === cast.ability &&
          d.damageAmount > 0 &&
          d.tMs >= cast.tMs &&
          d.tMs <= windowEndMs
      );

      if (matchingDmgs.length === 0) {
        rejected.noMatchingDamage++;
        continue;
      }

      // Earliest damage, ties by targetId ascending (§4.2)
      matchingDmgs.sort((a, b) => {
        if (a.tMs !== b.tMs) return a.tMs - b.tMs;
        const tCmp = compareCodeUnits(String(a.targetId), String(b.targetId));
        if (tCmp !== 0) return tCmp;
        return a.ordinal - b.ordinal;
      });

      const firstDmg = matchingDmgs[0];
      // Do NOT search for a more convenient second victim if first victim is out of bounds
      if (!firstDmg.targetPos || !inBounds(firstDmg.targetPos, bounds)) {
        rejected.victimOutOfBounds++;
        continue;
      }

      // Reject >1 same-caster/ability cast in victim's preceding inclusive 8 s window [t_hit - 8000, t_hit]
      const concurrentCasts = allCasts.filter(
        (other) =>
          other.actorId === cast.actorId &&
          other.ability === cast.ability &&
          other.tMs >= firstDmg.tMs - IMPACT_WINDOW_MS &&
          other.tMs <= firstDmg.tMs
      );
      if (concurrentCasts.length > 1) {
        rejected.ambiguousMultiCast++;
        continue;
      }

      // Kill corroboration at exact same ms with compatible or absent weapon key
      const matchingKills = kills.filter(
        (k) =>
          k.actorId === cast.actorId &&
          k.targetId === firstDmg.targetId &&
          k.tMs === firstDmg.tMs &&
          (k.weapons.length === 0 || k.weapons.includes(cast.ability))
      );

      if (mode === 'production' && matchingKills.length > 1) {
        rejected.ambiguousKill++;
        continue;
      }

      const kFlag = matchingKills.length >= 1 ? 1 : 0;

      // Convert cm -> metres and cm/s -> m/s for §4.2 physics/ray geometry
      const vNorm = Math.hypot(view.x, view.y, view.z);
      const vx = view.x / vNorm;
      const vy = view.y / vNorm;
      const vz = view.z / vNorm;

      labels.push({
        seriesId: round.seriesId,
        gameId: round.gameId,
        roundKey: round.key,
        map: round.map,
        patch: round.patch,
        eventId: cast.eventId,
        actorId: cast.actorId,
        targetId: firstDmg.targetId,
        ability: cast.ability,
        castMs: cast.tMs,
        hitMs: firstDmg.tMs,
        boundsM: {
          min: { x: bounds.min.x / 100, y: bounds.min.y / 100 },
          max: { x: bounds.max.x / 100, y: bounds.max.y / 100 }
        },
        p: { x: pos.x / 100, y: pos.y / 100 },
        v: { x: vx, y: vy, z: vz },
        w: { x: vel.x / 100, y: vel.y / 100, z: vel.z / 100 },
        y: { x: firstDmg.targetPos.x / 100, y: firstDmg.targetPos.y / 100 },
        k: kFlag,
        weight: 1 + kFlag
      });
    }
  }

  return { labels, rejected };
}
