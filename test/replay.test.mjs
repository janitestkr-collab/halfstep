import test from 'node:test';
import assert from 'node:assert/strict';

import { createCamera } from '../web/camera.mjs';
import {
  indexRoundSamples,
  samplePlayerAt,
  createPlaybackCursor,
  formatElapsedMs,
} from '../web/cursor.mjs';
import { createCompareController } from '../web/compare.mjs';
import { createWorkbenchState } from '../web/state.mjs';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';
import { createFictionCorpus } from '../fiction/create.mjs';
import {
  QUARRY_MAP,
  getMapObstacleRects,
  pointRectClearanceCm,
  segmentIntersectsRectCm,
  clipRayAgainstRectsCm,
} from '../fiction/avenues.mjs';
import { MAX_INTERP_GAP_MS, MAX_INTERP_SPEED_MPS } from '../web/cursor.mjs';

test('Camera world<->screen transform round-trips within <= 1e-6 m at corners, center, negative Y, and zoom', () => {
  const bounds = { min: { x: -4850, y: -11100 }, max: { x: 7550, y: 2200 } };
  const cam = createCamera(bounds, 1440, 776, 44);

  const points = [
    [bounds.min.x, bounds.min.y],
    [bounds.max.x, bounds.min.y],
    [bounds.min.x, bounds.max.y],
    [bounds.max.x, bounds.max.y],
    [(bounds.min.x + bounds.max.x) / 2, (bounds.min.y + bounds.max.y) / 2],
    [1234.567, -5432.109],
  ];

  for (const [wx, wy] of points) {
    const s = cam.worldToScreen(wx, wy);
    const back = cam.screenToWorld(s.x, s.y);
    const errMeters = Math.hypot(back.x - wx, back.y - wy) / 100;
    assert.ok(errMeters <= 1e-6, `Round-trip error ${errMeters} m exceeded 1e-6 m`);
  }

  // Cursor zoom preserves world coordinate under cursor
  const cursorScreen = { x: 520, y: 310 };
  const before = cam.screenToWorld(cursorScreen.x, cursorScreen.y);
  cam.zoomAt(cursorScreen.x, cursorScreen.y, 1.8);
  const after = cam.screenToWorld(cursorScreen.x, cursorScreen.y);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) / 100 <= 1e-6);

  // 10 m scale bar equals 1000 * scalePxPerCm
  const st = cam.getState();
  assert.ok(Math.abs(cam.scaleBar10mPx() - 1000 * st.scalePxPerCm) <= 1e-9);
});

test('Playback cursor enforces §7.3 interpolation guards (2s gap, 9 m/s speed, hollow 0.5s, gap, observed-only)', () => {
  const samples = [
    { ms: -2000, ordinal: 1, player: 'p1', xy: [10000, 10000], alive: true, gap: false },
    { ms: 0, ordinal: 2, player: 'p1', xy: [12000, 10000], alive: true, gap: false },
    { ms: 1000, ordinal: 3, player: 'p1', xy: [16000, 10000], alive: true, gap: false }, // 4 m/s => legal
    { ms: 2000, ordinal: 4, player: 'p1', xy: [32000, 10000], alive: true, gap: false }, // 16 m/s => illegal (>9 m/s)
    { ms: 5500, ordinal: 5, player: 'p1', xy: [33000, 10000], alive: true, gap: false }, // 3.5s gap => illegal (>2s)
  ];

  // Legal interpolation at t=500ms => midpoint [14000, 10000]
  const legal = samplePlayerAt(samples, 500);
  assert.equal(legal.status, 'interpolated');
  assert.deepEqual(legal.xy, [14000, 10000]);

  // Observed-only mode refuses interpolation at t=500ms (holds observed <= 500ms)
  const obs = samplePlayerAt(samples, 500, { observedOnly: true });
  assert.equal(obs.status, 'observed');
  assert.deepEqual(obs.xy, [12000, 10000]);
  const obsLate = samplePlayerAt(samples, 600, { observedOnly: true });
  assert.equal(obsLate.status, 'gap');

  // Across barrier (-1000ms between -2000 and 0): no interpolation; >500ms after -2000 => gap
  const barrierCross = samplePlayerAt(samples, -1000);
  assert.equal(barrierCross.status, 'gap');

  // Speed > 9 m/s (between 1000ms and 2000ms): hollow <= 500ms, gap after 500ms
  assert.equal(samplePlayerAt(samples, 1300).status, 'hollow');
  assert.equal(samplePlayerAt(samples, 1600).status, 'gap');

  // Gap > 2s (between 2000ms and 5500ms): hollow at 2400ms, gap at 2600ms
  assert.equal(samplePlayerAt(samples, 2400).status, 'hollow');
  assert.equal(samplePlayerAt(samples, 2600).status, 'gap');
});

