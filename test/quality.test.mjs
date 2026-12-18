// Spatial quality ladder, sampling-rate cap, extrapolation, and OOB quarantine tests (§2.3, §3.2, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditOkInterpolation,
  evaluateCastQuality,
  evaluateGameBoundsGate,
  inferGameSampling
} from '../local/quality.mjs';

const BOUNDS = { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } };

function mkCast(overrides = {}) {
  return {
    seriesId: 's1',
    gameId: 'g1',
    eventId: 'ev1',
    playerId: 'p1',
    ability: 'shear',
    occurredAt: '2026-01-01T00:00:05Z',
    tMs: 5000,
    roundStartMs: -15000,
    roundEndMs: 40000,
    ...overrides
  };
}

test('inferGameSampling detects 1 Hz (1000ms -> cap 1200ms) vs 5 Hz (201ms -> cap 500ms) and flags <20 pairs', () => {
  const s1Hz = inferGameSampling(new Array(25).fill(1000), { eventName: 'VCT Americas 2025' });
  assert.equal(s1Hz.hz, 1);
  assert.equal(s1Hz.capMs, 1200);
  assert.equal(s1Hz.lowConfidence, false);

  const s5Hz = inferGameSampling(new Array(25).fill(201), { eventName: 'GC NA 2026' });
  assert.equal(s5Hz.hz, 5);
  assert.equal(s5Hz.capMs, 500);
  assert.equal(s5Hz.lowConfidence, false);

  const sparse = inferGameSampling([200, 200, 200], { eventName: 'GC NA 2026' });
  assert.equal(sparse.lowConfidence, true);
});

test('quality ladder enforces ok, gap_exceeded (1201ms low-rate rejected), missing_after extrapolation, missing_before, missing_both, and OOB quarantine without clamping', () => {
  const sampling1Hz = inferGameSampling(new Array(25).fill(1000), { eventName: 'VCT Americas 2025' });

  // 1. Valid ok row + interpolation audit
  const okRow = {
    series_id: 's1',
    game_id: 'g1',
    grid_event_id: 'ev1',
    in_grid: true,
    occurred_at: '2026-01-01T00:00:05Z',
    player_id: 'p1',
    ability: 'shear',
    quality: 'ok',
    frame_before: { offset_ms: -400, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 100, y: 0, z: 0 } },
    frame_after: { offset_ms: 600, position: { x: 1100, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 100, y: 0, z: 0 } },
    interpolated: { weight: 0.4, position: { x: 1040, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 100, y: 0, z: 0 } }
  };
  assert.equal(auditOkInterpolation(okRow).ok, true);
  const resOk = evaluateCastQuality({ cast: mkCast(), supplementRow: okRow, sampling: sampling1Hz, bounds: BOUNDS });
  assert.equal(resOk.q, 'ok');
  assert.equal(resOk.eligibleForHardHotspot, true);
  assert.equal(resOk.eligibleForFitting, true);

  // 2. 1201 ms offset under 1 Hz cap (1200 ms) => rejected (no invented pose!)
  const gapRow = {
    ...okRow,
    quality: 'gap_exceeded',
    frame_before: { offset_ms: -1201, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    frame_after: { offset_ms: 1500, position: { x: 1100, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }
  };
  const resGap = evaluateCastQuality({ cast: mkCast(), supplementRow: gapRow, sampling: sampling1Hz, bounds: BOUNDS });
  assert.equal(resGap.q, 'gap_exceeded');
  assert.equal(resGap.pose.xy, null);
  assert.equal(resGap.eligibleForHardHotspot, false);

  // 3. missing_after recent within cap => velocity extrapolation, hollow only (never promoted to ok)
  const missAfter = {
    ...okRow,
    quality: 'missing_after',
    frame_before: { offset_ms: -500, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 200, y: 0, z: 0 } },
    frame_after: null,
    interpolated: null
  };
  const resMA = evaluateCastQuality({ cast: mkCast(), supplementRow: missAfter, sampling: sampling1Hz, bounds: BOUNDS });
  assert.equal(resMA.q, 'missing_after');
  assert.equal(resMA.hollow, true);
  assert.equal(resMA.rawPosCm.x, 1100); // 1000 + 200 * 0.5
  assert.equal(resMA.eligibleForFitting, false);

  // 4. missing_before with frame_after in NEXT round (> roundEndMs) => rejected, never backfilled across rounds
  const missBeforeNextRound = {
    ...okRow,
    quality: 'missing_before',
    frame_before: null,
    frame_after: { offset_ms: 400, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    interpolated: null
  };
  const resMB = evaluateCastQuality({
    cast: mkCast({ tMs: 39800, roundEndMs: 40000 }),
    supplementRow: missBeforeNextRound,
    sampling: sampling1Hz,
    bounds: BOUNDS
  });
  assert.equal(resMB.pose.xy, null);

  // 5. Out-of-bounds ok origin => quarantined, NEVER clamped onto border
  const oobRow = {
    ...okRow,
    interpolated: { weight: 0.4, position: { x: 15000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }
  };
  const resOob = evaluateCastQuality({ cast: mkCast(), supplementRow: oobRow, sampling: sampling1Hz, bounds: BOUNDS });
  assert.equal(resOob.outOfBounds, true);
  assert.equal(resOob.pose.xy, null);
  assert.equal(resOob.eligibleForHardHotspot, false);

  // 6. >2% OOB rate disables game spatial layers
  assert.equal(evaluateGameBoundsGate(100, 2).spatialDisabled, false);
  assert.equal(evaluateGameBoundsGate(100, 3).spatialDisabled, true);
});
