// Defender formation depth proxy, time-at-risk bins, pixel-angle candidate,
// and paired middle-dip analysis (§5.2).

import { buildPossessionIntervals, normalizeWeaponId } from './possession.mjs';
import { adjustElapsedForPauses, extractPlayerWeaponContacts, summarizeFirstContacts } from './contact.mjs';
import { pointToCell, pointInPolygon } from './incidence.mjs';

function isInBoundsCm(pt, bounds) {
  if (!pt || !bounds?.min || !bounds?.max) return false;
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  return pt.x >= bounds.min.x && pt.x <= bounds.max.x && pt.y >= bounds.min.y && pt.y <= bounds.max.y;
}

export const TIME_BINS = Object.freeze([
  { id: '0-20', lo: 0, hi: 20000 },
  { id: '20-40', lo: 20000, hi: 40000 },
  { id: '40+', lo: 40000, hi: Infinity }
]);

export const PAIR_MIN_DT_MS = 300;
export const PAIR_MAX_DT_MS = 2000;
export const PAIR_MAX_DISP_CM = 100; // 1 m
export const CENTROID_MIN_SEP_CM = 1000; // 10 m
export const DEFAULT_DEPTH_THRESHOLD_M = 3.0;

/**
 * Compute defender centroid D and attacker centroid A from the 5 defender and 5 attacker
 * barrier XY positions (§5.2). Optionally excludes a holder for leave-holder-out sensitivity.
 * Returns null if positions are missing/non-finite or separation < 10 m.
 *
 * @param {any[]} actors
 * @param {{ excludePlayerId?: string | null }} [opts]
 */
export function computeFormationCentroids(actors, opts = {}) {
  const exclude = opts.excludePlayerId ?? null;
  const defs = [];
  const atks = [];

  for (const a of actors ?? []) {
    if (exclude && a.id === exclude) continue;
    if (!a.barrierPos || !Number.isFinite(a.barrierPos.x) || !Number.isFinite(a.barrierPos.y)) {
      return null;
    }
    if (a.side === 'defender') defs.push(a.barrierPos);
    else if (a.side === 'attacker') atks.push(a.barrierPos);
  }

  const expectedDef = exclude ? 4 : 5;
  if (defs.length !== expectedDef || atks.length !== 5) return null;

  const mean = (pts) => ({
    x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
    y: pts.reduce((s, p) => s + p.y, 0) / pts.length
  });
  const D = mean(defs);
  const A = mean(atks);
  const sepCm = Math.hypot(D.x - A.x, D.y - A.y);
  if (sepCm < CENTROID_MIN_SEP_CM) return null;

  return { D, A, sepM: sepCm / 100 };
}

/**
 * Depth score f(x) = ||x - D|| - ||x - A|| in metres (§5.2).
 * Positive values are closer to attackers (forward), negative values closer to defenders (deep).
 *
 * @param {{ x: number, y: number }} ptCm
 * @param {{ x: number, y: number }} Dcm
 * @param {{ x: number, y: number }} Acm
 * @returns {number}
 */
export function formationDepthM(ptCm, Dcm, Acm) {
  const distD = Math.hypot(ptCm.x - Dcm.x, ptCm.y - Dcm.y) / 100;
  const distA = Math.hypot(ptCm.x - Acm.x, ptCm.y - Acm.y) / 100;
  return distD - distA;
}

/**
 * Shortest angular distance on the circle in degrees [0, 180].
 * @param {number} radA
 * @param {number} radB
 */
function angleDiffDeg(radA, radB) {
  let d = Math.abs(radA - radB) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI;
}

/**
 * Extract collapsed per-ms in-bounds observations for ONE contiguous half-open
 * ownership span `[span.startMs, truncEnd)` (§5.2).
 * Includes the barrier position at t = 0 ONLY when `0 >= spanStart && 0 < truncEnd`.
 * Strictly filters all snapshot/compact samples to `ms >= spanStart && ms < truncEnd`.
 *
 * @param {any} round
 * @param {string} playerId
 * @param {{ startMs: number, endMs: number }} span
 * @param {{ usePauseAdjusted?: boolean, prePlantOnly?: boolean }} [opts]
 */
