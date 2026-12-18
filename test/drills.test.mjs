import test from 'node:test';
import assert from 'node:assert/strict';

import {
  QUARRY_MAP,
  FOUNDRY_MAP,
  CANAL_MAP,
  FICTION_MAPS,
  displayMapName,
  getFictionMapStrict,
  getMapObstacleRects,
  pointRectClearanceCm,
  pointInPolygonCm,
  segmentIntersectsRectCm,
  segmentCrossesOuterShellCm,
  barrierToPolygonCm,
  clipRayAgainstWorldCm,
  hasLineOfSightCm,
  clipSightConeCm,
} from '../fiction/avenues.mjs';
import {
  getDrillPair,
  getDrillActiveVolumesAt,
  getDrillHolderAt,
  getDrillSightConeAt,
  getCalibrationDemo,
} from '../fiction/drills.mjs';
import {
  createFictionCorpus,
  formationDepthM,
  reduceOriginMarks,
  reduceWeaponProfile,
} from '../fiction/create.mjs';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';
import { validateReplay } from '../contracts/validate.mjs';
import { computeCalibrationRadius } from '../engine/uncertainty.mjs';
import { indexRoundSamples, samplePlayerAt } from '../web/cursor.mjs';

const MAP_IDS = ['quarry', 'foundry', 'canal'];

function findSouthRay(cone) {
  return cone.rays.reduce((best, r) =>
    Math.abs(r.angleRad + Math.PI / 2) < Math.abs(best.angleRad + Math.PI / 2) ? r : best
  );
}

function countAliveAt(round, tMs) {
  const indexed = indexRoundSamples(round);
  let aliveDef = 0;
  let aliveAtk = 0;
  for (const actor of round.actors) {
    const arr = indexed.byPlayer.get(actor.id);
    const pose = samplePlayerAt(arr, tMs);
    if (pose.alive) {
      if (actor.side === 'defender') aliveDef += 1;
      else aliveAtk += 1;
    }
  }
  return { total: aliveDef + aliveAtk, def: aliveDef, atk: aliveAtk };
}

test('D01: 6 drills x 10 players maintain <=200ms steps, <=9m/s speed, zero gaps, and determinism', () => {
  for (const mapId of MAP_IDS) {
    const pair1 = getDrillPair(mapId);
    const pair2 = getDrillPair(mapId);
    assert.ok(pair1 && pair1.a && pair1.b, `Missing drill pair for ${mapId}`);
    assert.deepEqual(pair1.a.round, pair2.a.round, `${mapId} A must be strictly deterministic`);
    assert.deepEqual(pair1.b.round, pair2.b.round, `${mapId} B must be strictly deterministic`);

    for (const drill of [pair1.a, pair1.b]) {
      const { round } = drill;
      assert.equal(round.actors.length, 10, `${drill.id}: expected 10 actors`);
      assert.equal(round.actors.filter((a) => a.side === 'defender').length, 5);
      assert.equal(round.actors.filter((a) => a.side === 'attacker').length, 5);

      const indexed = indexRoundSamples(round);
      assert.equal(indexed.gaps.length, 0, `${drill.id}: complete scripted drill must have 0 gaps`);

      // Barrier snapshot has all 10 actors alive
      const atBarrier = countAliveAt(round, 0);
      assert.equal(atBarrier.def, 5, `${drill.id}: expected 5 defenders at barrier`);
      assert.equal(atBarrier.atk, 5, `${drill.id}: expected 5 attackers at barrier`);

      // Check step <= 200ms and speed <= 9 m/s per player
      for (const actor of round.actors) {
        const arr = indexed.byPlayer.get(actor.id);
        assert.ok(arr && arr.length > 50, `${drill.id} ${actor.id}: insufficient samples`);
        assert.equal(arr[0].ms, round.start);
        for (let i = 1; i < arr.length; i += 1) {
          const prev = arr[i - 1];
          const curr = arr[i];
          assert.equal(curr.gap, false);
          assert.ok(Array.isArray(curr.xy));
          const dt = curr.ms - prev.ms;
          assert.ok(dt > 0 && dt <= 200, `${drill.id} ${actor.id}: dt=${dt}ms exceeded 200ms at ${curr.ms}ms`);
          const distM = Math.hypot(curr.xy[0] - prev.xy[0], curr.xy[1] - prev.xy[1]) / 1000;
          const speedMps = distM / (dt / 1000);
          assert.ok(
            speedMps <= 9.0,
            `${drill.id} ${actor.id}: speed ${speedMps.toFixed(2)} m/s > 9 m/s at ${prev.ms}->${curr.ms}ms`
          );
        }
      }

      // Check exact sample exists for every event actor at every cast & kill timestamp
      for (const cast of round.casts) {
        const arr = indexed.byPlayer.get(cast.ref.subject);
        const exact = arr.find((s) => s.ms === cast.ref.ms);
        assert.ok(exact && exact.alive, `${drill.id}: missing alive sample for cast ${cast.ref.event}`);
      }
      for (const beat of round.beats) {
        if (beat.type === 'kill') {
          const kArr = indexed.byPlayer.get(beat.ref.subject);
          const vArr = indexed.byPlayer.get(beat.target);
          assert.ok(kArr.some((s) => s.ms === beat.ref.ms && s.alive), `${drill.id}: killer missing at ${beat.ref.ms}`);
          assert.ok(vArr.some((s) => s.ms === beat.ref.ms && s.alive === false), `${drill.id}: victim death sample missing`);
        }
      }

      // Check zero overlapping living actors at every 200ms step across the entire live round
      for (let t = 0; t <= round.end; t += 200) {
        const living = [];
        for (const actor of round.actors) {
          const pose = samplePlayerAt(indexed.byPlayer.get(actor.id), t);
          if (pose.alive && pose.xy) {
            living.push({ id: actor.id, xCm: pose.xy[0] / 10, yCm: pose.xy[1] / 10 });
          }
        }
        for (let i = 0; i < living.length; i += 1) {
          for (let j = i + 1; j < living.length; j += 1) {
            const sep = Math.hypot(living[i].xCm - living[j].xCm, living[i].yCm - living[j].yCm);
            assert.ok(
              sep >= 100,
              `${drill.id} at ${t}ms: ${living[i].id} and ${living[j].id} overlap (sep=${sep.toFixed(1)} cm)`
            );
          }
        }
      }
    }
  }
});

