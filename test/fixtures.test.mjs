// Synthetic fixture factory (seed 2627 fictional Quarry board + analytic cases) and fixture tests (§10).

import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundKey, xorshift32 } from '../contracts/canonical.mjs';
import { executeViewQuery } from '../engine/query.mjs';
import { summarizeAngleWindows } from '../engine/angles.mjs';
import { validateView } from '../contracts/validate.mjs';

/**
 * Build the §10 fictional Quarry board fixture (seed 2627):
 * - 4 fictional matches x 5 eligible defending rounds = 20 rounds
 * - Rounds 1..14 have at least one prep Shear origin in West cell [1,1]
 * - Rounds 15..20 have prep Shear origins outside West cell
 * - First 10 rounds each have 1 opening defending Operator holder
 * - Qualifying forward in bins 0-20 / 20-40 / 40+ for round sets {1..8}, {9}, {2,7},
 *   observable sets {1..10}, {1..10}, {1..8}; all other observable pairs deep.
 */
export function buildQuarryFixture() {
  const rng = xorshift32(2627);
  const bounds = { min: { x: 0, y: 0 }, max: { x: 12000, y: 12000 } };
  const rounds = [];
  const games = [];

  // Defender centroid D ~ (6000, 2000), Attacker centroid A ~ (6000, 10000) -> separation 80 m (>= 10 m)
  // Forward point near (6000, 7000): ||x-D|| = 50 m, ||x-A|| = 30 m => f(x) = +20 >= +3
  // Deep point near (6000, 2500): ||x-D|| = 5 m, ||x-A|| = 75 m => f(x) = -70 <= -3
  const forwardSets = {
    '0-20': new Set([1, 2, 3, 4, 5, 6, 7, 8]),
    '20-40': new Set([9]),
    '40+': new Set([2, 7])
  };
  const obsSets = {
    '0-20': new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    '20-40': new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    '40+': new Set([1, 2, 3, 4, 5, 6, 7, 8])
  };

  for (let m = 1; m <= 4; m++) {
    const seriesId = `fic-series-${m}`;
    const gameId = `fic-game-${m}`;
    games.push({
      seriesId,
      gameId,
      map: 'quarry',
      patch: '99.1',
      winnerTeamId: m % 2 === 1 ? 'team-alpha' : 'team-beta',
      teams: [{ id: 'team-alpha' }, { id: 'team-beta' }]
    });

    for (let k = 1; k <= 5; k++) {
      const idx = (m - 1) * 5 + k; // 1..20
      const segId = `seg-${idx}`;
      const key = encodeRoundKey('val', seriesId, 1, gameId, segId, 1);
      const isWest = idx <= 14;
      const hasOp = idx <= 10;

      const jitter = Math.round((rng.nextFloat() - 0.5) * 40);
      const castPos = isWest
        ? { x: 1200 + jitter, y: 1200 + jitter, z: 0 } // cell [1,1] in [800,1600)
        : { x: 5200 + jitter, y: 5200 + jitter, z: 0 }; // cell [6,6]

      const actors = [
        {
          id: 'p-sentinel',
          team: 'team-alpha',
          agent: 'vyse',
          side: 'defender',
          prepCredits: 3200,
          prepItems: [],
          barrierCredits: 1200,
          loadout: 3900,
          items: ['vandal'],
          barrierPos: { x: 5000, y: 2000 },
          alive: true
        },
        {
          id: 'p-awper',
          team: 'team-alpha',
          agent: 'jett',
          side: 'defender',
          prepCredits: hasOp ? 5200 : 2800,
          prepItems: [],
          barrierCredits: hasOp ? 500 : 1200,
          loadout: hasOp ? 5700 : 3900,
          items: hasOp ? ['operator'] : ['vandal'],
          barrierPos: { x: 5500, y: 2000 },
          alive: true
        },
        {
          id: 'p-smoke',
          team: 'team-alpha',
          agent: 'omen',
          side: 'defender',
          prepCredits: 3900,
          prepItems: [],
          barrierCredits: 1000,
          loadout: 3900,
          items: ['phantom'],
          barrierPos: { x: 6000, y: 2000 },
          alive: true
        },
        {
          id: 'p-init',
          team: 'team-alpha',
          agent: 'sova',
          side: 'defender',
          prepCredits: 3900,
          prepItems: [],
          barrierCredits: 1000,
          loadout: 3900,
          items: ['vandal'],
          barrierPos: { x: 6500, y: 2000 },
          alive: true
        },
        {
          id: 'p-flex',
          team: 'team-alpha',
          agent: 'breach',
          side: 'defender',
          prepCredits: 3900,
          prepItems: [],
          barrierCredits: 1000,
          loadout: 3900,
          items: ['vandal'],
          barrierPos: { x: 7000, y: 2000 },
          alive: true
        },
        // 5 attackers at y=10000
        ...['e1', 'e2', 'e3', 'e4', 'e5'].map((eid, i) => ({
          id: eid,
          team: 'team-beta',
          agent: ['jett', 'omen', 'sova', 'vyse', 'breach'][i],
          side: 'attacker',
          prepCredits: 4000,
          prepItems: [],
          barrierCredits: 1000,
          loadout: 3900,
          items: ['vandal'],
          barrierPos: { x: 5000 + i * 500, y: 10000 },
          alive: true
        }))
      ];

      // Build legal stable timestamp pairs for opening Op holder across bins
      const snapshots = [];
      const weaponEvents = [];
      let endMs = 55000;
      if (hasOp) {
        const makeSnap = (tMs, ord, awpY) => ({
          tMs,
          ordinal: ord,
          phase: 'live',
          players: actors.map((a) => ({
            id: a.id,
            teamId: a.team,
            x: a.id === 'p-awper' ? 6000 : a.barrierPos.x,
            y: a.id === 'p-awper' ? awpY : a.barrierPos.y,
            alive: true
          }))
        });

        // Bin 0-20: observable for 1..10
        const y0 = forwardSets['0-20'].has(idx) ? 7000 : 2500;
        snapshots.push(makeSnap(5000, 10, y0));
        snapshots.push(makeSnap(6000, 11, y0 + 20)); // dt=1000ms, disp=20cm <= 100cm

        // Bin 20-40: observable for 1..10
        const y1 = forwardSets['20-40'].has(idx) ? 7000 : 2500;
        snapshots.push(makeSnap(25000, 20, y1));
        snapshots.push(makeSnap(26000, 21, y1 + 20));

        // Bin 40+: observable for 1..8; rounds 9 and 10 end/die before 40s or have no pair in 40+
        if (obsSets['40+'].has(idx)) {
          const y2 = forwardSets['40+'].has(idx) ? 7000 : 2500;
          snapshots.push(makeSnap(42000, 30, y2));
          snapshots.push(makeSnap(43000, 31, y2 + 20));
        } else {
          // Rounds 9 and 10 die at 35s so they are no longer at risk in 40+
          weaponEvents.push({
            kind: 'death',
            playerId: 'p-awper',
            teamId: 'team-alpha',
            itemId: null,
            pos: { x: 6000, y: 2500 },
            tMs: 35000,
            ordinal: 25,
            reversed: false
          });
        }
      }

      rounds.push({
        key,
        seriesId,
        session: 1,
        gameId,
        segmentId: segId,
        attempt: 1,
        number: k,
        map: 'quarry',
        league: 'Fiction League',
        patch: '99.1',
        scheduledStart: `2026-05-0${m}T18:00:00Z`,
        bounds,
        startMs: -15000,
        endMs,
        plantMs: null,
        winnerTeamId: idx % 2 === 1 ? 'team-alpha' : 'team-beta',
        timestampReversals: 0,
        livePauseIntervals: [],
        actors,
        casts: [
          {
            eventId: `cast-${idx}`,
            actorId: 'p-sentinel',
            teamId: 'team-alpha',
            ability: 'shear',
            occurredAt: `2026-05-0${m}T18:0${k}:00Z`,
            tMs: -3500,
            ordinal: 4,
            phase: 'prep',
            gridPos: { x: castPos.x, y: castPos.y },
            quality: {
              q: 'ok',
              pose: {
                xy: [castPos.x * 10, castPos.y * 10],
                zMm: 0,
                viewPpm: [1000000, 0, 0],
                velocityMmS: [0, 0, 0],
                hz: 5,
                q: 'ok'
              },
              rawPosCm: castPos,
              rawView: { x: 1, y: 0, z: 0 },
              rawVelCmS: { x: 0, y: 0, z: 0 },
              hollow: false,
              outOfBounds: false,
              eligibleForHardHotspot: true,
              eligibleForFitting: true,
              reason: null
            }
          }
        ],
        damages: [],
        kills: [],
        weaponEvents,
        snapshots,
        beats: [],
        flags: []
      });
    }
  }

  return { rounds, games, bounds };
}

