// Landmark clone-censor-weight target trial for counter-utility win delta (§6.2).

import { fractionToBp, roundHalfAwayFromZero } from '../contracts/canonical.mjs';
import {
  DEFAULT_BOOTSTRAP_REPS,
  DEFAULT_BOOTSTRAP_SEED,
  checkLeaveOneSeriesOutStability,
  seriesClusterBootstrap
} from './bootstrap.mjs';

export const LANDMARK_SECONDS = Object.freeze([0, 5, 10, 15, 20]);
export const GRACE_SLOTS = 4; // 4 x 250 ms = 1 s grace window
export const SLOT_MS = 250;

export const COUNTER_UTILITY_SET = new Set([
  'flashpoint',
  'blindside',
  'flash-drive',
  'guiding-light',
  'curveball',
  'paranoia',
  'arc-rose',
  'recon-bolt',
  'haunt',
  'zero-point',
  'owl-drone',
  'sky-smoke',
  'dark-cover',
  'ruse',
  'cloudburst',
  'nebula-dissipate'
]);

/**
 * Target stochastic hazard q_{z,j} for uniform timing over 4 slots (j = 0..3) (§6.2.4).
 * @param {0 | 1} arm - 1 = initiate by l+1, 0 = defer through l+1
 * @param {number} j - slot index 0..3
 */
export function targetSlotHazard(arm, j) {
  if (arm === 0) return 0;
  return 1 / (GRACE_SLOTS - j);
}

/**
 * Compute clone-censor-weight likelihood ratio weights for one observed round path (§6.2.4–5).
 *
 * @param {{
 *   initiatedSlot: number | null, // 0..3 if initiated during grace window, null if not initiated
 *   outcomeSlot?: number | null,  // 0..3 if round ended BEFORE deviation at this slot, else null
 *   hazards: number[]             // natural discrete hazards [p0, p1, p2, p3] strictly in (0, 1)
 * }} path
 * @returns {{ wInitiate: number, wDefer: number, maxRatio: number }}
 */
export function computeCloneWeights(path) {
  const { initiatedSlot, hazards } = path;
  const outcomeSlot = path.outcomeSlot ?? null;

  let w1 = 1;
  let w0 = 1;
  let maxRatio = 1;

  for (let j = 0; j < GRACE_SLOTS; j++) {
    // Stop updating weights at compatible early outcome before decision j
    if (outcomeSlot !== null && j >= outcomeSlot) {
      break;
    }

    const p = hazards[j];
    const q1 = targetSlotHazard(1, j);
    const q0 = targetSlotHazard(0, j);

    if (initiatedSlot === j) {
      // Observed initiation at slot j: a_j = 1
      const r1 = q1 / p;
      const r0 = q0 / p; // 0 -> censors defer clone
      w1 *= r1;
      w0 *= r0;
      if (w1 > maxRatio) maxRatio = w1;
      break; // Stop updates at first initiation
    } else {
      // Observed no initiation at slot j: a_j = 0
      const r1 = (1 - q1) / (1 - p); // at j=3, 1 - q1 = 0 -> censors initiate clone
      const r0 = (1 - q0) / (1 - p);
      w1 *= r1;
      w0 *= r0;
      if (w1 > maxRatio) maxRatio = w1;
      if (w0 > maxRatio) maxRatio = w0;
    }
  }

  return { wInitiate: w1, wDefer: w0, maxRatio };
}