test('D02: strict validateReplay passes on all 6 drills and 40 original evidence rounds/stats stay 100% unchanged', async () => {
  const adapter = createFictionAdapter(2627);
  const corpus = createFictionCorpus(2627);
  assert.equal(corpus.rounds.length, 40, 'Original synthetic corpus must stay exactly 40 rounds');

  // Unknown map key returns null (no silent Quarry fallback)
  assert.equal(adapter.getDrillPair('unknown_map'), null);
  assert.equal(getFictionMapStrict('unknown_map'), null);

  for (const mapId of MAP_IDS) {
    const pair = adapter.getDrillPair(mapId);
    for (const drill of [pair.a, pair.b]) {
      assert.ok(drill.round.series.startsWith('drill-'), 'Drill must use separate synthetic series namespace');
      assert.ok(!corpus.byKey.has(drill.round.key), 'Drill key must never collide with evidence corpus');

      const replayEnvelope = {
        v: 1,
        mode: 'fiction',
        corpus: drill.corpusId,
        digest: adapter.corpusDigest,
        revision: 1,
        round: drill.round,
      };
      const check = validateReplay(replayEnvelope);
      assert.equal(check.ok, true, `${drill.id} failed validateReplay: ${check.errors.join('; ')}`);
    }
  }

  // Verify Seed 2627 evidence metrics and digests are untouched
  const vOrigin = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'origin' }, 1);
  const vOriginRepeat = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'origin' }, 2);
  assert.equal(vOrigin.digest, vOriginRepeat.digest);
  const topOrigin = vOrigin.marks.find((m) => m.kind === 'origin');
  assert.deepEqual(topOrigin.cell, [2, 5]);
  assert.equal(topOrigin.stat.hits, 14);
  assert.equal(topOrigin.stat.eligible, 20);
  assert.equal(corpus.byKey.get(topOrigin.evidence[0].round).number, 1);
  assert.equal(corpus.byKey.get(topOrigin.exceptions[0].round).number, 15);

  const quarryRounds = corpus.rounds.filter((r) => r.map === 'quarry' && r.actors.some((a) => a.team === 'northline'));
  const wp = reduceWeaponProfile(quarryRounds, 'northline', 'long-rifle');
  assert.equal(wp.windows[0].forward, 8);
  assert.equal(wp.windows[0].observable, 10);
  assert.equal(wp.windows[1].forward, 1);
  assert.equal(wp.windows[1].observable, 10);
  assert.equal(wp.windows[2].forward, 2);
  assert.equal(wp.windows[2].observable, 8);
  assert.equal(corpus.byKey.get(wp.windows[0]._forwardRefs[0].round).number, 1);
  assert.equal(corpus.byKey.get(wp.windows[0]._exceptionRefs[0].round).number, 9);

  // Verify Foundry 4/6 and Harbor (canal) 3/6 tie
  const foundryMarks = reduceOriginMarks(
    corpus.rounds.filter((r) => r.map === 'foundry' && r.actors.some((a) => a.team === 'northline')),
    'foundry',
    'northline'
  );
  assert.equal(foundryMarks[0].stat.hits, 4);
  assert.equal(foundryMarks[0].stat.eligible, 6);

  const canalMarks = reduceOriginMarks(
    corpus.rounds.filter((r) => r.map === 'canal' && r.actors.some((a) => a.team === 'northline')),
    'canal',
    'northline'
  );
  assert.equal(canalMarks.length, 2);
  assert.equal(canalMarks[0].stat.hits, 3);
  assert.equal(canalMarks[1].stat.hits, 3);
});