test('Playback cursor supports Skip gaps, reduced-motion discrete step, and elapsed formatting', async () => {
  const adapter = createFictionAdapter(2627);
  const view = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'hold', weapons: ['long-rifle'] }, 1);
  const rep = await adapter.getReplay(view.marks.find((m) => m.kind === 'forward').evidence[0], 1, view.digest);

  const indexed = indexRoundSamples(rep.round);
  assert.ok(indexed.gaps.some((g) => g.player === 'p_soren'), 'Round 1 must expose explicit telemetry gap');

  const ticks = [];
  const cursor = createPlaybackCursor({
    reducedMotion: true,
    onTick(ms, playing) {
      ticks.push({ ms, playing });
    },
  });
  cursor.configure(rep.round, { cueMs: 0, focalPlayer: 'p_soren' });
  cursor.play(); // under reduced motion, steps to next beat without continuous autoplay
  assert.equal(cursor.getState().playing, false);
  assert.ok(cursor.getState().currentMs > 0);
  assert.ok(ticks.length > 0);
  assert.equal(ticks[ticks.length - 1].playing, false);

  assert.equal(formatElapsedMs(0), '0:00');
  assert.equal(formatElapsedMs(12400), '+12.4 s');
  assert.equal(formatElapsedMs(-4200), '-4.2 s');
});

test('Compare controller handles Hold Space, latch, and shorter exception round', () => {
  let latest = null;
  const cmp = createCompareController({ onChange: (s) => { latest = s; } });
  cmp.toggleLatch();
  assert.equal(latest.active, true);
  assert.equal(latest.latched, true);

  const st1 = cmp.getCompareStatus({ number: 9, end: 37200 }, 12400);
  assert.equal(st1.available, true);
  assert.equal(st1.ended, false);

  const st2 = cmp.getCompareStatus({ number: 9, end: 37200 }, 42000);
  assert.equal(st2.ended, true);
  assert.match(st2.label, /Other round ended/i);

  cmp.clear();
  assert.equal(cmp.isActive(), false);
});

test('Workbench state guards against stale out-of-order responses and supports Undo/Reset', async () => {
  const realAdapter = createFictionAdapter(2627);
  let callCount = 0;
  const raceAdapter = {
    ...realAdapter,
    async queryView(q, rev, opts) {
      callCount += 1;
      const delayMs = callCount === 1 ? 60 : 5;
      await new Promise((r) => setTimeout(r, delayMs));
      return realAdapter.queryView(q, rev, opts);
    },
  };

  const store = createWorkbenchState(raceAdapter);
  const pSlow = store.updateQuery({ patches: ['11.04'] });
  const pFast = store.updateQuery({ patches: ['11.05'] });
  await Promise.all([pSlow, pFast]);

  // Fast newer revision (11.05) MUST win over slower older revision (11.04)
  assert.deepEqual(store.state.query.patches, ['11.05']);
  assert.deepEqual(store.state.view.query.patches, ['11.05']);

  // Undo restores 11.04
  await store.undo();
  assert.deepEqual(store.state.query.patches, ['11.04']);

  // Reset restores initial Quarry defaults
  await store.resetAll();
  assert.deepEqual(store.state.query.patches, []);
  assert.equal(store.state.query.map, 'quarry');
});

test('Quarry synthetic samples keep >=100 cm obstacle clearance and continuous segments never cross obstacles', () => {
  const corpus = createFictionCorpus(2627);
  const quarryRounds = corpus.rounds.filter((r) => r.map === 'quarry');
  assert.ok(quarryRounds.length >= 20);

  const obstacleRects = getMapObstacleRects(QUARRY_MAP);
  assert.ok(obstacleRects.length > 0);

  for (const round of quarryRounds) {
    const indexed = indexRoundSamples(round);

    for (const s of round.samples) {
      if (!s.xy || s.gap) continue;
      const xCm = s.xy[0] / 10;
      const yCm = s.xy[1] / 10;
      for (const rect of obstacleRects) {
        const clearance = pointRectClearanceCm(xCm, yCm, rect);
        assert.ok(
          clearance >= 100,
          `Round ${round.series}#${round.number} ${s.player}@${s.ms}ms (${xCm},${yCm}) clearance ${clearance.toFixed(1)} cm < 100 cm`
        );
      }
    }

    for (const [player, arr] of indexed.byPlayer.entries()) {
      for (let i = 1; i < arr.length; i += 1) {
        const prev = arr[i - 1];
        const curr = arr[i];
        if (!prev.xy || !curr.xy || prev.gap || curr.gap || prev.ms < 0 || curr.ms < 0) continue;
        if (prev.alive === false || curr.alive === false) continue;
        const dtMs = curr.ms - prev.ms;
        if (dtMs <= 0 || dtMs > MAX_INTERP_GAP_MS) continue;
        const distM = Math.hypot(curr.xy[0] - prev.xy[0], curr.xy[1] - prev.xy[1]) / 1000;
        if (distM / (dtMs / 1000) > MAX_INTERP_SPEED_MPS) continue;

        const x1 = prev.xy[0] / 10;
        const y1 = prev.xy[1] / 10;
        const x2 = curr.xy[0] / 10;
        const y2 = curr.xy[1] / 10;
        for (const rect of obstacleRects) {
          assert.equal(
            segmentIntersectsRectCm(x1, y1, x2, y2, rect, 0),
            false,
            `Continuous segment ${round.series}#${round.number} ${player} ${prev.ms}->${curr.ms}ms crosses obstacle`
          );
        }
      }
    }
  }

  // Verify break-stub ray clipping stops strictly outside obstacle walls
  const baffle = obstacleRects[2]; // [5700..6900, 6600..7400]
  const clipT = clipRayAgainstRectsCm(5550, 7000, 400, 0, [baffle], 30);
  assert.ok(clipT > 0 && clipT < 0.5, `Expected stub ray to clip before obstacle, got t=${clipT}`);
  assert.ok(5550 + 400 * clipT <= baffle.minX - 29.9);
});