function collectHolderSamples(round, playerId, span, opts = {}) {
  const bounds = round.bounds;
  const pauses = opts.usePauseAdjusted ? round.livePauseIntervals ?? [] : [];
  const plantCutoff = opts.prePlantOnly && round.plantMs != null ? round.plantMs : Infinity;
  const spanStart = Math.max(0, span.startMs ?? 0);
  const truncEnd = Math.min(span.endMs, plantCutoff);
  if (truncEnd <= spanStart) return [];

  // Collapse same-ms duplicates to LAST by sequence/ordinal (§5.2)
  const byMs = new Map();

  if (spanStart === 0 && 0 < truncEnd) {
    const barrierActor = (round.actors ?? []).find((a) => a.id === playerId);
    if (barrierActor?.barrierPos && isInBoundsCm(barrierActor.barrierPos, bounds)) {
      byMs.set(0, { tMs: 0, ordinal: 0, x: barrierActor.barrierPos.x, y: barrierActor.barrierPos.y });
    }
  }

  if (Array.isArray(round.snapshots) && round.snapshots.length > 0) {
    for (const snap of round.snapshots) {
      if (!Array.isArray(snap.players) || snap.players.length !== 10) continue;
      if (snap.tMs < spanStart || snap.tMs >= truncEnd) continue;
      const p = snap.players.find((pl) => pl.id === playerId);
      if (!p || p.alive === false || p.x === null || p.y === null) continue;
      const pt = { x: p.x, y: p.y };
      if (!isInBoundsCm(pt, bounds)) continue;
      const tAdj = adjustElapsedForPauses(snap.tMs, pauses);
      const prev = byMs.get(tAdj);
      if (!prev || snap.ordinal >= prev.ordinal) {
        byMs.set(tAdj, { tMs: tAdj, ordinal: snap.ordinal, x: p.x, y: p.y });
      }
    }
  } else if (round.holderSamples && Array.isArray(round.holderSamples[playerId])) {
    for (const sample of round.holderSamples[playerId]) {
      if (sample.tMs < spanStart || sample.tMs >= truncEnd) continue;
      const pt = { x: sample.x, y: sample.y };
      if (!isInBoundsCm(pt, bounds)) continue;
      const tAdj = adjustElapsedForPauses(sample.tMs, pauses);
      const prev = byMs.get(tAdj);
      if (!prev || sample.ordinal >= prev.ordinal) {
        byMs.set(tAdj, { tMs: tAdj, ordinal: sample.ordinal, x: sample.x, y: sample.y });
      }
    }
  }

  return Array.from(byMs.values()).sort((a, b) => a.tMs - b.tMs);
}

/**
 * Classify a single holder-round within a time bin [lo, hi) as forward, deep, mixed, or unknown,
 * plus check the passive `pixel-angle candidate` criteria (§5.2).
 *
 * @param {{
 *   samples: Array<{ tMs: number, x: number, y: number }>,
 *   centroids: { D: { x: number, y: number }, A: { x: number, y: number } } | null,
 *   lo: number,
 *   hi: number,
 *   depthThresholdM?: number,
 *   locationCell?: [number, number] | null,
 *   locationPolygonCm?: Array<[number, number]> | null,
 *   bounds?: { min: { x: number, y: number }, max: { x: number, y: number } } | null,
 *   contacts?: any[]
 * }} params
 */