test('D03: all original walls preserved, Harbor 30 barrier points enclosed, and 6 drill routes keep >=150cm clearance with 0 wall crossings', () => {
  // Original structural block counts preserved
  assert.equal(QUARRY_MAP.interiorBlocks.length, 9);
  assert.equal(FOUNDRY_MAP.interiorBlocks.length, 2);
  assert.equal(CANAL_MAP.interiorBlocks.length, 2);

  // Harbor south dock expands to y <= 1200 cm
  const minCanalY = Math.min(...CANAL_MAP.outerShell.map((pt) => pt[1]));
  assert.ok(minCanalY <= 1200, `Expected Harbor south shell y <= 1200 cm, got ${minCanalY}`);

  // All 30 existing Canal attacker barrier points (6 rounds x 5 players at y=1500 cm) stay strictly inside Harbor outerShell
  const corpus = createFictionCorpus(2627);
  const canalRounds = corpus.rounds.filter((r) => r.map === 'canal');
  let barrierAtkPoints = 0;
  for (const round of canalRounds) {
    const atkIds = new Set(round.actors.filter((a) => a.side === 'attacker').map((a) => a.id));
    for (const s of round.samples) {
      if (s.ms === 0 && atkIds.has(s.player) && s.xy) {
        barrierAtkPoints += 1;
        const xCm = s.xy[0] / 10;
        const yCm = s.xy[1] / 10;
        assert.equal(yCm, 1500);
        assert.equal(
          pointInPolygonCm(xCm, yCm, CANAL_MAP.outerShell),
          true,
          `Existing Canal attacker barrier point (${xCm},${yCm}) fell outside Harbor outerShell`
        );
      }
    }
  }
  assert.equal(barrierAtkPoints, 30, 'Expected exact 30 existing Canal attacker barrier points');

  // Every sample in all 40 existing evidence rounds stays inside its map outerShell
  for (const round of corpus.rounds) {
    const mapDef = FICTION_MAPS[round.map];
    for (const s of round.samples) {
      if (!s.xy || s.gap) continue;
      assert.equal(
        pointInPolygonCm(s.xy[0] / 10, s.xy[1] / 10, mapDef.outerShell),
        true,
        `Evidence round ${round.key} ${s.player}@${s.ms}ms fell outside ${round.map} outerShell`
      );
    }
  }

  // All 6 drills: inside outerShell, >=150 cm obstacle clearance, 0 wall/shell-crossing movement segments
  for (const mapId of MAP_IDS) {
    const mapDef = FICTION_MAPS[mapId];
    const rects = getMapObstacleRects(mapDef);
    const pair = getDrillPair(mapId);

    for (const drill of [pair.a, pair.b]) {
      const indexed = indexRoundSamples(drill.round);
      for (const s of drill.round.samples) {
        const xCm = s.xy[0] / 10;
        const yCm = s.xy[1] / 10;
        assert.equal(
          pointInPolygonCm(xCm, yCm, mapDef.outerShell),
          true,
          `${drill.id} ${s.player}@${s.ms}ms (${xCm},${yCm}) outside outerShell`
        );
        for (const rect of rects) {
          const clr = pointRectClearanceCm(xCm, yCm, rect);
          assert.ok(
            clr >= 150,
            `${drill.id} ${s.player}@${s.ms}ms (${xCm},${yCm}) clearance ${clr.toFixed(1)} cm < 150 cm`
          );
        }
      }

      for (const [player, arr] of indexed.byPlayer.entries()) {
        for (let i = 1; i < arr.length; i += 1) {
          const a = arr[i - 1];
          const b = arr[i];
          const x1 = a.xy[0] / 10;
          const y1 = a.xy[1] / 10;
          const x2 = b.xy[0] / 10;
          const y2 = b.xy[1] / 10;
          assert.equal(
            segmentCrossesOuterShellCm(x1, y1, x2, y2, mapDef.outerShell),
            false,
            `${drill.id} ${player} ${a.ms}->${b.ms}ms crosses outerShell`
          );
          for (const rect of rects) {
            assert.equal(
              segmentIntersectsRectCm(x1, y1, x2, y2, rect, 0),
              false,
              `${drill.id} ${player} ${a.ms}->${b.ms}ms crosses obstacle`
            );
          }
        }
      }
    }
  }
});

