/**
 * Monotonic 60fps playback cursor and §7 interpolation guard (Halfstep v2).
 * - Binary search per-player observation arrays on seek.
 * - Uses classifySegment() from scene.mjs as single source of truth for continuity vs gap vs non-gap breaks.
 * - Handles local/replay.mjs post-gap re-entry samples (gap:true with valid xy) cleanly.
 * - Strict binary search in stepEvent() so 1–19 ms adjacent events are never skipped.
 * - Preserves integer ms precision, enforces prefers-reduced-motion single-beat step, and locks on expiry.
 */

import {
  MAX_INTERP_GAP_MS as SCENE_MAX_INTERP_GAP_MS,
  MAX_INTERP_SPEED_MPS as SCENE_MAX_INTERP_SPEED_MPS,
  HOLLOW_HOLD_MS as SCENE_HOLLOW_HOLD_MS,
  findSampleIndex as sceneFindSampleIndex,
  classifySegment,
  hasValidXy,
} from './scene.mjs';

export const MAX_INTERP_GAP_MS = SCENE_MAX_INTERP_GAP_MS;
export const MAX_INTERP_SPEED_MPS = SCENE_MAX_INTERP_SPEED_MPS;
export const HOLLOW_HOLD_MS = SCENE_HOLLOW_HOLD_MS;

export function findSampleIndex(arr, tMs) {
  return sceneFindSampleIndex(arr, tMs);
}

/**
 * Index a Round's samples by player for O(log n) binary search at 60fps.
 * Uses classifySegment() so only genuine live telemetry gaps are recorded in gaps[].
 *
 * @param {any} round
 * @param {{ deathByPlayer?: Map<string, { ms: number }> | null, plantMs?: number | null }} [options]
 */
export function indexRoundSamples(round, options = {}) {
  const byPlayer = new Map();
  if (!round) return { byPlayer, gaps: [], beats: [] };

  for (const s of round.samples ?? []) {
    let arr = byPlayer.get(s.player);
    if (!arr) {
      arr = [];
      byPlayer.set(s.player, arr);
    }
    arr.push(s);
  }

  const deathByPlayer = options.deathByPlayer ?? null;
  const plantMs = options.plantMs ?? null;
  const gaps = [];

  for (const [player, arr] of byPlayer.entries()) {
    const deathMs = deathByPlayer?.get(player)?.ms ?? null;
    const segCtx = { deathMs, plantMs, roundEndMs: round.end };

    let openGapStartMs = null;
    let lastValidSample = null;

    for (let i = 0; i < arr.length; i += 1) {
      const curr = arr[i];
      const currValid = hasValidXy(curr);

      if (!currValid) {
        if (openGapStartMs === null && lastValidSample && lastValidSample.ms >= 0) {
          const seg = classifySegment(lastValidSample, curr, segCtx);
          if (seg.isGap) {
            openGapStartMs = lastValidSample.ms;
          }
        }
        continue;
      }

      if (openGapStartMs !== null) {
        if (curr.ms > openGapStartMs && curr.alive === true) {
          gaps.push({ player, startMs: openGapStartMs, endMs: curr.ms });
        }
        openGapStartMs = null;
      } else if (lastValidSample && lastValidSample.ms >= 0) {
        const seg = classifySegment(lastValidSample, curr, segCtx);
        if (seg.isGap) {
          gaps.push({ player, startMs: lastValidSample.ms, endMs: curr.ms });
        }
      }

      lastValidSample = curr;
    }
  }

  return {
    byPlayer,
    gaps,
    beats: round.beats ?? [],
  };
}

/**
 * Evaluate a player's pose at exact timestamp tMs under strict §7 guards.
 * Preserves legacy status values ('interpolated'|'observed'|'hollow'|'gap'|'absent')
 * while exposing exact break vs genuine-gap classification via { reason, isGap }.
 *
 * @param {Array<any>} arr
 * @param {number} tMs
 * @param {{
 *   observedOnly?: boolean,
 *   deathMs?: number | null,
 *   plantMs?: number | null,
 *   roundEndMs?: number | null,
 *   isOccluded?: (prev: any, next: any) => boolean,
 * }} [options]
 */
