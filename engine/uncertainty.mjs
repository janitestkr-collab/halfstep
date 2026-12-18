// Split-calibration prediction radius, promotion gate, and display eligibility (§4.3).

import { DEFAULT_BOOTSTRAP_REPS, DEFAULT_BOOTSTRAP_SEED, seriesClusterBootstrap } from './bootstrap.mjs';

/**
 * Compute exact split-conformal empirical calibration radius (§4.3):
 * Given `m` calibration residuals `r_i = ||y_hat_i - y_i||`,
 * choose ascending one-indexed rank `ceil((m + 1) * alpha)` (default alpha = 0.95).
 * If `rank > m`, return `null` — NEVER clamp to the largest sample!
 *
 * @param {number[]} residualsM
 * @param {number} [alpha=0.95]
 * @returns {{ radiusM: number | null, rank: number, m: number, alpha: number }}
 */
export function computeCalibrationRadius(residualsM, alpha = 0.95) {
  const clean = (residualsM ?? []).filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const m = clean.length;
  const rank = Math.ceil((m + 1) * alpha);
  if (m === 0 || rank > m) {
    return { radiusM: null, rank, m, alpha };
  }
  return { radiusM: clean[rank - 1], rank, m, alpha };
}

/**
 * Compute conservative series-level max-residual calibration radius when >= 19 independent
 * calibration series are available (§4.3).
 *
 * @param {Array<{ seriesId: string, hybridErrM: number }>} calResiduals
 * @param {number} [alpha=0.95]
 */
export function computeSeriesLevelRadius(calResiduals, alpha = 0.95) {
  const maxBySeries = new Map();
  for (const r of calResiduals ?? []) {
    if (!Number.isFinite(r.hybridErrM)) continue;
    const prev = maxBySeries.get(r.seriesId);
    if (prev === undefined || r.hybridErrM > prev) {
      maxBySeries.set(r.seriesId, r.hybridErrM);
    }
  }
  const seriesMaxes = Array.from(maxBySeries.values());
  if (seriesMaxes.length < 19) {
    return { radiusM: null, nSeries: seriesMaxes.length, available: false };
  }
  const cal = computeCalibrationRadius(seriesMaxes, alpha);
  return { radiusM: cal.radiusM, nSeries: seriesMaxes.length, available: cal.radiusM !== null };
}

/**
 * Evaluate the full §4.3 promotion gate on held-out series-split results.
 *
 * Promotion requirements (non-pilot new data only):
 * - nFit >= 50, nCal >= 39, nTest >= 40
 * - >= 5 contributing series in each split
 * - Empirical test coverage >= 90%
 * - Abstention rate <= 10%
 * - Hybrid promotion: >= 10% RMSE reduction vs ray AND lower 2.5th percentile of
 *   paired series bootstrap (rayRmse - hybridRmse) > 0 (seed 20261218, 2000 reps).
 * - Ray may qualify separately against origin under the same criteria.
 * - Production spatial recommendation additionally requires `r95 <= halfLaneWidthM`.
 *
 * @param {{
 *   fitRows: any[],
 *   calEval: ReturnType<import('./fit.mjs').evaluateImpactRows>,
 *   testEval: ReturnType<import('./fit.mjs').evaluateImpactRows>,
 *   halfLaneWidthM?: number | null,
 *   isPilotData?: boolean,
 *   bootstrapReps?: number,
 *   bootstrapSeed?: number
 * }} input
 */
