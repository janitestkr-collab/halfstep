// Query filter semantics, Fisher exact test, deterministic advice rule table, and veto table tests (§6.1, §7.1).

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuarryFixture } from './fixtures.test.mjs';
import { executeViewQuery, findMostRestrictiveFilter, formatDenominatorSentence } from '../engine/query.mjs';
import { buildPracticeCall, computeDrillTimeMs } from '../engine/advice.mjs';
import { buildVetoTable } from '../engine/veto.mjs';
import { adjustBonferroni, fisherExactTwoSided } from '../engine/bootstrap.mjs';

test('same-participant player+agent filter, comp multiset, empty N suggestion, and polygon override (§7.1)', () => {
  const { rounds, games } = buildQuarryFixture();

  // Player p-sentinel plays vyse; filtering players=['p-sentinel'] AND agents=['jett'] must return 0 rounds!
  const mismatchQuery = {
    team: 'team-alpha',
    opponents: [],
    map: 'quarry',
    leagues: ['Fiction League'],
    players: ['p-sentinel'],
    agents: ['jett'],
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
  const emptyView = executeViewQuery({
    mode: 'fiction',
    corpus: 'fic-1',
    revision: 1,
    query: mismatchQuery,
    rounds,
    games
  });
  assert.equal(emptyView.marks.length, 0);

  const suggestion = findMostRestrictiveFilter(rounds, emptyView.query);
  assert.ok(suggestion.dimension === 'players' || suggestion.dimension === 'agents');
  assert.equal(suggestion.recoveredRounds, 20);
  assert.ok(formatDenominatorSentence(emptyView.query, 0).includes('0 eligible rounds'));

  // Sorted 5-agent comp multiset matches regardless of input agent order
  const compView = executeViewQuery({
    mode: 'fiction',
    corpus: 'fic-1',
    revision: 2,
    query: {
      ...mismatchQuery,
      players: [],
      agents: ['vyse'],
      comp: [['vyse', 'sova', 'omen', 'jett', 'breach']]
    },
    rounds,
    games
  });
  assert.equal(compView.marks[0].stat.eligible, 20);

  // Polygon override covering only West cell [800..1600 cm] = [8000..16000 mm]
  const polyView = executeViewQuery({
    mode: 'fiction',
    corpus: 'fic-1',
    revision: 3,
    query: {
      ...mismatchQuery,
      players: [],
      agents: ['vyse'],
      polygon: [
        [8000, 8000],
        [16000, 8000],
        [16000, 16000],
        [8000, 16000]
      ]
    },
    rounds,
    games
  });
  assert.equal(polyView.marks.length, 1);
  assert.equal(polyView.marks[0].stat.hits, 14);
});

test('advice rule table checks comp utility match, drill time >=10 contacts across >=3 series, and self-scout framing (§6.1)', () => {
  // Drill time requires >= 10 contacts and >= 3 series
  assert.equal(computeDrillTimeMs({ contactTimesMs: [5000, 6000, 7000], seriesCount: 3, leadMs: 2000 }), null);
  const times10 = [4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000];
  const drillMs = computeDrillTimeMs({ contactTimesMs: times10, seriesCount: 3, leadMs: 2000 });
  assert.ok(drillMs !== null && drillMs >= 4000 && drillMs <= 5000);

  const mockOpProfile = {
    id: 'operator',
    holder: { series: 4 },
    windows: [{ bin: '0-20', forward: 5, deep: 1 }],
    contacts: times10.map((ms, i) => ({ round: `r${i}`, subject: 'p1', event: null, ms, ordinal: i }))
  };

  // Comp with NO recon/flash/smoke utility -> "No matching utility in this comp"
  const noCompCall = buildPracticeCall({
    weaponProfile: mockOpProfile,
    selectedComp: ['reyna', 'chamber', 'sage', 'deadlock', 'iso']
  });
  assert.equal(noCompCall.action, 'No matching utility in this comp');

  // Self-scout framing
  const selfCall = buildPracticeCall({
    weaponProfile: mockOpProfile,
    selectedComp: ['sova', 'omen', 'jett', 'vyse', 'breach'],
    selfScout: true
  });
  assert.ok(selfCall.action.startsWith('Which habit should we vary?'));
});

test('veto table reports explicit pick/ban only (null when absent) and Fisher exact + Bonferroni work cleanly (§6.1, §7.1)', () => {
  const games = [
    { seriesId: 's1', gameId: 'g1', map: 'quarry', patch: '1.0', winnerTeamId: 't1', teams: [{ id: 't1' }, { id: 't2' }] },
    { seriesId: 's2', gameId: 'g2', map: 'basin', patch: '1.1', winnerTeamId: 't2', teams: [{ id: 't1' }, { id: 't2' }] }
  ];
  const noDraftRows = buildVetoTable({ games, teamId: 't1' });
  assert.equal(noDraftRows[0].picks, null);
  assert.equal(noDraftRows[0].bans, null);

  const withDraftRows = buildVetoTable({
    games,
    teamId: 't1',
    draftActions: [
      { type: 'pick', teamId: 't1', map: 'quarry' },
      { type: 'ban', teamId: 't1', map: 'basin' }
    ]
  });
  const qRow = withDraftRows.find((r) => r.map === 'quarry');
  const bRow = withDraftRows.find((r) => r.map === 'basin');
  assert.equal(qRow.picks, 1);
  assert.equal(bRow.bans, 1);

  // Fisher exact test known 2x2 table [[10, 0], [0, 10]] has very small p-value
  const p = fisherExactTwoSided(10, 0, 0, 10);
  assert.ok(p > 0 && p < 1e-4);
  assert.equal(adjustBonferroni(0.2, 10), 1);
});
