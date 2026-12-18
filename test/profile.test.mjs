// Operator/Odin possession, $4,700 threshold, time-bin boundary, angle proxy, pixel-angle, and first-contact tests (§5.1, §5.2, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPossessionIntervals,
  classifyAcquisitionSource,
  summarizeWeaponPossession
} from '../engine/possession.mjs';
import { classifyHolderBin, summarizeAngleWindows } from '../engine/angles.mjs';
import { timeBinOf } from '../engine/contact.mjs';

const BOUNDS = { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } };

test('4699 vs 4700 threshold flips once, no false purchase, two Ops count team denominator once, and drop/recover creates likely recovery (§5.1, §12.2)', () => {
  const mkRound = (num, p1Credits, p1Items, p2Items, events = []) => ({
    key: `r-${num}`,
    seriesId: 's1',
    gameId: 'g1',
    number: num,
    bounds: BOUNDS,
    endMs: 50000,
    winnerTeamId: 't1',
    actors: [
      { id: 'p1', team: 't1', agent: 'jett', side: 'defender', prepCredits: p1Credits, prepItems: [], barrierCredits: 2500, loadout: 1500, items: p1Items, barrierPos: { x: 5000, y: 2000 } },
      { id: 'p2', team: 't1', agent: 'omen', side: 'defender', prepCredits: 4699, prepItems: [], barrierCredits: 1000, loadout: 3900, items: p2Items, barrierPos: { x: 5200, y: 2000 } }
    ],
    damages: [],
    kills: [],
    weaponEvents: events,
    snapshots: []
  });

  // Round 1: p1 has 4699 -> no Op; Round 2: p1 has 4700 (saved into range!) and BOTH p1 & p2 hold Operator -> team possession counts ONCE!
  const r1 = mkRound(1, 4699, ['vandal'], ['vandal']);
  const r2 = mkRound(2, 4700, ['operator'], ['operator'], [
    { kind: 'drop', eventId: 'd1', playerId: 'p1', teamId: 't1', itemId: 'operator', pos: { x: 3000, y: 3000 }, tMs: 10000, ordinal: 10, reversed: false },
    { kind: 'pickup', eventId: 'pk1', playerId: 'p3', teamId: 't1', itemId: 'operator', pos: { x: 3150, y: 3000 }, tMs: 11200, ordinal: 11, reversed: false }
  ]);
  r2.actors.push({ id: 'p3', team: 't1', agent: 'sova', side: 'defender', prepCredits: 2000, prepItems: [], barrierCredits: 500, loadout: 2000, items: ['classic'], barrierPos: { x: 5400, y: 2000 } });

  const summ = summarizeWeaponPossession({ rounds: [r1, r2], teamId: 't1', side: 'defender', weaponId: 'operator' });
  assert.equal(summ.team.hits, 1); // Two Ops in r2 count ONCE for team possession
  assert.equal(summ.team.eligible, 2);
  assert.equal(summ.holder.hits, 2); // Two holder-rounds in r2
  assert.equal(summ.rich.hits, 1);
  assert.equal(summ.rich.eligible, 1); // Only p1 at 4700 in r2
  assert.equal(summ.saved.hits, 1);
  assert.equal(summ.saved.eligible, 1); // Prior barrier credits >= 2000, prior loadout <= 2000, no prior Op, now >= 4700
  assert.equal(summ.low.hits, 1); // p2 in r2 had 4699 and received an Op (e.g. gifted gun!)
  assert.equal(summ.low.eligible, 4); // r1: p1,p2; r2: p2,p3

  // Acquisition source never fabricates 'purchase' without explicit transaction
  assert.equal(classifyAcquisitionSource(r2.actors[0], 'operator'), 'new at barrier');
  assert.equal(
    classifyAcquisitionSource({ id: 'p1', prepItems: ['operator'], items: ['operator'] }, 'operator', { prevAliveWithWeapon: true }),
    'carry'
  );
  assert.equal(
    classifyAcquisitionSource({ id: 'p1', prepItems: null, items: ['operator'] }, 'operator'),
    'source unknown'
  );

  // Likely recovery within 2s & 3m with unique predecessor
  const iv = buildPossessionIntervals(r2, 'operator');
  assert.equal(iv.recoveries.length, 1);
  assert.equal(iv.recoveries[0].from, 'p1');
  assert.equal(iv.recoveries[0].to, 'p3');
  assert.equal(iv.recoveries[0].kind, 'ally');
});

