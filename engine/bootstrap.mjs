// Deterministic series-cluster bootstrap, Fisher exact test, and LOSO stability (§4.3, §6.1, §8.2).

import { compareCodeUnits, xorshift32 } from '../contracts/canonical.mjs';

export const DEFAULT_BOOTSTRAP_SEED = 20261218;
export const DEFAULT_BOOTSTRAP_REPS = 2000;

/**
 * Compute linear-interpolated percentile (p in [0, 1]) on a numeric array.
 * @param {number[]} values
 * @param {number} p
 * @returns {number | null}
 */
export function quantile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const w = idx - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

/**
 * Generate deterministic series-cluster bootstrap draws using unsigned xorshift32 (§8.2).
 * Iterates sorted unique series IDs and returns multiplicity maps for each replicate so
 * paired models share identical resamples.
 *
 * @param {string[]} seriesIds
 * @param {{ reps?: number, seed?: number }} [opts]
 * @returns {{ uniqueSeries: string[], draws: Array<Map<string, number>> }}
 */
export function generateSeriesBootstrapDraws(seriesIds, opts = {}) {
  const reps = opts.reps ?? DEFAULT_BOOTSTRAP_REPS;
  const seed = opts.seed ?? DEFAULT_BOOTSTRAP_SEED;
  const uniqueSeries = Array.from(new Set(seriesIds.map(String))).sort(compareCodeUnits);
  const k = uniqueSeries.length;
  const rng = xorshift32(seed);
  const draws = new Array(reps);

  for (let r = 0; r < reps; r++) {
    const mult = new Map();
    for (let i = 0; i < k; i++) {
      const picked = uniqueSeries[rng.nextIndex(k)];
      mult.set(picked, (mult.get(picked) ?? 0) + 1);
    }
    draws[r] = mult;
  }

  return { uniqueSeries, draws };
}

/**
 * Run a paired series-cluster bootstrap evaluating `statFn(multiplicityMap)` across replicates.
 *
 * @param {string[]} seriesIds
 * @param {(mult: Map<string, number>) => number | null} statFn
 * @param {{ reps?: number, seed?: number }} [opts]
 */
export function seriesClusterBootstrap(seriesIds, statFn, opts = {}) {
  const { uniqueSeries, draws } = generateSeriesBootstrapDraws(seriesIds, opts);
  if (uniqueSeries.length === 0) {
    return { nSeries: 0, reps: 0, validReps: 0, low: null, high: null, median: null, values: [] };
  }
  const values = [];
  for (const mult of draws) {
    const val = statFn(mult);
    if (val !== null && Number.isFinite(val)) values.push(val);
  }
  return {
    nSeries: uniqueSeries.length,
    reps: draws.length,
    validReps: values.length,
    low: quantile(values, 0.025),
    median: quantile(values, 0.5),
    high: quantile(values, 0.975),
    values
  };
}

/**
 * Leave-one-series-out (LOSO) sign stability check (§6.1, §6.2).
 * Evaluates `statFn(excludedSeriesId)` for every unique series and checks that all finite
 * estimates preserve the same sign as `fullEstimate` (and stay non-zero).
 *
 * @param {string[]} seriesIds
 * @param {number} fullEstimate
 * @param {(excludedSeriesId: string) => number | null} statFn
 */
export function checkLeaveOneSeriesOutStability(seriesIds, fullEstimate, statFn) {
  const uniqueSeries = Array.from(new Set(seriesIds.map(String))).sort(compareCodeUnits);
  if (uniqueSeries.length < 2 || !Number.isFinite(fullEstimate) || fullEstimate === 0) {
    return { stable: false, estimates: [], sign: 0 };
  }
  const targetSign = Math.sign(fullEstimate);
  const estimates = [];
  let stable = true;

  for (const sid of uniqueSeries) {
    const est = statFn(sid);
    estimates.push({ seriesId: sid, estimate: est });
    if (est === null || !Number.isFinite(est) || Math.sign(est) !== targetSign) {
      stable = false;
    }
  }
  return { stable, estimates, sign: targetSign };
}

/**
 * Log-factorial via log-gamma (Lanczos) / exact table for hypergeometric probabilities.
 */
const LOG_FACT_CACHE = [0, 0];
function logFact(n) {
  if (n < 0) return -Infinity;
  while (LOG_FACT_CACHE.length <= n) {
    const k = LOG_FACT_CACHE.length;
    LOG_FACT_CACHE.push(LOG_FACT_CACHE[k - 1] + Math.log(k));
  }
  return LOG_FACT_CACHE[n];
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  return logFact(n) - logFact(k) - logFact(n - k);
}

/**
 * Two-sided Fisher exact p-value for a 2x2 table [[a, b], [c, d]] (§6.1):
 * sums all hypergeometric probabilities <= observed probability (with tiny float guard).
 *
 * @param {number} a - group 1 hits
 * @param {number} b - group 1 misses
 * @param {number} c - group 2 hits
 * @param {number} d - group 2 misses
 * @returns {number}
 */
export function fisherExactTwoSided(a, b, c, d) {
  const r1 = a + b;
  const r2 = c + d;
  const c1 = a + c;
  const n = r1 + r2;
  if (n === 0) return 1;

  const minK = Math.max(0, c1 - r2);
  const maxK = Math.min(r1, c1);
  const denom = logChoose(n, c1);

  const prob = (k) => Math.exp(logChoose(r1, k) + logChoose(r2, c1 - k) - denom);
  const pObs = prob(a);
  const eps = 1e-12;

  let pSum = 0;
  for (let k = minK; k <= maxK; k++) {
    const pk = prob(k);
    if (pk <= pObs * (1 + eps)) {
      pSum += pk;
    }
  }
  return Math.min(1, pSum);
}

/**
 * Bonferroni multiplicity adjustment across M tested hypotheses (§6.1).
 * @param {number} p
 * @param {number} hypothesisCount
 * @returns {number}
 */
export function adjustBonferroni(p, hypothesisCount) {
  if (!Number.isFinite(p) || hypothesisCount <= 0) return 1;
  return Math.min(1, p * hypothesisCount);
}