export function classifyHolderBin(params) {
  const { samples, sampleGroups, centroids, lo, hi } = params;
  const thresh = params.depthThresholdM ?? DEFAULT_DEPTH_THRESHOLD_M;
  if (!centroids) {
    return {
      label: 'unknown',
      pixel: false,
      pairCount: 0,
      forwardAtLoc: false,
      observedAtLoc: false,
      repPos: null,
      repMs: lo,
      repOrdinal: 0
    };
  }

  const groups = Array.isArray(sampleGroups)
    ? sampleGroups
    : Array.isArray(samples)
      ? [samples]
      : [];
  const inBinGroups = groups
    .map((group) => group.filter((s) => s.tMs >= lo && s.tMs < hi))
    .filter((inBin) => inBin.length >= 2);
  if (inBinGroups.length === 0) {
    return {
      label: 'unknown',
      pixel: false,
      pairCount: 0,
      forwardAtLoc: false,
      observedAtLoc: false,
      repPos: null,
      repMs: lo,
      repOrdinal: 0
    };
  }

  const hasLocationFilter = Boolean(
    (params.locationPolygonCm && params.locationPolygonCm.length >= 3) ||
      (params.locationCell && params.bounds)
  );

  const inLocation = (pt) => {
    if (params.locationPolygonCm && params.locationPolygonCm.length >= 3) {
      return pointInPolygon(pt, params.locationPolygonCm);
    }
    if (params.locationCell && params.bounds) {
      const c = pointToCell(pt, params.bounds);
      return c !== null && c[0] === params.locationCell[0] && c[1] === params.locationCell[1];
    }
    return true;
  };

  let pairCount = 0;
  let anyForward = false;
  let allDeep = true;
  let hasDeep1sWithinHalfM = false;
  const deepHoldPoints = [];
  let observedAtLoc = false;
  let forwardAtLoc = false;
  let firstPairPos = null;
  let firstPairMs = lo;
  let firstPairOrdinal = 0;
  let firstForwardPos = null;
  let firstForwardMs = lo;
  let firstForwardOrdinal = 0;

  // Pair strictly within each contiguous ownership span (never pair across disjoint re-acquisitions)
  for (const inBin of inBinGroups) {
    for (let i = 0; i < inBin.length; i++) {
      const a = inBin[i];
      for (let j = i + 1; j < inBin.length; j++) {
        const b = inBin[j];
        const dt = b.tMs - a.tMs;
        if (dt < PAIR_MIN_DT_MS) continue;
        if (dt > PAIR_MAX_DT_MS) break;
        const dispCm = Math.hypot(b.x - a.x, b.y - a.y);
        if (dispCm > PAIR_MAX_DISP_CM) continue;

        const locMatch = inLocation(a) && inLocation(b);
        if (hasLocationFilter && !locMatch) continue;

        const fA = formationDepthM(a, centroids.D, centroids.A);
        const fB = formationDepthM(b, centroids.D, centroids.A);
        const F = (fA + fB) / 2;
        const midPt = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

        pairCount++;
        if (!firstPairPos) {
          firstPairPos = midPt;
          firstPairMs = a.tMs;
          firstPairOrdinal = a.ordinal ?? 0;
        }
        if (F >= thresh) {
          anyForward = true;
          if (!firstForwardPos) {
            firstForwardPos = midPt;
            firstForwardMs = a.tMs;
            firstForwardOrdinal = a.ordinal ?? 0;
          }
        }
        if (F > -thresh) allDeep = false;

        if (F <= -thresh && dt >= 1000 && dispCm <= 50) {
          hasDeep1sWithinHalfM = true;
          deepHoldPoints.push(midPt);
        }

        if (locMatch) {
          observedAtLoc = true;
          if (F >= thresh) forwardAtLoc = true;
        }
      }
    }
  }

  if (pairCount === 0) {
    return {
      label: 'unknown',
      pixel: false,
      pairCount: 0,
      forwardAtLoc: false,
      observedAtLoc: false,
      repPos: null,
      repMs: lo,
      repOrdinal: 0
    };
  }

  const label = anyForward ? 'forward' : allDeep ? 'deep' : 'mixed';
  const repPos = label === 'forward' ? (firstForwardPos ?? firstPairPos) : firstPairPos;
  const repMs = label === 'forward' ? firstForwardMs : firstPairMs;
  const repOrdinal = label === 'forward' ? firstForwardOrdinal : firstPairOrdinal;

  // Pixel-angle candidate (§5.2):
  // deep stability >= 1 s within 0.5 m, AND two independently timed same-weapon contacts
  // >= 300 ms apart from within 1 m (100 cm) of the SAME deep hold point, range >= 15 m, bearings within 5 deg.
  let pixel = false;
  if (label === 'deep' && hasDeep1sWithinHalfM && Array.isArray(params.contacts) && params.contacts.length >= 2) {
    const eligibleBinContacts = params.contacts.filter(
      (c) =>
        c.tMs >= lo &&
        c.tMs < hi &&
        c.distanceM != null &&
        c.distanceM >= 15 &&
        c.bearingRad != null &&
        c.actorPos != null
    );
    outer: for (const hp of deepHoldPoints) {
      const nearSameHold = eligibleBinContacts.filter(
        (c) => Math.hypot(c.actorPos.x - hp.x, c.actorPos.y - hp.y) <= 100
      );
      if (nearSameHold.length < 2) continue;
      // Collapse repeated bullet ticks within 300 ms bursts so each burst counts once
      const independent = [];
      for (const c of nearSameHold) {
        if (independent.length === 0 || c.tMs - independent[independent.length - 1].tMs >= 300) {
          independent.push(c);
        }
      }
      for (let i = 0; i < independent.length; i++) {
        for (let j = i + 1; j < independent.length; j++) {
          if (
            independent[j].tMs - independent[i].tMs >= 300 &&
            angleDiffDeg(independent[i].bearingRad, independent[j].bearingRad) <= 5
          ) {
            pixel = true;
            break outer;
          }
        }
      }
    }
  }

  return { label, pixel, pairCount, forwardAtLoc, observedAtLoc, repPos, repMs, repOrdinal };
}