test('time bin boundaries 19999/20000/39999/40000 never double count, plant does not reset elapsed, and pixel-angle requires 2 contacts >=300ms within 5 deg (§5.2, §12.2)', () => {
  assert.equal(timeBinOf(-1), 'prep');
  assert.equal(timeBinOf(0), '0-20');
  assert.equal(timeBinOf(19999), '0-20');
  assert.equal(timeBinOf(20000), '20-40');
  assert.equal(timeBinOf(39999), '20-40');
  assert.equal(timeBinOf(40000), '40+');

  // Deep hold + pixel-angle candidate check
  const centroids = { D: { x: 5000, y: 2000 }, A: { x: 5000, y: 9000 } };
  const deepSamples = [
    { tMs: 2000, x: 5000, y: 2200 },
    { tMs: 3200, x: 5020, y: 2200 } // dt=1200ms >= 1000ms, disp=20cm <= 50cm, f(x) = 2 - 68 = -66 <= -3
  ];
  const twoAlignedContacts = [
    { tMs: 2500, distanceM: 25, bearingRad: 1.57, actorPos: { x: 5010, y: 2200 } },
    { tMs: 3000, distanceM: 26, bearingRad: 1.59, actorPos: { x: 5015, y: 2200 } } // dt=500ms >= 300ms, diff ~1.1 deg <= 5 deg
  ];
  const clsPixel = classifyHolderBin({
    samples: deepSamples,
    centroids,
    lo: 0,
    hi: 20000,
    contacts: twoAlignedContacts
  });
  assert.equal(clsPixel.label, 'deep');
  assert.equal(clsPixel.pixel, true);

  // Single burst (<300ms apart) fails pixel-angle support
  const singleBurst = [
    { tMs: 2500, distanceM: 25, bearingRad: 1.57, actorPos: { x: 5010, y: 2200 } },
    { tMs: 2600, distanceM: 26, bearingRad: 1.57, actorPos: { x: 5010, y: 2200 } }
  ];
  const clsNotPixel = classifyHolderBin({
    samples: deepSamples,
    centroids,
    lo: 0,
    hi: 20000,
    contacts: singleBurst
  });
  assert.equal(clsNotPixel.label, 'deep');
  assert.equal(clsNotPixel.pixel, false);

  // Long unobserved gap (>2000 ms between samples) yields unknown, never fabricated hold
  const gapSamples = [
    { tMs: 1000, x: 5000, y: 7000 },
    { tMs: 6000, x: 5000, y: 7000 }
  ];
  const clsGap = classifyHolderBin({ samples: gapSamples, centroids, lo: 0, hi: 20000 });
  assert.equal(clsGap.label, 'unknown');

  // Verify sum(firstContact) + neverContact === start across 3 bins with spike plant present
  const actors = [
    ...['d1', 'd2', 'd3', 'd4', 'd5'].map((id, i) => ({
      id,
      team: 't1',
      agent: 'jett',
      side: 'defender',
      items: i === 0 ? ['operator'] : ['vandal'],
      barrierPos: { x: 4000 + i * 200, y: 2000 }
    })),
    ...['a1', 'a2', 'a3', 'a4', 'a5'].map((id, i) => ({
      id,
      team: 't2',
      agent: 'sova',
      side: 'attacker',
      items: ['vandal'],
      barrierPos: { x: 4000 + i * 200, y: 9000 }
    }))
  ];
  const roundWithPlant = {
    key: 'r-plant',
    bounds: BOUNDS,
    endMs: 65000,
    plantMs: 30000, // spike plant at 30s does NOT reset elapsed clock!
    actors,
    damages: [
      {
        eventId: 'dmg-1',
        actorId: 'd1',
        actorTeam: 't1',
        targetId: 'a1',
        targetTeam: 't2',
        source: 'operator',
        ambiguousSource: false,
        damageAmount: 150,
        actorPos: { x: 4000, y: 2000 },
        targetPos: { x: 4000, y: 7000 },
        tMs: 42000, // bin 40+ (not reset to 12s post-plant!)
        ordinal: 50
      }
    ],
    kills: [],
    weaponEvents: [],
    snapshots: []
  };

  const res = summarizeAngleWindows({ rounds: [roundWithPlant], teamId: 't1', side: 'defender', weaponId: 'operator' });
  const bin40 = res.windows.find((w) => w.bin === '40+');
  assert.equal(bin40.firstContact, 1);
  assert.equal(res.neverContact, 0);
  const sumContacts = res.windows.reduce((s, w) => s + w.firstContact, 0);
  assert.equal(sumContacts + res.neverContact, res.windows[0].start);
});