export function evaluatePromotionGate(input) {
  const { fitRows, calEval, testEval } = input;
  const isPilotData = input.isPilotData ?? false;
  const halfLaneWidthM = input.halfLaneWidthM ?? null;
  const reps = input.bootstrapReps ?? DEFAULT_BOOTSTRAP_REPS;
  const seed = input.bootstrapSeed ?? DEFAULT_BOOTSTRAP_SEED;

  const fitSeries = new Set((fitRows ?? []).map((r) => r.seriesId)).size;
  const calSeries = new Set((calEval?.residuals ?? []).map((r) => r.seriesId)).size;
  const testSeries = new Set((testEval?.residuals ?? []).map((r) => r.seriesId)).size;

  const nFit = fitRows?.length ?? 0;
  const nCal = calEval?.n ?? 0;
  const nTest = testEval?.n ?? 0;

  const r95 = computeCalibrationRadius((calEval?.residuals ?? []).map((r) => r.hybridErrM), 0.95);
  const r80 = computeCalibrationRadius((calEval?.residuals ?? []).map((r) => r.hybridErrM), 0.80);
  const seriesR95 = computeSeriesLevelRadius(calEval?.residuals ?? [], 0.95);

  let testInsideR95 = 0;
  if (r95.radiusM !== null) {
    for (const r of testEval?.residuals ?? []) {
      if (r.hybridErrM <= r95.radiusM) testInsideR95++;
    }
  }
  const empiricalCoverage = nTest > 0 && r95.radiusM !== null ? testInsideR95 / nTest : null;
  const totalEligibleTest = nTest + (testEval?.abstentions ?? 0);
  const abstentionRate = totalEligibleTest > 0 ? (testEval?.abstentions ?? 0) / totalEligibleTest : 0;

  const relReductionVsRay =
    testEval?.rayRmseM && testEval?.hybridRmseM != null && testEval.rayRmseM > 0
      ? (testEval.rayRmseM - testEval.hybridRmseM) / testEval.rayRmseM
      : null;

  const relRayReductionVsOrigin =
    testEval?.originRmseM && testEval?.rayRmseM != null && testEval.originRmseM > 0
      ? (testEval.originRmseM - testEval.rayRmseM) / testEval.originRmseM
      : null;

  // Paired series bootstrap for (rayRmse - hybridRmse) and (originRmse - rayRmse)
  const testResiduals = testEval?.residuals ?? [];
  const bySeries = new Map();
  for (const r of testResiduals) {
    let list = bySeries.get(r.seriesId);
    if (!list) {
      list = [];
      bySeries.set(r.seriesId, list);
    }
    list.push(r);
  }
  const seriesList = Array.from(bySeries.keys());

  const pairedDiffRmse = (mult, fieldA, fieldB) => {
    let sqA = 0;
    let sqB = 0;
    let cnt = 0;
    for (const [sid, w] of mult.entries()) {
      const list = bySeries.get(sid);
      if (!list) continue;
      for (const r of list) {
        sqA += w * r[fieldA] * r[fieldA];
        sqB += w * r[fieldB] * r[fieldB];
        cnt += w;
      }
    }
    if (cnt === 0) return null;
    return Math.sqrt(sqA / cnt) - Math.sqrt(sqB / cnt);
  };

  const hybridVsRayBoot = seriesClusterBootstrap(
    seriesList,
    (mult) => pairedDiffRmse(mult, 'rayErrM', 'hybridErrM'),
    { reps, seed }
  );
  const rayVsOriginBoot = seriesClusterBootstrap(
    seriesList,
    (mult) => pairedDiffRmse(mult, 'originErrM', 'rayErrM'),
    { reps, seed }
  );

  const reasons = [];
  if (isPilotData) reasons.push('pilot_data_cannot_promote');
  if (nFit < 50) reasons.push('n_fit_lt_50');
  if (nCal < 39) reasons.push('n_cal_lt_39');
  if (nTest < 40) reasons.push('n_test_lt_40');
  if (fitSeries < 5 || calSeries < 5 || testSeries < 5) reasons.push('series_lt_5_in_split');
  if (r95.radiusM === null) reasons.push('r95_unavailable');
  if (empiricalCoverage === null || empiricalCoverage < 0.9) reasons.push('coverage_lt_90pct');
  if (abstentionRate > 0.1) reasons.push('abstention_gt_10pct');

  const baseChecksPass = reasons.length === 0;
  const hybridBeatsRay =
    relReductionVsRay !== null &&
    relReductionVsRay >= 0.1 &&
    hybridVsRayBoot.low !== null &&
    hybridVsRayBoot.low > 0;
  const rayBeatsOrigin =
    relRayReductionVsOrigin !== null &&
    relRayReductionVsOrigin >= 0.1 &&
    rayVsOriginBoot.low !== null &&
    rayVsOriginBoot.low > 0;

  let promotedModel = null;
  if (baseChecksPass && hybridBeatsRay) {
    promotedModel = 'hybrid';
  } else if (baseChecksPass && rayBeatsOrigin) {
    promotedModel = 'ray';
  } else if (baseChecksPass) {
    reasons.push('insufficient_improvement_over_baseline');
  }

  const spatialAdviceEligible =
    promotedModel !== null &&
    r95.radiusM !== null &&
    halfLaneWidthM !== null &&
    r95.radiusM <= halfLaneWidthM;

  const level = promotedModel !== null ? 'promoted' : nTest > 0 && r95.radiusM !== null ? 'diagnostic' : 'abstain';

  return {
    promoted: promotedModel !== null,
    promotedModel,
    level,
    spatialAdviceEligible,
    reasons,
    counts: { nFit, nCal, nTest, fitSeries, calSeries, testSeries },
    r95,
    r80,
    seriesR95,
    testInsideR95,
    empiricalCoverage,
    abstentionRate,
    relReductionVsRay,
    relRayReductionVsOrigin,
    hybridVsRayCiM: [hybridVsRayBoot.low, hybridVsRayBoot.high],
    rayVsOriginCiM: [rayVsOriginBoot.low, rayVsOriginBoot.high]
  };
}
