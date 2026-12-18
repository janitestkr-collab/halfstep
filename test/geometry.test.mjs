// Geometry, map projection round-trip, utility sensitivity fan, and ballistic invariant tests (§4.1, §4.2, §7.2, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapProjection } from '../engine/project.mjs';
import { buildSensitivityCorridor, orderUtilityCandidates } from '../engine/utility.mjs';
import { computeFlightTime, predictHybridPoint } from '../engine/fit.mjs';

test('map projection round-trips <= 1e-6 m across corners, center, negative Y, and cursor zoom (§7.2, §12.2)', () => {
  const bounds = { min: { x: -4850, y: -11100 }, max: { x: 7550, y: 2200 } };
  const proj = createMapProjection({ bounds, width: 1440, height: 900, padding: 32 });
  const zoomed = proj.zoomAtCursor(2.4, 520, 410);

  const testPoints = [
    { x: bounds.min.x, y: bounds.min.y },
    { x: bounds.max.x, y: bounds.min.y },
    { x: bounds.min.x, y: bounds.max.y },
    { x: bounds.max.x, y: bounds.max.y },
    { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 },
    { x: -1234.567, y: -8765.432 }
  ];

  for (const p of [proj, zoomed]) {
    assert.ok(p.scaleBar10mPx > 0);
    for (const pt of testPoints) {
      const s = p.worldToScreen(pt.x, pt.y);
      const inv = p.screenToWorld(s.x, s.y);
      const errM = Math.hypot(inv.x - pt.x, inv.y - pt.y) / 100;
      assert.ok(errM <= 1e-6, `round-trip error ${errM} m > 1e-6 m`);
    }
  }

  // Cursor zoom holds world point stationary under cursor
  const before = proj.screenToWorld(520, 410);
  const after = zoomed.screenToWorld(520, 410);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1e-6);
});

test('ballistic free-fall invariant (b=0, g=12, s=20, w=0, horizontal, lambda=0 => T=0.5s, 10m) & negative-b stability (§4.2)', () => {
  const T = computeFlightTime(0, 12, 1.5);
  assert.ok(Math.abs(T - 0.5) < 1e-12);

  const pred = predictHybridPoint(
    {
      p: { x: 5, y: 7 },
      v: { x: 1, y: 0, z: 0 },
      w: { x: 0, y: 0, z: 0 }
    },
    { s: 20, g: 12, alpha: 0, lambda: 0, d: 0, h: 1.5 }
  );
  assert.ok(Math.abs(pred.flightTimeS - 0.5) < 1e-12);
  assert.ok(Math.abs(pred.x - 15) < 1e-12);
  assert.ok(Math.abs(pred.y - 7) < 1e-12);

  // Steep downward throw (b = -1000 m/s) stays positive and numerically stable (no cancellation!)
  const tDown = computeFlightTime(-1000, 10, 1.5);
  assert.ok(Number.isFinite(tDown) && tDown > 0 && Math.abs(tDown - 0.0015) < 1e-5);
});

test('utility ordering puts Placeable first and sensitivity corridor suppresses vertical aim, >45 deg disagreement, and remote smokes (§4.1)', () => {
  const ordered = orderUtilityCandidates([
    { ability: 'snake-bite', quality: 'ok', hits: 99, series: 10, key: 'snake-bite:1' },
    { ability: 'flashpoint', quality: 'ok', hits: 80, series: 10, key: 'flashpoint:1' },
    { ability: 'shear', quality: 'ok', hits: 10, series: 4, key: 'shear:1' }
  ]);
  assert.equal(ordered[0].ability, 'shear');

  const bounds = { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } };
  const validFan = buildSensitivityCorridor({
    ability: 'shear',
    originCm: { x: 2000, y: 2000 },
    view: { x: 1, y: 0, z: 0 },
    frameBefore: { position: { x: 1980, y: 2000 }, view: { x: Math.cos(0.1), y: Math.sin(0.1), z: 0 } },
    frameAfter: { position: { x: 2020, y: 2000 }, view: { x: Math.cos(-0.1), y: Math.sin(-0.1), z: 0 } },
    bounds,
    corridorLengthCm: 600
  });
  assert.equal(validFan.suppressed, false);
  assert.equal(validFan.hasProbabilityLabel, false);
  assert.ok(validFan.halfWidthCm > 20);

  // Near-vertical aim (horizontal norm < 0.05) suppressed
  const vert = buildSensitivityCorridor({
    ability: 'shear',
    originCm: { x: 2000, y: 2000 },
    view: { x: 0.01, y: 0.01, z: 0.9999 },
    bounds
  });
  assert.equal(vert.suppressed, true);
  assert.equal(vert.reason, 'near_vertical_aim');

  // > 45 deg disagreement suppressed
  const wide = buildSensitivityCorridor({
    ability: 'shear',
    originCm: { x: 2000, y: 2000 },
    view: { x: 1, y: 0, z: 0 },
    frameBefore: { view: { x: Math.cos(0.5), y: Math.sin(0.5), z: 0 } },
    frameAfter: { view: { x: Math.cos(-0.5), y: Math.sin(-0.5), z: 0 } },
    bounds
  });
  assert.equal(wide.suppressed, true);
  assert.equal(wide.reason, 'angle_disagreement_gt_45deg');

  // Remote smoke suppressed
  const remote = buildSensitivityCorridor({
    ability: 'sky-smoke',
    originCm: { x: 2000, y: 2000 },
    view: { x: 1, y: 0, z: 0 },
    bounds
  });
  assert.equal(remote.suppressed, true);
});
