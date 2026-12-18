// Landmark clone-censor-weight target trial identity and suppression tests (§6.2, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCloneWeights,
  runLandmarkTrial,
  targetSlotHazard
} from '../engine/trial.mjs';

test('exact synthetic path weights integrate to 1 per policy at constant p=0.5, and p=q gives all ratios 1 (§6.2.5)', () => {
  // Constant p = 0.5 check from §6.2.5:
  // Initiated at j=0,1,2,3 have natural probs 0.5, 0.25, 0.125, 0.0625
  // Initiate weights must be 0.5, 1, 2, 4 -> weighted mass 0.25 each -> sum = 1.0
  // Untreated path (prob 0.0625) has defer weight 16 -> weighted mass 1.0
  const pConst = [0.5, 0.5, 0.5, 0.5];
  const natProbs = [0.5, 0.25, 0.125, 0.0625];
  const expectedW1 = [0.5, 1, 2, 4];

  let totalInitMass = 0;
  for (let j = 0; j < 4; j++) {
    const cw = computeCloneWeights({ initiatedSlot: j, hazards: pConst });
    assert.ok(Math.abs(cw.wInitiate - expectedW1[j]) < 1e-12);
    assert.equal(cw.wDefer, 0);
    totalInitMass += natProbs[j] * cw.wInitiate;
  }
  assert.ok(Math.abs(totalInitMass - 1.0) < 1e-12);

  const untreated = computeCloneWeights({ initiatedSlot: null, hazards: pConst });
  assert.equal(untreated.wInitiate, 0);
  assert.ok(Math.abs(untreated.wDefer - 16) < 1e-12);
  assert.ok(Math.abs(0.0625 * untreated.wDefer - 1.0) < 1e-12);

  // p = q_1 check: every initiated path has weight exactly 1
  const q1 = [0, 1, 2, 3].map((j) => targetSlotHazard(1, j));
  for (let j = 0; j < 4; j++) {
    const cw = computeCloneWeights({ initiatedSlot: j, hazards: q1 });
    assert.ok(Math.abs(cw.wInitiate - 1.0) < 1e-12);
  }
});

test('symmetric equal outcomes yield delta = 0, and suppression gates block small/imbalanced/extreme-overlap samples (§6.2.6, §12.2)', () => {
  // 1. Small sample (no counter / tiny control) => suppressed with reasons and "Effect unknown"
  const tinyRows = [
    ...Array.from({ length: 15 }, (_, i) => ({ seriesId: `s-${i % 3}`, outcome: 1, initiatedSlot: 0, features: [0] })),
    ...Array.from({ length: 4 }, (_, i) => ({ seriesId: `s-${i % 2}`, outcome: 0, initiatedSlot: null, features: [0] }))
  ];
  const tinyRes = runLandmarkTrial({ atMs: 0, policy: 'flash_0_1s', rows: tinyRows, skipBootstrap: true });
  assert.equal(tinyRes.effect.deltaBp, null);
  assert.equal(tinyRes.headlineLabel, 'Effect unknown');
  assert.ok(tinyRes.effect.reasons.includes('treated_rounds_lt_30'));
  assert.ok(tinyRes.effect.reasons.includes('control_rounds_lt_30'));
  assert.ok(tinyRes.effect.reasons.includes('treated_series_lt_8'));

  // 2. Large well-balanced synthetic trial with symmetric equal outcomes across 10 series => delta = 0
  const balancedRows = [];
  for (let s = 0; s < 10; s++) {
    for (let k = 0; k < 4; k++) {
      // 4 initiated (one per slot) + 4 deferred per series -> 40 treated, 40 control, 10 series each
      balancedRows.push({
        seriesId: `ser-${s}`,
        outcome: s % 2,
        initiatedSlot: k,
        features: [s % 2],
        knownHazards: [0.2, 0.2, 0.2, 0.2]
      });
      balancedRows.push({
        seriesId: `ser-${s}`,
        outcome: s % 2,
        initiatedSlot: null,
        features: [s % 2],
        knownHazards: [0.2, 0.2, 0.2, 0.2]
      });
    }
  }
  const balRes = runLandmarkTrial({
    atMs: 5000,
    policy: 'recon_5_6s',
    rows: balancedRows,
    bootstrapReps: 50,
    bootstrapSeed: 20261218
  });
  assert.equal(balRes.effect.status, 'adjusted');
  assert.equal(balRes.effect.deltaBp, 0);
  assert.equal(balRes.headlineLabel, 'Effect unknown'); // Observational never promoted to randomized!

  // 3. Positivity violation (p = 0.02 < 0.05) => suppressed
  const badOverlap = balancedRows.map((r) => ({ ...r, knownHazards: [0.02, 0.2, 0.2, 0.2] }));
  const badRes = runLandmarkTrial({ atMs: 5000, policy: 'recon_5_6s', rows: badOverlap, skipBootstrap: true });
  assert.equal(badRes.effect.deltaBp, null);
  assert.ok(badRes.effect.reasons.includes('positivity_violation'));

  // 4. >10% unknown exposure => suppressed
  const unknownRows = balancedRows.map((r, i) => ({ ...r, unknownExposure: i < 15 }));
  const unkRes = runLandmarkTrial({ atMs: 5000, policy: 'recon_5_6s', rows: unknownRows, skipBootstrap: true });
  assert.equal(unkRes.effect.deltaBp, null);
  assert.ok(unkRes.effect.reasons.includes('unknown_exposure_gt_10pct'));
});