export function samplePlayerAt(arr, tMs, options = {}) {
  const {
    observedOnly = false,
    deathMs = null,
    plantMs = null,
    roundEndMs = null,
    isOccluded = null,
  } = options;

  if (!arr || arr.length === 0) {
    return { status: 'absent', xy: null, alive: false, reason: 'no_samples', isGap: false };
  }
  const idx = findSampleIndex(arr, tMs);
  if (idx < 0) {
    return { status: 'absent', xy: null, alive: true, reason: 'before_first_sample', isGap: false };
  }
  const prev = arr[idx];
  const next = idx + 1 < arr.length ? arr[idx + 1] : null;
  const alive = prev.alive === null || prev.alive === undefined ? null : prev.alive !== false;

  // Empty gap marker (no valid xy, e.g. R1 +8.5 s)
  if (!hasValidXy(prev)) {
    let beforeGap = null;
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (hasValidXy(arr[i])) {
        beforeGap = arr[i];
        break;
      }
    }
    const crossedBoundary = beforeGap && (
      (beforeGap.ms < 0 && tMs >= 0)
      || (plantMs != null && beforeGap.ms < plantMs && tMs >= plantMs)
      || (deathMs != null && tMs >= deathMs)
    );
    if (beforeGap && !crossedBoundary && tMs - beforeGap.ms <= HOLLOW_HOLD_MS) {
      return {
        status: 'hollow',
        xy: beforeGap.xy,
        alive: beforeGap.alive !== false,
        reason: prev.gap ? 'explicit_gap' : 'missing_xy',
        isGap: false,
      };
    }
    return {
      status: 'gap',
      xy: null,
      alive: prev.alive !== false,
      reason: prev.gap ? 'explicit_gap' : 'missing_xy',
      isGap: true,
    };
  }

  // Exact timestamp hit (including valid local/replay.mjs post-gap re-entry samples with gap:true + valid xy)
  if (prev.ms === tMs) {
    return {
      status: 'observed',
      xy: prev.xy,
      alive: alive === null ? true : alive,
      reason: prev.alive == null ? 'unknown_life' : (prev.gap ? 'reentry_observed' : 'observed'),
      isGap: false,
    };
  }

  // Classify segment (prev -> next) using the single source of truth
  const seg = classifySegment(prev, next, {
    observedOnly,
    deathMs,
    plantMs,
    roundEndMs,
    isOccluded,
  });

  if (seg.continuous) {
    const u = (tMs - prev.ms) / seg.dtMs;
    return {
      status: 'interpolated',
      xy: [
        prev.xy[0] + (next.xy[0] - prev.xy[0]) * u,
        prev.xy[1] + (next.xy[1] - prev.xy[1]) * u,
      ],
      alive: true,
      reason: 'continuous',
      isGap: false,
    };
  }

  // Observed-only mode holds exact observed pose up to 500 ms without interpolating
  const crossedBoundary = (
    (prev.ms < 0 && tMs >= 0)
    || (plantMs != null && prev.ms < plantMs && tMs >= plantMs)
    || (deathMs != null && tMs >= deathMs)
  );

  if (observedOnly) {
    if (!crossedBoundary && tMs - prev.ms <= HOLLOW_HOLD_MS) {
      return {
        status: 'observed',
        xy: prev.xy,
        alive: prev.alive !== false,
        reason: 'observed_only',
        isGap: false,
      };
    }
    return {
      status: 'gap',
      xy: null,
      alive: prev.alive !== false,
      reason: seg.isGap ? seg.reason : 'observed_only',
      isGap: seg.isGap,
    };
  }

  // Non-continuous segment: hold hollow for <= 500 ms unless a hard boundary was crossed
  if (!crossedBoundary && tMs - prev.ms <= HOLLOW_HOLD_MS) {
    return {
      status: 'hollow',
      xy: prev.xy,
      alive: prev.alive !== false,
      reason: seg.reason,
      isGap: false,
    };
  }

  return {
    status: 'gap',
    xy: null,
    alive: prev.alive !== false,
    reason: seg.reason,
    isGap: seg.isGap,
  };
}