test('D04: sight cones and kill lines never pierce non-convex shells, walls, tangents, or active smokes', () => {
  // 1) Non-convex outer shell corner blocks ray cutting across exterior notch
  const notchShell = [
    [0, 0],
    [1000, 0],
    [1000, 400],
    [400, 400],
    [400, 1000],
    [0, 1000],
  ];
  assert.equal(hasLineOfSightCm([200, 800], [800, 200], { outerShell: notchShell }), false);
  assert.equal(hasLineOfSightCm([200, 800], [200, 200], { outerShell: notchShell }), true);

  // 2) Corner grazing tangent is conservatively blocked
  const tangentBlock = [{ minX: 400, maxX: 600, minY: 400, maxY: 600 }];
  assert.equal(hasLineOfSightCm([200, 400], [800, 400], { obstacles: tangentBlock }), false);

  // 3) Smoke before / inside / behind observer
  const smoke = [{ centerCm: [2000, 5600], radiusCm: 320 }];
  // Observer inside smoke draws NO outward sight cone
  const insideCone = clipSightConeCm([2000, 5600], -Math.PI / 2, {
    outerShell: QUARRY_MAP.outerShell,
    obstacles: getMapObstacleRects(QUARRY_MAP),
    smokes: smoke,
  });
  assert.equal(insideCone.blocked, true);
  assert.equal(insideCone.polygon.length, 0);

  // Verify exact south smoke-clipping stop coordinates across all 3 maps in variant B at +12400ms
  for (const [mapId, expectedYCm] of [['quarry', 5920], ['foundry', 5870], ['canal', 5970]]) {
    const cone = getDrillSightConeAt(getDrillPair(mapId).b, 12400);
    assert.ok(cone && !cone.blocked && cone.polygon.length > 3);
    const southRay = findSouthRay(cone);
    assert.equal(southRay.hitKind, 'smoke');
    assert.ok(
      Math.abs(southRay.endCm[1] - expectedYCm) <= 0.5,
      `${mapId} B expected south ray stop at y=${expectedYCm} cm, got ${southRay.endCm[1]}`
    );
  }

  // 4) Every kill beat in all 6 drills has unobstructed line-of-sight (0 wall/smoke/barrier piercing)
  for (const mapId of MAP_IDS) {
    const mapDef = FICTION_MAPS[mapId];
    const rects = getMapObstacleRects(mapDef);
    const pair = getDrillPair(mapId);
    for (const drill of [pair.a, pair.b]) {
      for (const beat of drill.round.beats) {
        if (beat.type !== 'kill') continue;
        const active = getDrillActiveVolumesAt(drill, beat.ref.ms);
        const smokes = active.filter((v) => v.kind === 'smoke' && v.blocksSight);
        const barriers = active.filter((v) => v.kind === 'barrier' && v.blocksSight);
        const los = hasLineOfSightCm(
          [beat.xy[0] / 10, beat.xy[1] / 10],
          [beat.victim[0] / 10, beat.victim[1] / 10],
          { outerShell: mapDef.outerShell, obstacles: rects, barriers, smokes }
        );
        assert.equal(
          los,
          true,
          `${drill.id} kill ${beat.ref.event} (${beat.ref.subject}->${beat.target} at ${beat.ref.ms}ms) pierced wall/smoke/barrier`
        );
      }
    }
  }
});

