/**
 * Monotonic 60fps playback cursor and §7.3 interpolation guard.
 * - Binary search per-player observation arrays on seek.
 * - Interpolate ONLY within continuous known life when adjacent samples are <= 2000 ms apart
 *   and speed <= 9 m/s, never across gaps, deaths, phase changes, or barrier boundary.
 * - Hold last sample hollow for <= 500 ms, then hide and mark "gap".
 * - Supports Skip gaps, observed-only mode, 0.25x / 1x / 2x speeds, +-1s step, reduced-motion.
 */

export const MAX_INTERP_GAP_MS = 2000;
export const MAX_INTERP_SPEED_MPS = 9;
export const HOLLOW_HOLD_MS = 500;

/**
 * Index a Round's samples by player for O(log n) binary search at 60fps.
 */
export function indexRoundSamples(round) {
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

  // Compute explicit gap windows (> 2s or gap: true) for the focal actor or overall timeline
  const gaps = [];
  for (const [player, arr] of byPlayer.entries()) {
    for (let i = 0; i < arr.length; i += 1) {
      const curr = arr[i];
      if (curr.gap) {
        const prev = i > 0 ? arr[i - 1] : null;
        const next = i + 1 < arr.length ? arr[i + 1] : null;
        if (prev && next && prev.ms >= 0) {
          gaps.push({ player, startMs: prev.ms, endMs: next.ms });
        }
      } else if (i > 0 && !arr[i - 1].gap && arr[i - 1].ms >= 0 && curr.ms - arr[i - 1].ms > MAX_INTERP_GAP_MS) {
        gaps.push({ player, startMs: arr[i - 1].ms, endMs: curr.ms });
      }
    }
  }

  return {
    byPlayer,
    gaps,
    beats: round.beats ?? [],
  };
}

/**
 * Binary search for largest index with arr[idx].ms <= tMs.
 */
export function findSampleIndex(arr, tMs) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].ms <= tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Evaluate a player's pose at exact timestamp tMs under strict §7.3 guards.
 * Returns { status: 'interpolated'|'observed'|'hollow'|'gap'|'absent', xy: [xMm,yMm]|null, alive: boolean }
 */
export function samplePlayerAt(arr, tMs, { observedOnly = false } = {}) {
  if (!arr || arr.length === 0) {
    return { status: 'absent', xy: null, alive: false };
  }
  const idx = findSampleIndex(arr, tMs);
  if (idx < 0) {
    return { status: 'absent', xy: null, alive: true };
  }
  const prev = arr[idx];
  const next = idx + 1 < arr.length ? arr[idx + 1] : null;

  // Explicit gap marker
  if (prev.gap || !prev.xy) {
    // Check if there was a valid sample right before the gap within 500ms
    const beforeGap = idx > 0 ? arr[idx - 1] : null;
    if (beforeGap && !beforeGap.gap && beforeGap.xy && tMs - beforeGap.ms <= HOLLOW_HOLD_MS) {
      return { status: 'hollow', xy: beforeGap.xy, alive: beforeGap.alive !== false };
    }
    return { status: 'gap', xy: null, alive: prev.alive !== false };
  }

  // Exact timestamp hit
  if (prev.ms === tMs) {
    return { status: 'observed', xy: prev.xy, alive: prev.alive !== false };
  }

  // Observed-only mode: hold exact sample up to 500ms, then gap
  if (observedOnly) {
    if (tMs - prev.ms <= HOLLOW_HOLD_MS) {
      return { status: 'observed', xy: prev.xy, alive: prev.alive !== false };
    }
    return { status: 'gap', xy: null, alive: prev.alive !== false };
  }

  // Check if we can legally interpolate between prev and next (§7.3)
  if (next && !next.gap && next.xy && prev.alive !== false && next.alive !== false) {
    const crossesBarrier = prev.ms < 0 && next.ms >= 0;
    const dtMs = next.ms - prev.ms;
    if (!crossesBarrier && dtMs > 0 && dtMs <= MAX_INTERP_GAP_MS) {
      const distM = Math.hypot(next.xy[0] - prev.xy[0], next.xy[1] - prev.xy[1]) / 1000;
      const speedMps = distM / (dtMs / 1000);
      if (speedMps <= MAX_INTERP_SPEED_MPS) {
        const u = (tMs - prev.ms) / dtMs;
        return {
          status: 'interpolated',
          xy: [
            prev.xy[0] + (next.xy[0] - prev.xy[0]) * u,
            prev.xy[1] + (next.xy[1] - prev.xy[1]) * u,
          ],
          alive: true,
        };
      }
    }
  }

  // Cannot interpolate (gap > 2s, next is gap, speed > 9 m/s, or barrier/end):
  // Hold hollow for <= 500ms, then hide and mark "gap" (§7.3)
  if (tMs - prev.ms <= HOLLOW_HOLD_MS) {
    return { status: 'hollow', xy: prev.xy, alive: prev.alive !== false };
  }
  return { status: 'gap', xy: null, alive: prev.alive !== false };
}