/**
 * Format signed elapsed ms relative to barrier ("0:00", "-4.2 s", "+12.4 s").
 * When precisionMs is true, shows integer milliseconds for nearby-event disambiguation.
 *
 * @param {number} ms
 * @param {{ precisionMs?: boolean }} [options]
 */
export function formatElapsedMs(ms, { precisionMs = false } = {}) {
  const intMs = Math.trunc(ms);
  if (precisionMs) {
    if (intMs === 0) return '0.000 s';
    const sign = intMs < 0 ? '-' : '+';
    return `${sign}${(Math.abs(intMs) / 1000).toFixed(3)} s`;
  }
  if (Math.abs(intMs) < 50) return '0:00';
  const sign = intMs < 0 ? '-' : '+';
  const absSec = Math.abs(intMs) / 1000;
  return `${sign}${absSec.toFixed(1)} s`;
}

/**
 * Binary search for smallest index i with sorted[i] > target. Returns -1 if none.
 * @param {number[]} sorted
 * @param {number} target
 */
function findNextStrictIndex(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] > target) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

/**
 * Binary search for largest index i with sorted[i] < target. Returns -1 if none.
 * @param {number[]} sorted
 * @param {number} target
 */
function findPrevStrictIndex(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function extractBeatTimes(round, events) {
  const set = new Set();
  if (Number.isFinite(round.start)) set.add(Math.trunc(round.start));
  if (round.start <= 0 && round.end >= 0) set.add(0);
  if (Number.isFinite(round.end)) set.add(Math.trunc(round.end));

  if (events) {
    if (Array.isArray(events.tickMs)) {
      for (const ms of events.tickMs) {
        if (Number.isFinite(ms)) set.add(Math.trunc(ms));
      }
    } else if (Array.isArray(events.events)) {
      for (const ev of events.events) {
        if (Number.isFinite(ev?.ms)) set.add(Math.trunc(ev.ms));
      }
    } else if (Array.isArray(events)) {
      for (const item of events) {
        const ms = typeof item === 'number' ? item : (item?.ms ?? item?.ref?.ms);
        if (Number.isFinite(ms)) set.add(Math.trunc(ms));
      }
    }
  } else {
    for (const c of round.casts ?? []) {
      if (Number.isFinite(c?.ref?.ms)) set.add(Math.trunc(c.ref.ms));
    }
    for (const b of round.beats ?? []) {
      if (Number.isFinite(b?.ref?.ms)) set.add(Math.trunc(b.ref.ms));
    }
  }

  return [...set].sort((a, b) => a - b);
}

/**
 * Monotonic playback clock controller with integer ms precision.
 */
export function createPlaybackCursor({ onTick, reducedMotion = false } = {}) {
  let startMs = -15000;
  let endMs = 48000;
  let currentMs = 0;
  let accumMs = 0;
  let playing = false;
  let locked = false;
  let speed = 1;
  let skipGaps = false;
  let gapRanges = [];
  let beatTimes = [0];
  let rafId = null;
  let lastPerfMs = 0;

  function clampInt(ms) {
    const truncated = Math.trunc(Math.round(ms));
    return Math.min(endMs, Math.max(startMs, truncated));
  }

  function applyGapSkip(ms) {
    if (!skipGaps) return ms;
    for (const g of gapRanges) {
      if (ms > g.startMs + HOLLOW_HOLD_MS && ms < g.endMs) {
        return g.endMs;
      }
    }
    return ms;
  }

  function cancelPendingRaf() {
    if (rafId != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  }

  function stepFrame(perfNow) {
    if (!playing || locked || reducedMotion || endMs <= startMs) {
      playing = false;
      rafId = null;
      return;
    }
    if (lastPerfMs === 0) lastPerfMs = perfNow;
    const dt = Math.min(100, Math.max(0, perfNow - lastPerfMs));
    lastPerfMs = perfNow;

    let nextFloat = accumMs + dt * speed;
    nextFloat = applyGapSkip(nextFloat);
    const nextInt = Math.trunc(nextFloat);

    if (nextInt >= endMs) {
      accumMs = endMs;
      currentMs = endMs;
      playing = false;
      rafId = null;
      onTick?.(currentMs, playing);
      return;
    }
    accumMs = nextFloat;
    currentMs = Math.max(startMs, nextInt);
    onTick?.(currentMs, playing);
    rafId = requestAnimationFrame(stepFrame);
  }

  return {
    configure(round, { cueMs = null, focalPlayer = null, events = null } = {}) {
      if (locked || !round) return;
      startMs = Math.trunc(round.start);
      endMs = Math.trunc(round.end);
      const indexed = indexRoundSamples(round, {
        deathByPlayer: events?.deathByPlayer ?? null,
        plantMs: events?.plantMs ?? null,
      });
      gapRanges = focalPlayer
        ? indexed.gaps.filter((g) => g.player === focalPlayer)
        : indexed.gaps;
      beatTimes = extractBeatTimes(round, events);

      const nextMs = cueMs != null ? clampInt(cueMs) : clampInt(currentMs);
      currentMs = nextMs;
      accumMs = nextMs;
      onTick?.(currentMs, playing);
    },

    reset({ lock = false } = {}) {
      playing = false;
      cancelPendingRaf();
      lastPerfMs = 0;
      startMs = 0;
      endMs = 0;
      currentMs = 0;
      accumMs = 0;
      gapRanges = [];
      beatTimes = [];
      if (lock) {
        locked = true;
        speed = 1;
        skipGaps = false;
      }
      onTick?.(currentMs, playing);
    },

    setLocked(enabled) {
      locked = Boolean(enabled);
      if (locked && playing) {
        this.pause();
      }
    },

    seek(ms) {
      if (locked || endMs <= startMs || !Number.isFinite(ms)) return;
      currentMs = clampInt(ms);
      accumMs = currentMs;
      onTick?.(currentMs, playing);
    },

    nudge(deltaMs) {
      if (locked || endMs <= startMs || !Number.isFinite(deltaMs)) return;
      currentMs = clampInt(currentMs + deltaMs);
      accumMs = currentMs;
      onTick?.(currentMs, playing);
    },

    stepEvent(direction = 1) {
      if (locked || beatTimes.length === 0) return;
      const idx = direction > 0
        ? findNextStrictIndex(beatTimes, currentMs)
        : findPrevStrictIndex(beatTimes, currentMs);
      if (idx >= 0) {
        currentMs = beatTimes[idx];
        accumMs = currentMs;
      }
      onTick?.(currentMs, playing);
    },

    play() {
      if (locked || endMs <= startMs) return;
      if (reducedMotion) {
        // Under prefers-reduced-motion, do not autoplay continuously; step to next beat cleanly.
        this.stepEvent(1);
        return;
      }
      if (currentMs >= endMs) {
        currentMs = startMs;
        accumMs = startMs;
      }
      if (playing) return;
      playing = true;
      lastPerfMs = 0;
      onTick?.(currentMs, playing);
      if (typeof requestAnimationFrame !== 'undefined') {
        rafId = requestAnimationFrame(stepFrame);
      }
    },

    pause() {
      playing = false;
      cancelPendingRaf();
      lastPerfMs = 0;
      onTick?.(currentMs, playing);
    },

    togglePlay() {
      if (locked || endMs <= startMs) {
        if (playing) this.pause();
        return;
      }
      if (playing) this.pause();
      else this.play();
    },

    setSpeed(nextSpeed) {
      if (locked) return;
      if ([0.25, 1, 2].includes(nextSpeed)) {
        speed = nextSpeed;
        onTick?.(currentMs, playing);
      }
    },

    setSkipGaps(enabled) {
      if (locked) return;
      skipGaps = Boolean(enabled);
      onTick?.(currentMs, playing);
    },

    setReducedMotion(enabled) {
      reducedMotion = Boolean(enabled);
      if (reducedMotion && playing) this.pause();
    },

    getState() {
      return { startMs, endMs, currentMs, playing, locked, speed, skipGaps, beatTimes, gapRanges };
    },
  };
}