test('§10 Quarry fixture reproduces exact 14/20 West origins and 8/10 · 1/10 · 2/8 holds through real reducer', () => {
  const { rounds, games } = buildQuarryFixture();
  const query = {
    team: 'team-alpha',
    opponents: [],
    map: 'quarry',
    leagues: ['Fiction League'],
    players: [],
    agents: ['vyse'],
    comp: [],
    patches: [],
    sides: ['defender'],
    weapons: [],
    abilities: ['shear'],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'prep',
    phase: 'prep',
    layer: 'origin',
    cell: null,
    polygon: [],
    leadMs: 2000,
    model: null
  };

  const view = executeViewQuery({
    mode: 'fiction',
    corpus: 'fiction-seed-2627',
    revision: 1,
    scope: 'complete',
    query,
    rounds,
    games
  });

  const vRes = validateView(view);
  assert.equal(vRes.ok, true, vRes.errors.join('; '));

  // Verify 14/20 West origins in cell [1,1]
  const westMark = view.marks.find((m) => m.cell[0] === 1 && m.cell[1] === 1);
  assert.ok(westMark, 'West cell [1,1] mark should exist');
  assert.equal(westMark.stat.hits, 14);
  assert.equal(westMark.stat.eligible, 20);
  assert.equal(westMark.stat.observed, 20);
  assert.equal(westMark.stat.series, 3);
  assert.equal(westMark.exceptions.length, 6);

  // Verify 8/10 · 1/10 · 2/8 forward holds through summarizeAngleWindows
  const ang = summarizeAngleWindows({
    rounds,
    teamId: 'team-alpha',
    side: 'defender',
    weaponId: 'operator'
  });
  const byBin = Object.fromEntries(ang.windows.map((w) => [w.bin, w]));
  assert.equal(byBin['0-20'].forward, 8);
  assert.equal(byBin['0-20'].observable, 10);
  assert.equal(byBin['20-40'].forward, 1);
  assert.equal(byBin['20-40'].observable, 10);
  assert.equal(byBin['40+'].forward, 2);
  assert.equal(byBin['40+'].observable, 8);
});
