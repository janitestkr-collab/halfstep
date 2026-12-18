// Spatial quality ladder, sampling-rate inference, and bounds quarantine (§2.3, §3.2).

import { cmToMm, roundHalfAwayFromZero } from '../contracts/canonical.mjs';

export const OOB_DISABLE_THRESHOLD = 0.02; // >2% of a game's ok origins out of bounds disables spatial layers
const VIEW_NORM_EPS = 1e-6;
const INTERP_TOLERANCE_CM = 2.0;

/**
 * Compute exact median of an array of finite positive numbers.
 * @param {number[]} values
 * @returns {number | null}
 */
export function medianPositive(values) {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = clean.length >> 1;
  return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

/**
 * Infer per-game sampling rate Δ, nominal Hz (1 or 5), and span cap `max(500, 1.2Δ)` (§3.2).
 * @param {number[]} pairedSpansMs
 * @param {{ eventName?: string }} [opts]
 */
export function inferGameSampling(pairedSpansMs, opts = {}) {
  const validSpans = (pairedSpansMs ?? []).filter((v) => Number.isFinite(v) && v > 0);
  const medianDeltaMs = medianPositive(validSpans);
  const eventLower = String(opts.eventName ?? '').toLowerCase();
  const expectedOneHz = eventLower.includes('vct americas') && eventLower.includes('2025');

  let hz = null;
  let capMs = 500;
  let disagreement = false;

  if (medianDeltaMs !== null) {
    hz = medianDeltaMs >= 600 ? 1 : 5;
    capMs = Math.max(500, 1.2 * medianDeltaMs);
    if (expectedOneHz && hz !== 1) disagreement = true;
  } else if (expectedOneHz) {
    hz = 1;
    capMs = 1200;
  }

  const lowConfidence = validSpans.length < 20 || disagreement || medianDeltaMs === null;
  return {
    pairCount: validSpans.length,
    medianDeltaMs,
    hz,
    capMs,
    lowConfidence,
    disagreement,
    isOneHz: hz === 1
  };
}

/**
 * Check whether an XY point in cm lies inside inclusive map bounds (no clamping!).
 * @param {{ x: number, y: number } | null | undefined} xy
 * @param {{ min: { x: number, y: number }, max: { x: number, y: number } } | null | undefined} bounds
 * @returns {boolean}
 */
export function isInBoundsCm(xy, bounds) {
  if (!xy || !bounds || !bounds.min || !bounds.max) return false;
  if (!Number.isFinite(xy.x) || !Number.isFinite(xy.y)) return false;
  if (
    !Number.isFinite(bounds.min.x) ||
    !Number.isFinite(bounds.min.y) ||
    !Number.isFinite(bounds.max.x) ||
    !Number.isFinite(bounds.max.y)
  ) {
    return false;
  }
  return xy.x >= bounds.min.x && xy.x <= bounds.max.x && xy.y >= bounds.min.y && xy.y <= bounds.max.y;
}

function isFiniteVec3(v) {
  return v != null && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function vec3Norm(v) {
  return Math.hypot(v.x, v.y, v.z);
}

/**
 * Verify component-wise linear interpolation audit for an `ok` supplement row (§3.2).
 * Expected weight w = -before.offset_ms / (after.offset_ms - before.offset_ms).
 * @param {any} row
 */
export function auditOkInterpolation(row) {
  const b = row?.frame_before;
  const a = row?.frame_after;
  const interp = row?.interpolated;
  if (!b || !a || !interp) return { ok: false, reason: 'missing_frames' };
  if (!Number.isFinite(b.offset_ms) || !Number.isFinite(a.offset_ms)) {
    return { ok: false, reason: 'nonfinite_offsets' };
  }
  const span = a.offset_ms - b.offset_ms;
  if (span <= 0 || b.offset_ms > 0 || a.offset_ms < 0) {
    return { ok: false, reason: 'non_bracketing_offsets' };
  }
  if (!isFiniteVec3(b.position) || !isFiniteVec3(a.position) || !isFiniteVec3(interp.position)) {
    return { ok: false, reason: 'nonfinite_position' };
  }
  const expectedWeight = -b.offset_ms / span;
  const ex = b.position.x + expectedWeight * (a.position.x - b.position.x);
  const ey = b.position.y + expectedWeight * (a.position.y - b.position.y);
  const ez = b.position.z + expectedWeight * (a.position.z - b.position.z);
  const diff = Math.hypot(interp.position.x - ex, interp.position.y - ey, interp.position.z - ez);
  return {
    ok: diff <= INTERP_TOLERANCE_CM,
    expectedWeight,
    positionDiffCm: diff,
    spanMs: span
  };
}

/**
 * Convert raw cm/unit pose into canonical v1 Pose (mm, ppm view, mm/s velocity).
 * @param {{
 *   pos?: { x: number, y: number, z?: number } | null,
 *   view?: { x: number, y: number, z: number } | null,
 *   vel?: { x: number, y: number, z: number } | null,
 *   hz: 1 | 5 | null,
 *   q: string
 * }} params
 */
export function toCanonicalPose({ pos, view, vel, hz, q }) {
  let xy = null;
  let zMm = null;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    xy = [cmToMm(pos.x), cmToMm(pos.y)];
    if (Number.isFinite(pos.z)) zMm = cmToMm(pos.z);
  }
  let viewPpm = null;
  if (isFiniteVec3(view)) {
    const n = vec3Norm(view);
    if (n >= VIEW_NORM_EPS) {
      viewPpm = [
        roundHalfAwayFromZero((view.x / n) * 1_000_000),
        roundHalfAwayFromZero((view.y / n) * 1_000_000),
        roundHalfAwayFromZero((view.z / n) * 1_000_000)
      ];
    }
  }
  let velocityMmS = null;
  if (isFiniteVec3(vel)) {
    velocityMmS = [cmToMm(vel.x), cmToMm(vel.y), cmToMm(vel.z)];
  }
  return { xy, zMm, viewPpm, velocityMmS, hz: hz === 1 || hz === 5 ? hz : null, q };
}

/**
 * Apply the §3.2 spatial quality ladder to a GRID cast + matched supplement row.
 * Never promotes a degraded row, never substitutes stale GRID XY silently, never clamps outliers.
 *
 * @param {{
 *   cast: {
 *     seriesId: string,
 *     gameId: string,
 *     eventId: string,
 *     playerId: string,
 *     ability: string | null,
 *     occurredAt: string,
 *     tMs: number,
 *     roundStartMs?: number,
 *     roundEndMs?: number,
 *     phaseBoundaryMs?: number
 *   },
 *   supplementRow: any | null,
 *   duplicateJoin?: boolean,
 *   sampling: ReturnType<typeof inferGameSampling>,
 *   bounds: { min: { x: number, y: number }, max: { x: number, y: number } } | null,
 *   strictSpanCap?: boolean
 * }} input
 */
export function evaluateCastQuality(input) {
  const { cast, supplementRow, duplicateJoin, sampling, bounds } = input;
  const hz = sampling?.hz ?? null;
  const capMs = sampling?.capMs ?? 500;
  const strictSpanCap = input.strictSpanCap ?? true;

  // Exact identity join check (§3.2)
  if (!supplementRow || duplicateJoin) {
    return {
      q: 'unmatched',
      pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'unmatched' }),
      rawPosCm: null,
      rawView: null,
      rawVelCmS: null,
      frameBefore: null,
      frameAfter: null,
      hollow: false,
      outOfBounds: false,
      eligibleForHardHotspot: false,
      eligibleForFitting: false,
      reason: duplicateJoin ? 'duplicate_supplement_event_id' : 'no_supplement_match'
    };
  }

  const identityMatch =
    supplementRow.in_grid === true &&
    String(supplementRow.grid_event_id ?? '') === String(cast.eventId) &&
    String(supplementRow.series_id ?? '') === String(cast.seriesId) &&
    String(supplementRow.game_id ?? '') === String(cast.gameId) &&
    String(supplementRow.player_id ?? '') === String(cast.playerId) &&
    (cast.ability == null ||
      supplementRow.ability == null ||
      String(supplementRow.ability) === String(cast.ability)) &&
    String(supplementRow.occurred_at ?? '') === String(cast.occurredAt);

  if (!identityMatch) {
    return {
      q: 'unmatched',
      pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'unmatched' }),
      rawPosCm: null,
      rawView: null,
      rawVelCmS: null,
      frameBefore: null,
      frameAfter: null,
      hollow: false,
      outOfBounds: false,
      eligibleForHardHotspot: false,
      eligibleForFitting: false,
      reason: 'supplement_identity_mismatch'
    };
  }

  const rawFlag = String(supplementRow.quality ?? 'missing_both');
  const before = supplementRow.frame_before ?? null;
  const after = supplementRow.frame_after ?? null;
  const interp = supplementRow.interpolated ?? null;

  const withinRound = (offsetMs) => {
    if (!Number.isFinite(offsetMs)) return false;
    const tSample = cast.tMs + offsetMs;
    if (cast.roundStartMs != null && tSample < cast.roundStartMs) return false;
    if (cast.roundEndMs != null && tSample > cast.roundEndMs) return false;
    return true;
  };

  if (rawFlag === 'ok') {
    const validBrackets =
      before &&
      after &&
      Number.isFinite(before.offset_ms) &&
      Number.isFinite(after.offset_ms) &&
      before.offset_ms <= 0 &&
      after.offset_ms >= 0 &&
      after.offset_ms - before.offset_ms > 0;
    const framesInRound = validBrackets && withinRound(before.offset_ms) && withinRound(after.offset_ms);
    const spanMs = validBrackets ? after.offset_ms - before.offset_ms : Infinity;
    const spanOk = !strictSpanCap || spanMs <= capMs;
    const hasPos = interp && isFiniteVec3(interp.position);
    const hasView = interp && isFiniteVec3(interp.view) && vec3Norm(interp.view) >= VIEW_NORM_EPS;

    if (!validBrackets || !framesInRound || !hasPos || !hasView || !spanOk) {
      const degradeQ = !spanOk || !framesInRound ? 'gap_exceeded' : 'invalid';
      return {
        q: degradeQ,
        pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: degradeQ }),
        rawPosCm: null,
        rawView: null,
        rawVelCmS: null,
        frameBefore: before,
        frameAfter: after,
        hollow: false,
        outOfBounds: false,
        eligibleForHardHotspot: false,
        eligibleForFitting: false,
        reason: !validBrackets
          ? 'ok_pose_invalid'
          : !framesInRound
            ? 'ok_frame_outside_round'
            : !spanOk
              ? 'ok_span_exceeds_cap'
              : 'ok_pose_invalid'
      };
    }

    const inBounds = bounds ? isInBoundsCm(interp.position, bounds) : true;
    if (!inBounds) {
      return {
        q: 'invalid',
        pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'invalid' }),
        rawPosCm: interp.position,
        rawView: interp.view,
        rawVelCmS: interp.velocity ?? null,
        frameBefore: before,
        frameAfter: after,
        hollow: false,
        outOfBounds: true,
        eligibleForHardHotspot: false,
        eligibleForFitting: false,
        reason: 'out_of_bounds'
      };
    }

    return {
      q: 'ok',
      pose: toCanonicalPose({
        pos: interp.position,
        view: interp.view,
        vel: interp.velocity ?? null,
        hz,
        q: 'ok'
      }),
      rawPosCm: interp.position,
      rawView: interp.view,
      rawVelCmS: interp.velocity ?? null,
      frameBefore: before,
      frameAfter: after,
      hollow: false,
      outOfBounds: false,
      eligibleForHardHotspot: true,
      eligibleForFitting: true,
      reason: null
    };
  }

  if (rawFlag === 'gap_exceeded') {
    // Ignore interpolation entirely. Nearest in-limit, same-round frame by |offset|, earlier on ties.
    const candidates = [];
    if (before && Number.isFinite(before.offset_ms) && Math.abs(before.offset_ms) <= capMs && withinRound(before.offset_ms) && isFiniteVec3(before.position)) {
      candidates.push({ frame: before, absOff: Math.abs(before.offset_ms), order: 0 });
    }
    if (after && Number.isFinite(after.offset_ms) && Math.abs(after.offset_ms) <= capMs && withinRound(after.offset_ms) && isFiniteVec3(after.position)) {
      candidates.push({ frame: after, absOff: Math.abs(after.offset_ms), order: 1 });
    }
    candidates.sort((x, y) => (x.absOff !== y.absOff ? x.absOff - y.absOff : x.order - y.order));
    const chosen = candidates[0]?.frame ?? null;
    const inBounds = chosen && bounds ? isInBoundsCm(chosen.position, bounds) : Boolean(chosen);
    return {
      q: 'gap_exceeded',
      pose: toCanonicalPose({
        pos: inBounds ? chosen.position : null,
        view: inBounds ? chosen.view : null,
        vel: inBounds ? chosen.velocity : null,
        hz,
        q: 'gap_exceeded'
      }),
      rawPosCm: inBounds ? chosen.position : null,
      rawView: inBounds ? chosen.view : null,
      rawVelCmS: inBounds ? chosen.velocity : null,
      frameBefore: before,
      frameAfter: after,
      hollow: Boolean(inBounds),
      outOfBounds: Boolean(chosen && !inBounds),
      eligibleForHardHotspot: false,
      eligibleForFitting: false,
      reason: inBounds ? 'gap_exceeded_hollow' : 'gap_exceeded_no_in_limit_frame'
    };
  }

  if (rawFlag === 'missing_after') {
    // Extrapolate pos = before.pos + vel * (-offset_ms / 1000) if before is recent and within round/phase
    const canExtrap =
      before &&
      Number.isFinite(before.offset_ms) &&
      before.offset_ms <= 0 &&
      -before.offset_ms <= capMs &&
      withinRound(before.offset_ms) &&
      isFiniteVec3(before.position) &&
      isFiniteVec3(before.velocity);

    if (canExtrap) {
      const dtSec = -before.offset_ms / 1000;
      const extrapPos = {
        x: before.position.x + before.velocity.x * dtSec,
        y: before.position.y + before.velocity.y * dtSec,
        z: before.position.z + before.velocity.z * dtSec
      };
      const inBounds = bounds ? isInBoundsCm(extrapPos, bounds) : true;
      return {
        q: 'missing_after',
        pose: toCanonicalPose({
          pos: inBounds ? extrapPos : null,
          view: inBounds ? before.view : null,
          vel: inBounds ? before.velocity : null,
          hz,
          q: 'missing_after'
        }),
        rawPosCm: inBounds ? extrapPos : null,
        rawView: inBounds ? before.view : null,
        rawVelCmS: inBounds ? before.velocity : null,
        frameBefore: before,
        frameAfter: null,
        hollow: Boolean(inBounds),
        outOfBounds: !inBounds,
        eligibleForHardHotspot: false,
        eligibleForFitting: false,
        reason: inBounds ? 'missing_after_extrapolated' : 'out_of_bounds'
      };
    }

    return {
      q: 'missing_after',
      pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'missing_after' }),
      rawPosCm: null,
      rawView: null,
      rawVelCmS: null,
      frameBefore: before,
      frameAfter: null,
      hollow: false,
      outOfBounds: false,
      eligibleForHardHotspot: false,
      eligibleForFitting: false,
      reason: 'missing_after_beyond_cap'
    };
  }

  if (rawFlag === 'missing_before') {
    // Recent after within round/phase may supply a hollow observed sample only; never backfill across a round
    const canObserve =
      after &&
      Number.isFinite(after.offset_ms) &&
      after.offset_ms >= 0 &&
      after.offset_ms <= capMs &&
      withinRound(after.offset_ms) &&
      isFiniteVec3(after.position);

    if (canObserve) {
      const inBounds = bounds ? isInBoundsCm(after.position, bounds) : true;
      return {
        q: 'missing_before',
        pose: toCanonicalPose({
          pos: inBounds ? after.position : null,
          view: inBounds ? after.view : null,
          vel: inBounds ? after.velocity : null,
          hz,
          q: 'missing_before'
        }),
        rawPosCm: inBounds ? after.position : null,
        rawView: inBounds ? after.view : null,
        rawVelCmS: inBounds ? after.velocity : null,
        frameBefore: null,
        frameAfter: after,
        hollow: Boolean(inBounds),
        outOfBounds: !inBounds,
        eligibleForHardHotspot: false,
        eligibleForFitting: false,
        reason: inBounds ? 'missing_before_hollow' : 'out_of_bounds'
      };
    }

    return {
      q: 'missing_before',
      pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'missing_before' }),
      rawPosCm: null,
      rawView: null,
      rawVelCmS: null,
      frameBefore: null,
      frameAfter: after,
      hollow: false,
      outOfBounds: false,
      eligibleForHardHotspot: false,
      eligibleForFitting: false,
      reason: 'missing_before_beyond_cap'
    };
  }

  // missing_both or unknown
  return {
    q: 'missing_both',
    pose: toCanonicalPose({ pos: null, view: null, vel: null, hz, q: 'missing_both' }),
    rawPosCm: null,
    rawView: null,
    rawVelCmS: null,
    frameBefore: null,
    frameAfter: null,
    hollow: false,
    outOfBounds: false,
    eligibleForHardHotspot: false,
    eligibleForFitting: false,
    reason: 'missing_both'
  };
}

/**
 * Evaluate whether a game's out-of-bounds rate on `ok` origins exceeds the 2% threshold (§2.3).
 * @param {number} okTotal
 * @param {number} okOutOfBounds
 */
export function evaluateGameBoundsGate(okTotal, okOutOfBounds) {
  const rate = okTotal > 0 ? okOutOfBounds / okTotal : 0;
  return {
    okTotal,
    okOutOfBounds,
    oobRate: rate,
    spatialDisabled: okTotal > 0 && rate > OOB_DISABLE_THRESHOLD
  };
}
