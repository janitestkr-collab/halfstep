// Impact label extraction, series-split isolation, 360-grid fit, and split-calibration radius tests (§4.2, §4.3, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import { extractImpactLabels } from '../engine/labels.mjs';
import { evaluateImpactRows, fitHybridModel, predictHybridPoint } from '../engine/fit.mjs';
import { computeCalibrationRadius, evaluatePromotionGate } from '../engine/uncertainty.mjs';

const BOUNDS = { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } };

test('30-hit DoT burst supplies ONE label, cross-envelope kill sets k=1 once, and ambiguous 2-launcher cast is excluded (§4.2, §12.2)', () => {
  const mkCast = (id, tMs) => ({
    eventId: id,
    actorId: 'p1',
    teamId: 't1',
    ability: 'snake-bite',
    tMs,
    ordinal: tMs,
    phase: 'live',
    quality: {
      q: 'ok',
      eligibleForFitting: true,
      rawPosCm: { x: 1000, y: 1000, z: 0 },
      rawView: { x: 1, y: 0, z: 0.2 },
      rawVelCmS: { x: 0, y: 0, z: 0 }
    }
  });

  // 30 rapid damage ticks on same victim + lethal kill at first tick timestamp
  const damages30 = Array.from({ length: 30 }, (_, i) => ({
    eventId: `d-${i}`,
    actorId: 'p1',
    actorTeam: 't1',
    targetId: 'v1',
    targetTeam: 't2',
    source: 'snake-bite',
    ambiguousSource: false,
    damageAmount: 5,
    targetPos: { x: 2500, y: 1000 },
    tMs: 5500 + i * 100,
    ordinal: 100 + i
  }));

  const roundClean = {
    seriesId: 's1',
    gameId: 'g1',
    key: 'r1',
    map: 'quarry',
    patch: '1.0',
    bounds: BOUNDS,
    endMs: 40000,
    timestampReversals: 0,
    casts: [mkCast('c1', 5000)],
    damages: damages30,
    kills: [{ actorId: 'p1', targetId: 'v1', weapons: [], tMs: 5500, reversed: false }]
  };

  const resClean = extractImpactLabels([roundClean], { abilities: ['snake-bite'], mode: 'pilot' });
  assert.equal(resClean.labels.length, 1);
  assert.equal(resClean.labels[0].k, 1);
  assert.equal(resClean.labels[0].weight, 2);

  // Two casts by same caster/ability within victim's preceding 8 s -> both rejected as ambiguous
  const roundAmbig = {
    ...roundClean,
    key: 'r2',
    casts: [mkCast('c1', 5000), mkCast('c2', 5200)]
  };
  const resAmbig = extractImpactLabels([roundAmbig], { abilities: ['snake-bite'], mode: 'pilot' });
  assert.equal(resAmbig.labels.length, 0);
  assert.equal(resAmbig.rejected.ambiguousMultiCast, 2);
});

test('changing held-out test hit XY cannot change its prediction, and rank > m returns null radius (§4.3, §12.2)', () => {
  const trainRows = Array.from({ length: 20 }, (_, i) => ({
    seriesId: `s-${i % 5}`,
    roundKey: `r-${i}`,
    eventId: `e-${i}`,
    p: { x: 10, y: 10 },
    v: { x: 1, y: 0, z: 0.2 },
    w: { x: 0, y: 0, z: 0 },
    y: { x: 25 + (i % 3) * 0.5, y: 10 },
    k: 0
  }));

  const model = fitHybridModel(trainRows, { weighted: true });
  assert.ok(model);

  const testRowA = {
    seriesId: 's-test',
    roundKey: 'rt1',
    eventId: 'et1',
    p: { x: 10, y: 10 },
    v: { x: 1, y: 0, z: 0.2 },
    w: { x: 0, y: 0, z: 0 },
    y: { x: 25, y: 10 },
    k: 0
  };
  const testRowB = { ...testRowA, y: { x: 99, y: 99 } };

  const predA = predictHybridPoint(testRowA, model);
  const predB = predictHybridPoint(testRowB, model);
  assert.deepEqual(predA, predB);

  // Exact ceil((m+1)*0.95) calibration radius:
  // m = 6 -> rank = ceil(7 * 0.95) = 7 > 6 => MUST return null (never clamp to max!)
  const smallCal = computeCalibrationRadius([1, 2, 3, 4, 5, 6], 0.95);
  assert.equal(smallCal.rank, 7);
  assert.equal(smallCal.radiusM, null);

  // m = 19 -> rank = ceil(20 * 0.95) = 19 <= 19 => returns 19th sorted value
  const minCal = computeCalibrationRadius(Array.from({ length: 19 }, (_, i) => i + 1), 0.95);
  assert.equal(minCal.rank, 19);
  assert.equal(minCal.radiusM, 19);

  // m = 52 -> rank = ceil(53 * 0.95) = 51 => returns 51st sorted value
  const cal52 = computeCalibrationRadius(Array.from({ length: 52 }, (_, i) => (i + 1) * 0.7), 0.95);
  assert.equal(cal52.rank, 51);
  assert.ok(Math.abs(cal52.radiusM - 51 * 0.7) < 1e-9);

  // Promotion gate refuses pilot data and small splits
  const ev = evaluateImpactRows([testRowA], model);
  const gate = evaluatePromotionGate({ fitRows: trainRows, calEval: ev, testEval: ev, isPilotData: true, bootstrapReps: 50 });
  assert.equal(gate.promoted, false);
  assert.ok(gate.reasons.includes('pilot_data_cannot_promote'));
  assert.ok(gate.reasons.includes('n_fit_lt_50'));
});
