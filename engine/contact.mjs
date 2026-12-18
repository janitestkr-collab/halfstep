// First recorded contact, competing terminal states, and re-engagement proxies (§5.2).

import { compareCodeUnits } from '../contracts/canonical.mjs';
import { buildPossessionIntervals, normalizeWeaponId } from './possession.mjs';

export const REENGAGE_MIN_MS = 1000;
export const REENGAGE_MAX_MS = 10000;
export const REENGAGE_SAME_POS_CM = 150; // 1.5 m
export const REPOSITION_MIN_CM = 500; // 5 m

/**
 * Compute integer-rounded median of a numeric array, or null when empty.
 * @param {number[]} arr
 * @returns {number | null}
 */
export function medianOf(arr) {
  if (arr.length === 0) return null;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * Assign a signed elapsed ms timestamp to its half-open time bin (§5.2):
 * [0, 20000) -> '0-20', [20000, 40000) -> '20-40', [40000, end) -> '40+'.
 * Pre-round (< 0) -> 'prep'.
 *
 * @param {number} tMs
 * @returns {'prep' | '0-20' | '20-40' | '40+'}
 */
export function timeBinOf(tMs) {
  if (tMs < 0) return 'prep';
  if (tMs < 20000) return '0-20';
  if (tMs < 40000) return '20-40';
  return '40+';
}

/**
 * Subtract verified live pause intervals occurring before `tMs` (never freezetime timeouts, §5.2).
 * @param {number} rawMs
 * @param {Array<{ startMs: number, endMs: number }>} pauseIntervals
 * @returns {number}
 */
export function adjustElapsedForPauses(rawMs, pauseIntervals) {
  if (!Array.isArray(pauseIntervals) || pauseIntervals.length === 0 || rawMs <= 0) {
    return rawMs;
  }
  let paused = 0;
  for (const iv of pauseIntervals) {
    const lo = Math.max(0, iv.startMs);
    const hi = Math.min(rawMs, iv.endMs);
    if (hi > lo) paused += hi - lo;
  }
  return Math.max(0, rawMs - paused);
}

/**
 * Collect collapsed matching-weapon contacts for one player in one round (§5.2).
 * Collapses same shooter, victim, weapon, and exact timestamp damage+kill into one contact.
 *
 * @param {any} round
 * @param {string} playerId
 * @param {string} weaponId
 * @param {{ interval?: { startMs: number, endMs: number } | null, usePauseAdjusted?: boolean }} [opts]
 */
export function extractPlayerWeaponContacts(round, playerId, weaponId, opts = {}) {
  const target = normalizeWeaponId(weaponId);
  const interval = opts.interval ?? null;
  const intervals = Array.isArray(opts.intervals) ? opts.intervals : null;
  const pauses = opts.usePauseAdjusted ? round.livePauseIntervals ?? [] : [];

  const inOwnership = (tMs) => {
    if (intervals) {
      return intervals.some((iv) => tMs >= iv.startMs && (iv.endReason === 'drop' ? tMs < iv.endMs : tMs <= iv.endMs));
    }
    if (interval) {
      return tMs >= interval.startMs && (interval.endReason === 'drop' ? tMs < interval.endMs : tMs <= interval.endMs);
    }
    return true;
  };

  const dedup = new Map(); // `${targetId}\0${tMs}` -> contact

  for (const d of round.damages ?? []) {
    if (d.actorId !== playerId) continue;
    if (d.ambiguousSource || normalizeWeaponId(d.source) !== target) continue;
    if (d.damageAmount <= 0 || d.tMs < 0) continue;
    if (!inOwnership(d.tMs)) continue;

    const adjMs = adjustElapsedForPauses(d.tMs, pauses);
    const key = `${d.targetId}\u0000${d.tMs}`;
    if (!dedup.has(key)) {
      const distM =
        d.actorPos && d.targetPos
          ? Math.hypot(d.targetPos.x - d.actorPos.x, d.targetPos.y - d.actorPos.y) / 100
          : null;
      const bearingRad =
        d.actorPos && d.targetPos
          ? Math.atan2(d.targetPos.y - d.actorPos.y, d.targetPos.x - d.actorPos.x)
          : null;
      dedup.set(key, {
        roundKey: round.key,
        eventId: d.eventId || null,
        playerId,
        targetId: d.targetId,
        weapon: target,
        rawMs: d.tMs,
        tMs: adjMs,
        ordinal: d.ordinal,
        actorPos: d.actorPos ?? null,
        targetPos: d.targetPos ?? null,
        distanceM: distM,
        bearingRad,
        isKill: false
      });
    }
  }

  for (const k of round.kills ?? []) {
    if (k.reversed || k.actorId !== playerId || k.tMs < 0) continue;
    if (!k.weapons?.some((w) => normalizeWeaponId(w) === target)) continue;
    if (!inOwnership(k.tMs)) continue;

    const adjMs = adjustElapsedForPauses(k.tMs, pauses);
    const key = `${k.targetId}\u0000${k.tMs}`;
    const existing = dedup.get(key);
    if (existing) {
      existing.isKill = true;
    } else {
      const distM =
        k.actorPos && k.targetPos
          ? Math.hypot(k.targetPos.x - k.actorPos.x, k.targetPos.y - k.actorPos.y) / 100
          : null;
      const bearingRad =
        k.actorPos && k.targetPos
          ? Math.atan2(k.targetPos.y - k.actorPos.y, k.targetPos.x - k.actorPos.x)
          : null;
      dedup.set(key, {
        roundKey: round.key,
        eventId: k.eventId || null,
        playerId,
        targetId: k.targetId,
        weapon: target,
        rawMs: k.tMs,
        tMs: adjMs,
        ordinal: k.ordinal,
        actorPos: k.actorPos ?? null,
        targetPos: k.targetPos ?? null,
        distanceM: distM,
        bearingRad,
        isKill: true
      });
    }
  }

  const contacts = Array.from(dedup.values()).sort((a, b) => {
    if (a.tMs !== b.tMs) return a.tMs - b.tMs;
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    return compareCodeUnits(a.targetId, b.targetId);
  });

  // Classify follow-up re-engagement (1-10 s within 1.5 m) vs reposition (>= 5 m) (§5.2)
  for (let i = 1; i < contacts.length; i++) {
    const prev = contacts[i - 1];
    const cur = contacts[i];
    const dt = cur.tMs - prev.tMs;
    if (dt >= REENGAGE_MIN_MS && dt <= REENGAGE_MAX_MS && prev.actorPos && cur.actorPos) {
      const moveCm = Math.hypot(cur.actorPos.x - prev.actorPos.x, cur.actorPos.y - prev.actorPos.y);
      if (moveCm <= REENGAGE_SAME_POS_CM) {
        cur.followUp = 'same_position_reengagement';
      } else if (moveCm >= REPOSITION_MIN_CM) {
        cur.followUp = 'reposition';
      } else {
        cur.followUp = 'unknown';
      }
    } else {
      cur.followUp = null;
    }
  }

  return contacts;
}

/**
 * Compute first recorded contact breakdown across opening holders for a cohort (§5.2).
 * Reports counts per bin (`0-20`, `20-40`, `40+`), `neverContact` (with competing terminal
 * states: death, drop, round_end before contact), and median contact ms per bin.
 *
 * @param {{
 *   rounds: any[],
 *   teamId: string,
 *   side?: 'attacker' | 'defender' | null,
 *   weaponId: string,
 *   checkContinuousPossession?: boolean,
 *   usePauseAdjusted?: boolean,
 *   prePlantOnly?: boolean
 * }} params
 */
export function summarizeFirstContacts(params) {
  const { rounds, teamId, side, weaponId } = params;
  const target = normalizeWeaponId(weaponId);
  const checkContinuous = params.checkContinuousPossession ?? true;
  const usePauseAdjusted = params.usePauseAdjusted ?? false;
  const prePlantOnly = params.prePlantOnly ?? false;

  const byBin = {
    '0-20': { count: 0, times: [] },
    '20-40': { count: 0, times: [] },
    '40+': { count: 0, times: [] }
  };
  const competingBeforeContact = { death: 0, drop: 0, round_end: 0 };
  const contactRefs = [];
  let openingHolders = 0;
  let neverContact = 0;

  for (const r of rounds) {
    const built = buildPossessionIntervals(r, target);
    const openingIntervals = built.intervals.filter((iv) => {
      if (!iv.opening) return false;
      const actor = (r.actors ?? []).find((a) => a.id === iv.playerId);
      if (!actor || actor.team !== teamId) return false;
      return !side || actor.side === side;
    });

    for (const iv of openingIntervals) {
      openingHolders++;
      const contacts = extractPlayerWeaponContacts(r, iv.playerId, target, {
        interval: checkContinuous ? iv : null,
        usePauseAdjusted
      }).filter((c) => !prePlantOnly || r.plantMs == null || c.rawMs < r.plantMs);

      const first = contacts[0] ?? null;
      if (!first) {
        neverContact++;
        if (iv.endReason === 'death') competingBeforeContact.death++;
        else if (iv.endReason === 'drop') competingBeforeContact.drop++;
        else competingBeforeContact.round_end++;
      } else {
        const bin = timeBinOf(first.tMs);
        if (bin === '0-20' || bin === '20-40' || bin === '40+') {
          byBin[bin].count++;
          byBin[bin].times.push(first.tMs);
        }
        contactRefs.push({
          round: r.key,
          subject: iv.playerId,
          event: first.eventId,
          ms: Math.trunc(first.tMs),
          ordinal: first.ordinal
        });
      }
    }
  }

  return {
    openingHolders,
    neverContact,
    competingBeforeContact,
    byBin: {
      '0-20': { count: byBin['0-20'].count, medianMs: medianOf(byBin['0-20'].times) },
      '20-40': { count: byBin['20-40'].count, medianMs: medianOf(byBin['20-40'].times) },
      '40+': { count: byBin['40+'].count, medianMs: medianOf(byBin['40+'].times) }
    },
    allContactTimesMs: [
      ...byBin['0-20'].times,
      ...byBin['20-40'].times,
      ...byBin['40+'].times
    ].sort((a, b) => a - b),
    contacts: contactRefs
  };
}