test('D05: +12399/+12400ms Quarry A kill transitions 0->1 at 24.6 m (10->9 alive) while Quarry B keeps 10 alive', () => {
  const { a: qA, b: qB } = getDrillPair('quarry');

  // At +12399 ms: 0 kills in A and B, 10 alive in both
  assert.equal(qA.round.beats.filter((b) => b.type === 'kill' && b.ref.ms <= 12399).length, 0);
  assert.equal(countAliveAt(qA.round, 12399).total, 10);
  assert.equal(countAliveAt(qB.round, 12399).total, 10);

  // At +12400 ms: A has 1 kill (Soren -> Voss, 24.6 m, long-rifle), 9 alive (5v4); B has 0 kills, 10 alive (5v5)
  const killsA12400 = qA.round.beats.filter((b) => b.type === 'kill' && b.ref.ms <= 12400);
  assert.equal(killsA12400.length, 1);
  assert.equal(killsA12400[0].ref.subject, 'p_soren');
  assert.equal(killsA12400[0].target, 'o_voss');
  assert.equal(killsA12400[0].source, 'long-rifle');
  const distQuarry = Math.hypot(
    killsA12400[0].xy[0] - killsA12400[0].victim[0],
    killsA12400[0].xy[1] - killsA12400[0].victim[1]
  ) / 1000;
  assert.equal(Number(distQuarry.toFixed(1)), 24.6);

  const aliveA = countAliveAt(qA.round, 12400);
  assert.equal(aliveA.total, 9);
  assert.equal(aliveA.def, 5);
  assert.equal(aliveA.atk, 4);

  const killsB12400 = qB.round.beats.filter((b) => b.type === 'kill' && b.ref.ms <= 12400);
  assert.equal(killsB12400.length, 0);
  const aliveB = countAliveAt(qB.round, 12400);
  assert.equal(aliveB.total, 10);
  assert.equal(aliveB.def, 5);
  assert.equal(aliveB.atk, 5);

  // Verify Foundry A (25.4 m) and Harbor A (23.8 m) exact sightline kills at +12400 ms
  for (const [mapId, expectedM] of [['foundry', 25.4], ['canal', 23.8]]) {
    const kill = getDrillPair(mapId).a.round.beats.find((b) => b.type === 'kill' && b.ref.ms === 12400);
    assert.ok(kill, `Missing +12400ms kill on ${mapId} A`);
    const d = Math.hypot(kill.xy[0] - kill.victim[0], kill.xy[1] - kill.victim[1]) / 1000;
    assert.equal(Number(d.toFixed(1)), expectedM, `${mapId} A first kill distance mismatch`);
  }
});