function sigmoid(z) {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

/**
 * Fit L2-penalized logistic regression minimizing:
 * `-sum [y log p + (1-y) log(1-p)] + ||beta_nonintercept||^2 / 2` (§6.2.3).
 * Uses damped Newton-Raphson / IRLS with training-only feature standardization.
 *
 * @param {number[][]} X - n x d raw feature matrix (no intercept column)
 * @param {number[]} y - binary outcomes (0 or 1)
 * @param {{ ridge?: number, maxIter?: number }} [opts]
 */
export function fitRidgeLogistic(X, y, opts = {}) {
  const n = X.length;
  const d = n > 0 ? X[0].length : 0;
  const ridge = opts.ridge ?? 1.0;
  const maxIter = opts.maxIter ?? 25;

  if (n === 0) {
    return {
      means: new Array(d).fill(0),
      stds: new Array(d).fill(1),
      beta: new Array(d + 1).fill(0),
      predict: () => 0.5
    };
  }

  // Standardize features strictly on training rows
  const means = new Array(d).fill(0);
  const stds = new Array(d).fill(1);
  for (let j = 0; j < d; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += X[i][j];
    const m = s / n;
    means[j] = m;
    let v = 0;
    for (let i = 0; i < n; i++) {
      const diff = X[i][j] - m;
      v += diff * diff;
    }
    const sd = Math.sqrt(v / n);
    stds[j] = sd > 1e-9 ? sd : 1;
  }

  const Z = X.map((row) => {
    const out = new Array(d + 1);
    out[0] = 1; // unpenalized intercept
    for (let j = 0; j < d; j++) out[j + 1] = (row[j] - means[j]) / stds[j];
    return out;
  });

  const pDim = d + 1;
  const beta = new Array(pDim).fill(0);
  const meanY = Math.min(0.99, Math.max(0.01, y.reduce((a, b) => a + b, 0) / n));
  beta[0] = Math.log(meanY / (1 - meanY));

  for (let iter = 0; iter < maxIter; iter++) {
    const grad = new Array(pDim).fill(0);
    const H = Array.from({ length: pDim }, () => new Array(pDim).fill(0));

    for (let i = 0; i < n; i++) {
      let eta = 0;
      for (let j = 0; j < pDim; j++) eta += Z[i][j] * beta[j];
      const pi = sigmoid(eta);
      const r = pi - y[i];
      const w = Math.max(1e-6, pi * (1 - pi));
      for (let j = 0; j < pDim; j++) {
        grad[j] += r * Z[i][j];
        for (let k = j; k < pDim; k++) {
          H[j][k] += w * Z[i][j] * Z[i][k];
        }
      }
    }

    // Symmetrize Hessian and add L2 penalty to non-intercept coordinates
    for (let j = 0; j < pDim; j++) {
      if (j > 0) {
        grad[j] += ridge * beta[j];
        H[j][j] += ridge;
      } else {
        H[0][0] += 1e-6; // numerical stability
      }
      for (let k = 0; k < j; k++) H[j][k] = H[k][j];
    }

    const step = solveLinearSystem(H, grad);
    if (!step) break;
    let maxDelta = 0;
    for (let j = 0; j < pDim; j++) {
      beta[j] -= step[j];
      if (Math.abs(step[j]) > maxDelta) maxDelta = Math.abs(step[j]);
    }
    if (maxDelta < 1e-6) break;
  }

  return {
    means,
    stds,
    beta,
    predict(rawRow) {
      let eta = beta[0];
      for (let j = 0; j < d; j++) {
        eta += ((rawRow[j] - means[j]) / stds[j]) * beta[j + 1];
      }
      return sigmoid(eta);
    }
  };
}

/**
 * Gaussian elimination with partial pivoting to solve A * x = b.
 * @param {number[][]} A
 * @param {number[]} b
 * @returns {number[] | null}
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    x[r] = sum / M[r][r];
  }
  return x;
}

/**
 * Compute Kish effective sample size ESS = (sum w)^2 / (sum w^2).
 * @param {number[]} weights
 * @returns {number}
 */
export function effectiveSampleSize(weights) {
  let sw = 0;
  let sw2 = 0;
  for (const w of weights) {
    if (w > 0 && Number.isFinite(w)) {
      sw += w;
      sw2 += w * w;
    }
  }
  return sw2 > 0 ? (sw * sw) / sw2 : 0;
}

/**
 * Compute maximum standardized mean difference (SMD) across covariates between weighted arms (§6.2.6).
 * @param {number[][]} features
 * @param {number[]} w1
 * @param {number[]} w0
 * @returns {number}
 */
function maxWeightedSmd(features, w1, w0) {
  if (features.length === 0 || !features[0] || features[0].length === 0) return 0;
  const d = features[0].length;
  let maxSmd = 0;

  for (let j = 0; j < d; j++) {
    let s1 = 0, sw1 = 0, s0 = 0, sw0 = 0;
    for (let i = 0; i < features.length; i++) {
      const x = features[i][j];
      if (w1[i] > 0) {
        s1 += w1[i] * x;
        sw1 += w1[i];
      }
      if (w0[i] > 0) {
        s0 += w0[i] * x;
        sw0 += w0[i];
      }
    }
    if (sw1 <= 0 || sw0 <= 0) return Infinity;
    const m1 = s1 / sw1;
    const m0 = s0 / sw0;
    let v1 = 0, v0 = 0;
    for (let i = 0; i < features.length; i++) {
      const x = features[i][j];
      if (w1[i] > 0) v1 += w1[i] * (x - m1) ** 2;
      if (w0[i] > 0) v0 += w0[i] * (x - m0) ** 2;
    }
    const pooledSd = Math.sqrt((v1 / sw1 + v0 / sw0) / 2);
    const meanDiff = Math.abs(m1 - m0);
    if (pooledSd > 1e-9) {
      const smd = meanDiff / pooledSd;
      if (smd > maxSmd) maxSmd = smd;
    } else if (meanDiff > 1e-9) {
      // Zero-variance separated constant arms have infinite standardized imbalance
      return Infinity;
    }
  }
  return maxSmd;
}

/**
 * Run a landmark clone-censor-weight target trial evaluation (§6.2) producing a JSON v1 `Effect` object.
 *
 * Input rows represent eligible landmark rounds with strictly prior-only covariates:
 * `{ seriesId, outcome (0|1), initiatedSlot (0..3|null), outcomeSlot (0..3|null), unknownExposure (bool), features (number[]), knownHazards?: number[] }`
 *
 * Enforces ALL §6.2.6 suppression gates:
 * - <30 independent original rounds per observed arm
 * - <8 independent series per observed arm
 * - ESS < 25 in either arm
 * - Any material support hazard p outside [0.05, 0.95]
 * - Any extreme weight > 20
 * - Baseline standardized imbalance (SMD) > 0.10
 * - >10% unknown exposures
 * - Unstable leave-one-series-out sign
 *
 * Whenever suppressed or not randomized, never claims proven causal effect (`Effect unknown` fallback).
 *
 * @param {{
 *   atMs: number,
 *   policy: string,
 *   rows: Array<{
 *     seriesId: string,
 *     outcome: 0 | 1,
 *     initiatedSlot: number | null,
 *     outcomeSlot?: number | null,
 *     unknownExposure?: boolean,
 *     features?: number[],
 *     knownHazards?: number[]
 *   }>,
 *   bootstrapReps?: number,
 *   bootstrapSeed?: number,
 *   skipBootstrap?: boolean
 * }} input
 */
export function runLandmarkTrial(input) {
  const { atMs, policy, rows } = input;
  const totalInput = rows.length;
  const unknownCount = rows.filter((r) => r.unknownExposure === true).length;
  const unknownRate = totalInput > 0 ? unknownCount / totalInput : 0;
  const usable = rows.filter((r) => !r.unknownExposure);

  // Observed crude arms (for "Observed" diagnostic)
  const obsTreated = usable.filter((r) => r.initiatedSlot !== null);
  const obsControl = usable.filter((r) => r.initiatedSlot === null);
  const treatedSeries = new Set(obsTreated.map((r) => r.seriesId)).size;
  const controlSeries = new Set(obsControl.map((r) => r.seriesId)).size;
  const treatedWins = obsTreated.reduce((s, r) => s + (r.outcome ? 1 : 0), 0);
  const controlWins = obsControl.reduce((s, r) => s + (r.outcome ? 1 : 0), 0);

  const rawDelta =
    obsTreated.length > 0 && obsControl.length > 0
      ? treatedWins / obsTreated.length - controlWins / obsControl.length
      : null;

  // Estimate weighted effect on a subset of rows (used for full sample, LOSO, and bootstrap)
  const estimateOnRows = (subset) => {
    const useKnown = subset.length > 0 && subset.every((r) => Array.isArray(r.knownHazards) && r.knownHazards.length === GRACE_SLOTS);

    // Group-by-series cross-fitted discrete hazard model when hazards are not supplied analytically
    const hazardsPerRow = new Array(subset.length);
    let anyOutOfPositivity = false;

    if (useKnown) {
      for (let i = 0; i < subset.length; i++) {
        hazardsPerRow[i] = subset[i].knownHazards;
        for (const p of hazardsPerRow[i]) {
          if (p < 0.05 || p > 0.95) anyOutOfPositivity = true;
        }
      }
    } else {
      const uniqueSeries = Array.from(new Set(subset.map((r) => r.seriesId))).sort();
      const foldCount = Math.min(5, Math.max(2, uniqueSeries.length));
      const foldOfSeries = new Map();
      uniqueSeries.forEach((sid, idx) => foldOfSeries.set(sid, idx % foldCount));

      // Expand into person-slot rows strictly before initiation/outcome
      const buildSlotDataset = (rowList) => {
        const X = [];
        const y = [];
        for (const r of rowList) {
          const baseF = r.features ?? [];
          for (let j = 0; j < GRACE_SLOTS; j++) {
            if (r.outcomeSlot != null && j >= r.outcomeSlot) break;
            X.push([...baseF, j === 1 ? 1 : 0, j === 2 ? 1 : 0, j === 3 ? 1 : 0]);
            y.push(r.initiatedSlot === j ? 1 : 0);
            if (r.initiatedSlot === j) break;
          }
        }
        return { X, y };
      };

      const modelsByFold = new Map();
      for (let f = 0; f < foldCount; f++) {
        const trainRows = subset.filter((r) => foldOfSeries.get(r.seriesId) !== f);
        const { X, y } = buildSlotDataset(trainRows.length > 0 ? trainRows : subset);
        modelsByFold.set(f, fitRidgeLogistic(X, y));
      }

      for (let i = 0; i < subset.length; i++) {
        const r = subset[i];
        const model = modelsByFold.get(foldOfSeries.get(r.seriesId));
        const baseF = r.features ?? [];
        const hz = [];
        for (let j = 0; j < GRACE_SLOTS; j++) {
          const p = model.predict([...baseF, j === 1 ? 1 : 0, j === 2 ? 1 : 0, j === 3 ? 1 : 0]);
          if (p < 0.05 || p > 0.95) anyOutOfPositivity = true;
          hz.push(Math.min(0.9999, Math.max(0.0001, p)));
        }
        hazardsPerRow[i] = hz;
      }
    }

    const w1Arr = new Array(subset.length);
    const w0Arr = new Array(subset.length);
    let sumW1 = 0, sumW1Y = 0;
    let sumW0 = 0, sumW0Y = 0;
    let maxWeight = 0;

    for (let i = 0; i < subset.length; i++) {
      const r = subset[i];
      const cw = computeCloneWeights({
        initiatedSlot: r.initiatedSlot,
        outcomeSlot: r.outcomeSlot ?? null,
        hazards: hazardsPerRow[i]
      });
      w1Arr[i] = cw.wInitiate;
      w0Arr[i] = cw.wDefer;
      if (cw.wInitiate > maxWeight) maxWeight = cw.wInitiate;
      if (cw.wDefer > maxWeight) maxWeight = cw.wDefer;
      sumW1 += cw.wInitiate;
      sumW1Y += cw.wInitiate * (r.outcome ? 1 : 0);
      sumW0 += cw.wDefer;
      sumW0Y += cw.wDefer * (r.outcome ? 1 : 0);
    }

    const ess1 = effectiveSampleSize(w1Arr);
    const ess0 = effectiveSampleSize(w0Arr);
    const mu1 = sumW1 > 0 ? sumW1Y / sumW1 : null;
    const mu0 = sumW0 > 0 ? sumW0Y / sumW0 : null;
    const delta = mu1 !== null && mu0 !== null ? mu1 - mu0 : null;
    const smd = maxWeightedSmd(
      subset.map((r) => r.features ?? []),
      w1Arr,
      w0Arr
    );

    return { mu1, mu0, delta, ess1, ess0, maxWeight, anyOutOfPositivity, smd, sumW1, sumW0 };
  };

  const full = usable.length > 0 ? estimateOnRows(usable) : null;
  const reasons = [];

  if (obsTreated.length < 30) reasons.push('treated_rounds_lt_30');
  if (obsControl.length < 30) reasons.push('control_rounds_lt_30');
  if (treatedSeries < 8) reasons.push('treated_series_lt_8');
  if (controlSeries < 8) reasons.push('control_series_lt_8');
  if (unknownRate > 0.1) reasons.push('unknown_exposure_gt_10pct');

  if (full) {
    if (full.ess1 < 25 || full.ess0 < 25) reasons.push('ess_lt_25');
    if (full.anyOutOfPositivity) reasons.push('positivity_violation');
    if (full.maxWeight > 20) reasons.push('extreme_weight_gt_20');
    if (full.smd > 0.1) reasons.push('covariate_imbalance_gt_0_10');
  } else {
    reasons.push('no_usable_rounds');
  }

  // Leave-one-series-out sign stability check if base gates pass and delta != 0
  if (reasons.length === 0 && full && full.delta !== null && full.delta !== 0) {
    const loso = checkLeaveOneSeriesOutStability(
      usable.map((r) => r.seriesId),
      full.delta,
      (excludedSid) => {
        const sub = usable.filter((r) => r.seriesId !== excludedSid);
        return sub.length > 0 ? estimateOnRows(sub).delta : null;
      }
    );
    if (!loso.stable) {
      reasons.push('loso_sign_unstable');
    }
  }

  let ciBp = null;
  if (reasons.length === 0 && full && full.delta !== null && !input.skipBootstrap) {
    const bySeries = new Map();
    for (const r of usable) {
      let arr = bySeries.get(r.seriesId);
      if (!arr) {
        arr = [];
        bySeries.set(r.seriesId, arr);
      }
      arr.push(r);
    }
    const boot = seriesClusterBootstrap(
      Array.from(bySeries.keys()),
      (mult) => {
        const resampled = [];
        for (const [sid, count] of mult.entries()) {
          const list = bySeries.get(sid);
          if (!list) continue;
          for (let c = 0; c < count; c++) {
            for (const row of list) resampled.push(row);
          }
        }
        return estimateOnRows(resampled).delta;
      },
      {
        reps: input.bootstrapReps ?? DEFAULT_BOOTSTRAP_REPS,
        seed: input.bootstrapSeed ?? DEFAULT_BOOTSTRAP_SEED
      }
    );
    if (boot.low !== null && boot.high !== null) {
      ciBp = [fractionToBp(boot.low), fractionToBp(boot.high)];
    }
  }

  const adjustedAllowed = reasons.length === 0 && full !== null && full.delta !== null;
  const status = adjustedAllowed ? 'adjusted' : rawDelta !== null ? 'observed' : 'insufficient';

  return {
    effect: {
      atMs: Math.trunc(atMs),
      policy,
      treated: {
        rounds: obsTreated.length,
        wins: treatedWins,
        series: treatedSeries,
        essMilli: full ? roundHalfAwayFromZero(full.ess1 * 1000) : null
      },
      control: {
        rounds: obsControl.length,
        wins: controlWins,
        series: controlSeries,
        essMilli: full ? roundHalfAwayFromZero(full.ess0 * 1000) : null
      },
      rawBp: rawDelta !== null ? fractionToBp(rawDelta) : null,
      deltaBp: adjustedAllowed ? fractionToBp(full.delta) : null,
      ciBp: adjustedAllowed ? ciBp : null,
      status,
      reasons
    },
    headlineLabel: 'Effect unknown', // Only independently randomized scrims can leave "Effect unknown" (§6.2.7)
    diagnostics: full
  };
}

/**
 * Crude exposed-vs-unexposed sanity diagnostic (§6.2) — ALWAYS labeled HOLD / observed only.
 * @param {{ rounds: any[], defendingWeaponId?: string, windowMs?: number }} params
 */
export function runCrudeCounterExposureDiagnostic(params) {
  const windowMs = params.windowMs ?? 5000;
  let exposedRounds = 0;
  let exposedDefWins = 0;
  let unexposedRounds = 0;
  let unexposedDefWins = 0;

  for (const r of params.rounds ?? []) {
    const defTeam = (r.actors ?? []).find((a) => a.side === 'defender')?.team ?? null;
    if (!defTeam) continue;
    const defHasOp = (r.actors ?? []).some(
      (a) => a.side === 'defender' && Array.isArray(a.items) && a.items.includes(params.defendingWeaponId ?? 'operator')
    );
    if (!defHasOp) continue;

    const atkExposed = (r.casts ?? []).some((c) => {
      const actor = (r.actors ?? []).find((a) => a.id === c.actorId);
      return (
        actor?.side === 'attacker' &&
        c.tMs >= 0 &&
        c.tMs < windowMs &&
        COUNTER_UTILITY_SET.has(String(c.ability ?? '').toLowerCase())
      );
    });
    const defWon = r.winnerTeamId === defTeam;
    if (atkExposed) {
      exposedRounds++;
      if (defWon) exposedDefWins++;
    } else {
      unexposedRounds++;
      if (defWon) unexposedDefWins++;
    }
  }

  return {
    exposedRounds,
    exposedDefWins,
    unexposedRounds,
    unexposedDefWins,
    status: 'HOLD'
  };
}