/**
 * Evaluate full §5.2 angle/time-at-risk breakdown across 0-20, 20-40, 40+ (plus [40, 60) sensitivity)
 * and paired middle-dip change on the intersection of observable holder-rounds.
 *
 * @param {{
 *   rounds: any[],
 *   teamId?: string | null,
 *   excludeTeamId?: string | null,
 *   side?: 'defender' | 'attacker' | null,
 *   weaponId: string,
 *   depthThresholdM?: number,
 *   usePauseAdjusted?: boolean,
 *   prePlantOnly?: boolean,
 *   leaveHolderOut?: boolean,
 *   strictIntegrity?: boolean,
 *   checkContinuousContacts?: boolean,
 *   locationCell?: [number, number] | null,
 *   locationPolygonMm?: Array<[number, number]> | null
 * }} params
 */
export function summarizeAngleWindows(params) {
  const target = normalizeWeaponId(params.weaponId);
  const side = params.side ?? 'defender';
  const depthThresholdM = params.depthThresholdM ?? DEFAULT_DEPTH_THRESHOLD_M;
  const usePauseAdjusted = params.usePauseAdjusted ?? false;
  const prePlantOnly = params.prePlantOnly ?? false;
  const leaveHolderOut = params.leaveHolderOut ?? false;
  const strictIntegrity = params.strictIntegrity ?? false;
  const checkContinuousContacts = params.checkContinuousContacts ?? true;
  const locationPolygonCm =
    Array.isArray(params.locationPolygonMm) && params.locationPolygonMm.length >= 3
      ? params.locationPolygonMm.map(([x, y]) => [x / 10, y / 10])
      : null;
  const playerSet = Array.isArray(params.players) && params.players.length > 0 ? new Set(params.players) : null;
  const agentSet =
    Array.isArray(params.agents) && params.agents.length > 0
      ? new Set(params.agents.map((a) => String(a).toLowerCase()))
      : null;
  const weaponScope = params.weaponScope ?? 'barrier';
  const hasLocationFilter = Boolean(params.locationCell || locationPolygonCm);

  const stats = {
    '0-20': { start: 0, atRisk: 0, observable: 0, forward: 0, deep: 0, mixed: 0, pixel: 0, firstContact: 0, medianContactMs: null },
    '20-40': { start: 0, atRisk: 0, observable: 0, forward: 0, deep: 0, mixed: 0, pixel: 0, firstContact: 0, medianContactMs: null },
    '40+': { start: 0, atRisk: 0, observable: 0, forward: 0, deep: 0, mixed: 0, pixel: 0, firstContact: 0, medianContactMs: null }
  };
  const fixed40to60 = { atRisk: 0, observable: 0, forward: 0, deep: 0, mixed: 0 };

  let pairedObs01 = 0;
  let pairedFwd0 = 0;
  let pairedFwd1 = 0;
  let neverContact = 0;
  const contactsOut = [];
  const contactTimesByBin = { '0-20': [], '20-40': [], '40+': [] };
  const holdObservations = [];
  const contactEvents = [];

  for (const r of params.rounds ?? []) {
    if (strictIntegrity && (r.timestampReversals ?? 0) > 0) continue;
    const spatialDisabled = Boolean(r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct'));

    const pointMatchesLoc = (pt) => {
      if (!hasLocationFilter) return true;
      if (!pt) return false;
      if (locationPolygonCm) return pointInPolygon(pt, locationPolygonCm);
      if (params.locationCell && r.bounds) {
        const c = pointToCell(pt, r.bounds);
        return c !== null && c[0] === params.locationCell[0] && c[1] === params.locationCell[1];
      }
      return true;
    };

    const built = buildPossessionIntervals(r, target);
    const intervalsByPlayer = new Map();
    for (const iv of built.intervals) {
      if (weaponScope === 'barrier' && !iv.opening) continue;
      const actor = (r.actors ?? []).find((a) => a.id === iv.playerId);
      if (!actor) continue;
      if (side && actor.side !== side) continue;
      if (params.teamId && actor.team !== params.teamId) continue;
      if (params.excludeTeamId && actor.team === params.excludeTeamId) continue;
      if (playerSet && !playerSet.has(actor.id)) continue;
      if (agentSet && !agentSet.has(String(actor.agent).toLowerCase())) continue;
      let entry = intervalsByPlayer.get(iv.playerId);
      if (!entry) {
        entry = { playerId: iv.playerId, actor, spans: [] };
        intervalsByPlayer.set(iv.playerId, entry);
      }
      entry.spans.push(iv);
    }

    const pauses = usePauseAdjusted ? r.livePauseIntervals ?? [] : [];
    const plantCutoff = prePlantOnly && r.plantMs != null ? r.plantMs : Infinity;

    for (const { playerId, actor, spans } of intervalsByPlayer.values()) {
      const rawContacts = extractPlayerWeaponContacts(r, playerId, target, {
        intervals: checkContinuousContacts ? spans : null,
        usePauseAdjusted
      }).filter((c) => !prePlantOnly || r.plantMs == null || c.rawMs < r.plantMs);

      const contacts = hasLocationFilter
        ? rawContacts.filter((c) => !spatialDisabled && pointMatchesLoc(c.actorPos))
        : rawContacts;

      if (weaponScope === 'contact' && contacts.length === 0) {
        continue;
      }

      const effectiveSpans = spans
        .map((sp) => ({
          ...sp,
          startMs: Math.max(0, sp.startMs),
          endMs: Math.min(sp.endMs, plantCutoff)
        }))
        .filter((sp) => sp.endMs > sp.startMs);

      const effectiveSpansAdj = effectiveSpans.map((sp) => ({
        start: usePauseAdjusted ? adjustElapsedForPauses(sp.startMs, pauses) : sp.startMs,
        end: usePauseAdjusted ? adjustElapsedForPauses(sp.endMs, pauses) : sp.endMs
      }));

      const centroids = spatialDisabled
        ? null
        : computeFormationCentroids(r.actors, {
            excludePlayerId: leaveHolderOut ? playerId : null
          });
      const sampleGroups = spatialDisabled
        ? []
        : effectiveSpans.map((sp) => collectHolderSamples(r, playerId, sp, { usePauseAdjusted, prePlantOnly }));

      // First contact attribution (once per holder-round!)
      const first = contacts[0] ?? null;
      if (!first) {
        neverContact++;
      } else {
        const bKey = first.tMs < 20000 ? '0-20' : first.tMs < 40000 ? '20-40' : '40+';
        stats[bKey].firstContact++;
        contactTimesByBin[bKey].push(first.tMs);
        contactsOut.push({
          round: r.key,
          subject: playerId,
          event: first.eventId,
          ms: Math.trunc(first.tMs),
          ordinal: first.ordinal
        });
        if (!spatialDisabled && first.actorPos && isInBoundsCm(first.actorPos, r.bounds)) {
          const cCell = pointToCell(first.actorPos, r.bounds);
          if (cCell) {
            contactEvents.push({
              bin: bKey,
              roundKey: r.key,
              seriesId: r.seriesId,
              gameId: r.gameId,
              playerId,
              agent: actor.agent,
              eventId: first.eventId,
              ms: Math.trunc(first.tMs),
              ordinal: first.ordinal,
              atCm: first.actorPos,
              cell: cCell,
              bounds: r.bounds,
              won: params.teamId ? r.winnerTeamId === params.teamId : false
            });
          }
        }
      }

      const binLabels = {};
      for (const b of TIME_BINS) {
        stats[b.id].start++;
        const atRisk = effectiveSpansAdj.some(
          (sp) => sp.end > sp.start && Math.max(sp.start, b.lo) < Math.min(sp.end, b.hi)
        );
        if (!atRisk) {
          binLabels[b.id] = 'not_at_risk';
          continue;
        }
        stats[b.id].atRisk++;
        const cls = classifyHolderBin({
          sampleGroups,
          centroids,
          lo: b.lo,
          hi: b.hi,
          depthThresholdM,
          locationCell: params.locationCell ?? null,
          locationPolygonCm,
          bounds: r.bounds,
          contacts
        });
        binLabels[b.id] = cls.label;
        if (cls.label !== 'unknown') {
          stats[b.id].observable++;
          stats[b.id][cls.label]++;
          if (cls.pixel) stats[b.id].pixel++;
          if (cls.repPos && r.bounds) {
            const hCell = pointToCell(cls.repPos, r.bounds);
            if (hCell) {
              holdObservations.push({
                bin: b.id,
                roundKey: r.key,
                seriesId: r.seriesId,
                gameId: r.gameId,
                playerId,
                agent: actor.agent,
                label: cls.label,
                pixel: cls.pixel,
                atCm: cls.repPos,
                cell: hCell,
                bounds: r.bounds,
                ms: Math.trunc(cls.repMs),
                ordinal: cls.repOrdinal,
                won: params.teamId ? r.winnerTeamId === params.teamId : false
              });
            }
          }
        }
      }

      // Paired intersection for 0-20 vs 20-40 middle-dip check (§5.2)
      if (
        binLabels['0-20'] !== 'unknown' &&
        binLabels['0-20'] !== 'not_at_risk' &&
        binLabels['20-40'] !== 'unknown' &&
        binLabels['20-40'] !== 'not_at_risk'
      ) {
        pairedObs01++;
        if (binLabels['0-20'] === 'forward') pairedFwd0++;
        if (binLabels['20-40'] === 'forward') pairedFwd1++;
      }

      // Fixed [40, 60) sensitivity bin (§5.2)
      const atRisk4060 = effectiveSpansAdj.some(
        (sp) => sp.end > sp.start && Math.max(sp.start, 40000) < Math.min(sp.end, 60000)
      );
      if (atRisk4060) {
        fixed40to60.atRisk++;
        const cls4060 = classifyHolderBin({
          sampleGroups,
          centroids,
          lo: 40000,
          hi: 60000,
          depthThresholdM,
          locationCell: params.locationCell ?? null,
          locationPolygonCm,
          bounds: r.bounds,
          contacts
        });
        if (cls4060.label !== 'unknown') {
          fixed40to60.observable++;
          fixed40to60[cls4060.label]++;
        }
      }
    }
  }

  const medianOf = (arr) => {
    if (arr.length === 0) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 === 1 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  };

  const windows = TIME_BINS.map((b) => ({
    bin: b.id,
    ...stats[b.id],
    medianContactMs: medianOf(contactTimesByBin[b.id])
  }));

  const rawMidDipPp =
    stats['0-20'].observable > 0 && stats['20-40'].observable > 0
      ? 100 * (stats['20-40'].forward / stats['20-40'].observable - stats['0-20'].forward / stats['0-20'].observable)
      : null;

  const pairedMidDipPp =
    pairedObs01 > 0 ? 100 * ((pairedFwd1 - pairedFwd0) / pairedObs01) : null;

  return {
    windows,
    fixed40to60,
    rawMidDipPp,
    pairedMidDipPp,
    pairedObservable01: pairedObs01,
    contacts: contactsOut,
    neverContact,
    holdObservations,
    contactEvents
  };
}

export { summarizeFirstContacts };