test('D06: post-plant, stationary plant/defuse, defuse completion vs interruption, winners, and zero post-death actions', () => {
  for (const mapId of MAP_IDS) {
    const { a, b } = getDrillPair(mapId);

    // Variant A: plant at +34.2s, defuse +43..+50s, northline wins (5 def, 1 atk)
    const plantA = a.round.beats.find((bt) => bt.type === 'spike-planted');
    assert.ok(plantA && plantA.ref.ms === 34200 && plantA.ref.subject === 'o_cor');
    const defuseDone = a.round.beats.find((bt) => bt.type === 'spike-defused');
    assert.ok(defuseDone && defuseDone.ref.ms === 50000 && defuseDone.ref.subject === 'p_lin');
    assert.equal(a.round.winner, 'northline');
    const endAliveA = countAliveAt(a.round, 50000);
    assert.equal(endAliveA.def, 5);
    assert.equal(endAliveA.atk, 1);

    // Verify stationary A5 Cor during plant [30200, 34200] and stationary D5 Lin during defuse [43000, 50000]
    const idxA = indexRoundSamples(a.round);
    const corAt302 = samplePlayerAt(idxA.byPlayer.get('o_cor'), 30200);
    const corAt342 = samplePlayerAt(idxA.byPlayer.get('o_cor'), 34200);
    assert.deepEqual(corAt302.xy, corAt342.xy, `${a.id}: planter moved during plant`);

    const linAt430 = samplePlayerAt(idxA.byPlayer.get('p_lin'), 43000);
    const linAt500 = samplePlayerAt(idxA.byPlayer.get('p_lin'), 50000);
    assert.deepEqual(linAt430.xy, linAt500.xy, `${a.id}: defuser moved during defuse`);

    // Variant B: trap cleared +14.8s, plant +34.2s, defuse stopped +44s, final kill at +50s BEFORE team-won-round, meridian wins (0 def, 5 atk)
    const trapClear = b.round.beats.find((bt) => bt.type === 'utility-cleared');
    assert.ok(trapClear && trapClear.ref.ms === 14800 && trapClear.ref.subject === 'o_voss');
    const defuseStop = b.round.beats.find((bt) => bt.type === 'defuse-stopped');
    assert.ok(defuseStop && defuseStop.ref.ms === 44000);
    const lastKillB = b.round.beats.filter((bt) => bt.type === 'kill').at(-1);
    const endBeatB = b.round.beats.find((bt) => bt.type === 'team-won-round');
    assert.equal(lastKillB.ref.ms, 50000);
    assert.ok(lastKillB.ref.ordinal < endBeatB.ref.ordinal, `${b.id}: +50s kill ordinal must precede team-won-round`);
    assert.equal(b.round.winner, 'meridian');
    const endAliveB = countAliveAt(b.round, 50000);
    assert.equal(endAliveB.def, 0);
    assert.equal(endAliveB.atk, 5);

    // Zero post-death movement, casts, or kills by any dead player
    for (const drill of [a, b]) {
      const deathMap = new Map();
      for (const bt of drill.round.beats) {
        if (bt.type === 'kill') deathMap.set(bt.target, bt.ref.ms);
      }
      for (const [victimId, deathMs] of deathMap.entries()) {
        const afterSamples = drill.round.samples.filter((s) => s.player === victimId && s.ms > deathMs);
        assert.equal(afterSamples.length, 0, `${drill.id}: ${victimId} had samples after death ${deathMs}ms`);
        const afterCasts = drill.round.casts.filter((c) => c.ref.subject === victimId && c.ref.ms >= deathMs);
        assert.equal(afterCasts.length, 0, `${drill.id}: ${victimId} cast after death`);
        const afterKills = drill.round.beats.filter((bt) => bt.type === 'kill' && bt.ref.subject === victimId && bt.ref.ms >= deathMs);
        assert.equal(afterKills.length, 0, `${drill.id}: ${victimId} scored kill after death`);
      }
    }
  }
});

test('D07: Quarry barrier centroids D=(6140,6760), A=(4370,1780) yield f~=+7.42/-15.86 m and sight cone tracks holder life', () => {
  const { a: qA, b: qB } = getDrillPair('quarry');

  const computeCentroidsCm = (round) => {
    const defPts = [];
    const atkPts = [];
    for (const actor of round.actors) {
      const s0 = round.samples.find((s) => s.player === actor.id && s.ms === 0);
      if (actor.side === 'defender') defPts.push([s0.xy[0] / 10, s0.xy[1] / 10]);
      else atkPts.push([s0.xy[0] / 10, s0.xy[1] / 10]);
    }
    const mean = (pts) => [
      pts.reduce((acc, p) => acc + p[0], 0) / pts.length,
      pts.reduce((acc, p) => acc + p[1], 0) / pts.length,
    ];
    return { D: mean(defPts), A: mean(atkPts) };
  };

  const { D, A } = computeCentroidsCm(qA.round);
  assert.deepEqual(D, [6140, 6760]);
  assert.deepEqual(A, [4370, 1780]);

  const sorenA = qA.round.samples.find((s) => s.player === 'p_soren' && s.ms === 12400);
  const sorenB = qB.round.samples.find((s) => s.player === 'p_soren' && s.ms === 12400);
  const fA = formationDepthM(sorenA.xy, [D[0] * 10, D[1] * 10], [A[0] * 10, A[1] * 10]);
  const fB = formationDepthM(sorenB.xy, [D[0] * 10, D[1] * 10], [A[0] * 10, A[1] * 10]);
  assert.ok(Math.abs(fA - 7.42) < 0.02, `Expected fA ~= +7.42 m, got ${fA.toFixed(3)} m`);
  assert.ok(Math.abs(fB - (-15.86)) < 0.02, `Expected fB ~= -15.86 m, got ${fB.toFixed(3)} m`);

  // Verify Foundry and Harbor also achieve clear forward (>= +3 m) vs deep (<= -3 m) separation
  for (const mapId of ['foundry', 'canal']) {
    const pair = getDrillPair(mapId);
    const c = computeCentroidsCm(pair.a.round);
    const pA = pair.a.round.samples.find((s) => s.player === 'p_soren' && s.ms === 12400);
    const pB = pair.b.round.samples.find((s) => s.player === 'p_soren' && s.ms === 12400);
    const depthA = formationDepthM(pA.xy, [c.D[0] * 10, c.D[1] * 10], [c.A[0] * 10, c.A[1] * 10]);
    const depthB = formationDepthM(pB.xy, [c.D[0] * 10, c.D[1] * 10], [c.A[0] * 10, c.A[1] * 10]);
    assert.ok(depthA >= 3, `${mapId} A forward hold f=${depthA.toFixed(2)} m < +3 m`);
    assert.ok(depthB <= -3, `${mapId} B deep hold f=${depthB.toFixed(2)} m > -3 m`);
  }

  // Holder & sight cone deactivate immediately when Soren dies at +39000 ms in Quarry B
  assert.equal(getDrillHolderAt(qB, 38999), 'p_soren');
  assert.ok(getDrillSightConeAt(qB, 38999), 'Expected active sight cone before holder death');
  assert.equal(getDrillHolderAt(qB, 39000), null);
  assert.equal(getDrillSightConeAt(qB, 39000), null);
});