/**
 * Format signed elapsed ms relative to barrier ("0:00 Barrier", "-4.2 s", "+12.4 s").
 */
export function formatElapsedMs(ms) {
  if (Math.abs(ms) < 50) return '0:00';
  const sign = ms < 0 ? '-' : '+';
  const absSec = Math.abs(ms) / 1000;
  return `${sign}${absSec.toFixed(1)} s`;
}

/**
 * Monotonic playback clock controller.
 */
export function createPlaybackCursor({ onTick, reducedMotion = false } = {}) {
  let startMs = -15000;
  let endMs = 48000;
  let currentMs = 0;
  let playing = false;
  let locked = false;
  let speed = 1;
  let skipGaps = false;
  let gapRanges = [];
  let beatTimes = [0];
  let rafId = null;
  let lastPerfMs = 0;

  function clamp(ms) {
    return Math.min(endMs, Math.max(startMs, ms));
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

  function stepFrame(perfNow) {
    if (!playing || locked || endMs <= startMs) {
      playing = false;
      rafId = null;
      return;
    }
    if (lastPerfMs === 0) lastPerfMs = perfNow;
    const dt = Math.min(100, Math.max(0, perfNow - lastPerfMs));
    lastPerfMs = perfNow;

    let next = currentMs + dt * speed;
    next = applyGapSkip(next);
    if (next >= endMs) {
      currentMs = endMs;
      playing = false;
      rafId = null;
      onTick?.(currentMs, playing);
      return;
    }
    currentMs = next;
    onTick?.(currentMs, playing);
    rafId = requestAnimationFrame(stepFrame);
  }

  return {
    configure(round, { cueMs = null, focalPlayer = null } = {}) {
      if (locked || !round) return;
      startMs = round.start;
      endMs = round.end;
      const indexed = indexRoundSamples(round);
      gapRanges = focalPlayer
        ? indexed.gaps.filter((g) => g.player === focalPlayer)
        : indexed.gaps;
      beatTimes = [...new Set([
        round.start,
        0,
        ...(round.casts ?? []).map((c) => c.ref.ms),
        ...(round.beats ?? []).map((b) => b.ref.ms),
        round.end,
      ])].sort((a, b) => a - b);

      if (cueMs != null) {
        currentMs = clamp(cueMs);
      } else {
        currentMs = clamp(currentMs);
      }
      onTick?.(currentMs, playing);
    },

    reset({ lock = false } = {}) {
      playing = false;
      if (rafId != null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
      lastPerfMs = 0;
      startMs = 0;
      endMs = 0;
      currentMs = 0;
      gapRanges = [];
      beatTimes = [];
      if (lock) locked = true;
      onTick?.(currentMs, playing);
    },

    setLocked(enabled) {
      locked = Boolean(enabled);
      if (locked && playing) {
        this.pause();
      }
    },

    seek(ms) {
      if (locked || endMs <= startMs) return;
      currentMs = clamp(ms);
      onTick?.(currentMs, playing);
    },

    nudge(deltaMs) {
      if (locked || endMs <= startMs) return;
      currentMs = clamp(currentMs + deltaMs);
      onTick?.(currentMs, playing);
    },

    stepEvent(direction = 1) {
      if (locked || beatTimes.length === 0) return;
      if (direction > 0) {
        const next = beatTimes.find((t) => t > currentMs + 20);
        if (next != null) currentMs = next;
      } else {
        const prevs = beatTimes.filter((t) => t < currentMs - 20);
        if (prevs.length > 0) currentMs = prevs[prevs.length - 1];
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
      if (currentMs >= endMs) currentMs = startMs;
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
      if (rafId != null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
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