test('D08: displayMapName maps fiction canal->Harbor while preserving local raw names and distinct 3-map CAD identities', () => {
  const adapter = createFictionAdapter(2627);
  assert.equal(displayMapName('fiction', 'canal'), 'Harbor');
  assert.equal(displayMapName('fiction', 'quarry'), 'Quarry');
  assert.equal(displayMapName('fiction', 'foundry'), 'Foundry');
  assert.equal(displayMapName('local', 'canal'), 'canal');
  assert.equal(adapter.displayMapName('canal'), 'Harbor');
  assert.equal(adapter.displayMapName('local', 'canal'), 'canal');
  assert.equal(CANAL_MAP.id, 'canal');

  // All 3 maps have 5..7 primary callouts (excluding title), distinct plant sites, and distinct sightlines
  const plantSites = new Set();
  const sightlines = new Set();
  for (const mapId of MAP_IDS) {
    const mapDef = FICTION_MAPS[mapId];
    const primaryCallouts = mapDef.labels.filter((l) => l.role !== 'title');
    assert.ok(
      primaryCallouts.length >= 5 && primaryCallouts.length <= 7,
      `${mapId}: expected 5..7 primary callouts, got ${primaryCallouts.length}`
    );
    const drillA = getDrillPair(mapId).a;
    plantSites.add(drillA.cues.plantSite);
    sightlines.add(drillA.cues.sightlineMeters);
  }
  assert.equal(plantSites.size, 3, 'Each map must plant at its own distinct site');
  assert.equal(sightlines.size, 3, 'Each map must have its own distinct sightline length');
});

test('D09: Foundry B temporary barrier (+18..24s) blocks sight & movement while active and clears at +24s', () => {
  const foundryB = getDrillPair('foundry').b;
  const barrierVol = foundryB.volumes.find((v) => v.kind === 'barrier');
  assert.ok(barrierVol, 'Foundry B must include temporary barrier volume');
  assert.equal(barrierVol.startMs, 18000);
  assert.equal(barrierVol.endMs, 24000);
  assert.deepEqual(barrierVol.fromCm, [3500, 6700]);
  assert.deepEqual(barrierVol.toCm, [4200, 6700]);
  assert.equal(barrierVol.thicknessCm, 40);

  // Active at 18000..23999, inactive at 17999 and 24000
  assert.equal(getDrillActiveVolumesAt(foundryB, 17999).some((v) => v.kind === 'barrier'), false);
  assert.equal(getDrillActiveVolumesAt(foundryB, 18000).some((v) => v.kind === 'barrier'), true);
  assert.equal(getDrillActiveVolumesAt(foundryB, 23999).some((v) => v.kind === 'barrier'), true);
  assert.equal(getDrillActiveVolumesAt(foundryB, 24000).some((v) => v.kind === 'barrier'), false);

  // Sightline crossing (3850, 6300) -> (3850, 7200) is blocked when active and clear when expired
  const rects = getMapObstacleRects(FOUNDRY_MAP);
  const blockedHit = clipRayAgainstWorldCm([3850, 6300], 0, 900, {
    outerShell: FOUNDRY_MAP.outerShell,
    obstacles: rects,
    barriers: [barrierVol],
  });
  assert.equal(blockedHit.hitKind, 'barrier');
  assert.ok(Math.abs(blockedHit.endCm[1] - 6680) <= 0.5, `Expected hit at barrier south edge y=6680, got ${blockedHit.endCm[1]}`);

  const clearHit = clipRayAgainstWorldCm([3850, 6300], 0, 900, {
    outerShell: FOUNDRY_MAP.outerShell,
    obstacles: rects,
    barriers: [],
  });
  assert.equal(clearHit.t, 1);

  // Zero player segments cross the active barrier polygon during [18000, 24000)
  const poly = barrierToPolygonCm(barrierVol);
  const barRect = {
    minX: Math.min(...poly.map((p) => p[0])),
    maxX: Math.max(...poly.map((p) => p[0])),
    minY: Math.min(...poly.map((p) => p[1])),
    maxY: Math.max(...poly.map((p) => p[1])),
  };
  const indexed = indexRoundSamples(foundryB.round);
  for (const [player, arr] of indexed.byPlayer.entries()) {
    for (let i = 1; i < arr.length; i += 1) {
      const a = arr[i - 1];
      const b = arr[i];
      if (b.ms < barrierVol.startMs || a.ms >= barrierVol.endMs) continue;
      assert.equal(
        segmentIntersectsRectCm(a.xy[0] / 10, a.xy[1] / 10, b.xy[0] / 10, b.xy[1] / 10, barRect, 0),
        false,
        `Foundry B ${player} crossed active temporary barrier at ${a.ms}->${b.ms}ms`
      );
    }
  }
});

test('D10: calibration demo invokes real computeCalibrationRadius (39->1.90m, 18->null) and zero unpromoted production zones exist', () => {
  const adapter = createFictionAdapter(2627);
  const demo39 = adapter.getCalibrationDemo(39);
  const direct39 = computeCalibrationRadius(Array.from({ length: 39 }, (_, i) => (i + 1) / 20), 0.95);
  assert.equal(demo39.n, 39);
  assert.equal(demo39.rank, 38);
  assert.equal(demo39.radiusM, 1.9);
  assert.equal(demo39.radiusM, direct39.radiusM);
  assert.equal(demo39.radiusMm, 1900);
  assert.equal(demo39.promoted, false);
  assert.equal(demo39.productionWithheld, true);
  assert.equal(demo39.educationalOnly, true);

  const demo18 = getCalibrationDemo(18);
  const direct18 = computeCalibrationRadius(Array.from({ length: 18 }, (_, i) => (i + 1) / 20), 0.95);
  assert.equal(demo18.n, 18);
  assert.equal(demo18.rank, 19);
  assert.equal(demo18.radiusM, null);
  assert.equal(demo18.radiusM, direct18.radiusM);
  assert.equal(demo18.radiusMm, null);
  assert.equal(demo18.level, 'abstain');
  assert.equal(demo18.promoted, false);

  // Round 1 analytical QA stays heuristic with r95Mm=null; zero promoted zones across all evidence & drills
  const corpus = createFictionCorpus(2627);
  const r1 = corpus.rounds.find((r) => r.map === 'quarry' && r.number === 1);
  const qaCast = r1.casts.find((c) => c.ability === 'shard-lob');
  assert.equal(qaCast.ref.ms, 14800);
  assert.equal(qaCast.zone.level, 'heuristic');
  assert.equal(qaCast.zone.r95Mm, null);

  for (const r of corpus.rounds) {
    for (const c of r.casts) {
      assert.notEqual(c.zone.level, 'promoted', `Unpromoted evidence round ${r.key} must not claim promoted zone`);
    }
  }
  for (const mapId of MAP_IDS) {
    const pair = adapter.getDrillPair(mapId);
    for (const drill of [pair.a, pair.b]) {
      for (const c of drill.round.casts) {
        assert.notEqual(c.zone.level, 'promoted', `Drill ${drill.id} must not claim promoted zone`);
        assert.equal(c.zone.r95Mm, null);
      }
    }
  }
});
