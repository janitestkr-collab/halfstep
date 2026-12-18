import test from 'node:test';
import assert from 'node:assert/strict';
import * as veto from '../engine/veto.mjs';

const { buildVetoTable } = veto;

function game(seriesId, gameId, map, winnerTeamId = 'team-a', patch = '1.0', teams = [{ id: 'team-a' }, { id: 'team-b' }]) {
  return { seriesId, gameId, map, winnerTeamId, patch, teams };
}

function action(type, map, teamId = 'team-a') {
  return { type, map, teamId };
}

test('selected pool deduplicates normalized map IDs in first-seen order before sorting', () => {
  const visited = [];
  class RecordingSetups extends Map {
    get(map) {
      visited.push(map);
      return super.get(map);
    }
  }
  const pool = ['Basin', 'QUARRY', 'basin', 'Ascent', 'quarry'];
  const rows = buildVetoTable({ games: [], teamId: 'team-a', allowedPool: pool, setupByMap: new RecordingSetups() });
  assert.deepEqual(visited, ['basin', 'quarry', 'ascent']);
  assert.deepEqual(rows.map((row) => row.map), ['ascent', 'basin', 'quarry']);
  assert.deepEqual(pool, ['Basin', 'QUARRY', 'basin', 'Ascent', 'quarry']);
});

test('veto counts guard accepts zero, null, and counts exactly at matchN', () => {
  assert.equal(typeof veto.validateVetoCounts, 'function');
  for (const counts of [
    { matchN: 0, picks: null, bans: null },
    { matchN: 0, picks: 0, bans: 0 },
    { matchN: 3, picks: 1, bans: 2 },
    { matchN: 5, picks: null, bans: 5 },
    { matchN: 0, picks: null, bans: 3, totalSeries: 4 },
    { matchN: 1, picks: 1, bans: 3, totalSeries: 4 }
  ]) {
    assert.deepEqual(veto.validateVetoCounts(counts), { ok: true, errors: [] });
  }
});

test('veto counts guard reports negative, invalid, and excessive counts', () => {
  assert.equal(typeof veto.validateVetoCounts, 'function');
  for (const counts of [
    { matchN: -1, picks: 0, bans: 0 },
    { matchN: 3, picks: -1, bans: 0 },
    { matchN: 3, picks: 0, bans: -1 },
    { matchN: 3, picks: 2, bans: 2 },
    { matchN: 3, picks: 4, bans: null },
    { matchN: 0, picks: null, bans: 1 },
    { matchN: 1, picks: 2, bans: 0, totalSeries: 4 },
    { matchN: 0, picks: null, bans: 5, totalSeries: 4 },
    { matchN: 1, picks: 1, bans: 4, totalSeries: 4 },
    { matchN: 1, picks: 1, bans: 0, totalSeries: 0 },
    { matchN: 0, picks: 0, bans: 0, totalSeries: -1 },
    { matchN: 0, picks: 0, bans: 0, totalSeries: 0.5 },
    { matchN: 0, picks: 0, bans: 0, totalSeries: null },
    { matchN: 3, picks: 0.5, bans: 0 },
    { matchN: 3, picks: NaN, bans: 0 },
    { matchN: Infinity, picks: 0, bans: 0 },
    { matchN: 3, picks: '1', bans: 0 }
  ]) {
    const result = veto.validateVetoCounts(counts);
    assert.equal(result.ok, false, JSON.stringify(counts));
    assert.ok(Array.isArray(result.errors) && result.errors.length > 0);
  }
});

test('veto table rejects explicit counts exceeding matchN with structured corruption details', () => {
  for (const draftActions of [
    [action('pick', 'quarry'), action('ban', 'quarry')],
    [action('pick', 'quarry'), action('pick', 'quarry')],
    [action('ban', 'quarry'), action('ban', 'quarry')]
  ]) {
    assert.throws(
      () => buildVetoTable({ games: [game('s1', 'g1', 'quarry')], teamId: 'team-a', draftActions }),
      (error) => error.code === 'CORRUPT' && error.map === 'quarry' && Array.isArray(error.errors) && error.errors.length > 0
    );
  }
});

test('draft counts are bounded by distinct series rather than game count', () => {
  assert.throws(
    () => buildVetoTable({
      games: [game('s1', 'g1', 'quarry'), game('s1', 'g2', 'quarry')],
      teamId: 'team-a',
      draftActions: [action('pick', 'quarry'), action('ban', 'quarry')]
    }),
    (error) => error.code === 'CORRUPT' && error.map === 'quarry'
  );
});

test('a pick for an unplayed map is rejected when matchN is zero', () => {
  assert.throws(
    () => buildVetoTable({ games: [game('s1', 'g1', 'quarry')], teamId: 'team-a', draftActions: [action('pick', 'basin')] }),
    (error) => error.code === 'CORRUPT' && error.map === 'basin' && error.errors.length > 0
  );
});

test('an unplayed perma-ban is valid using distinct series from games and draft actions', () => {
  const rows = buildVetoTable({
    games: [game('s1', 'g1', 'quarry'), game('s1', 'g2', 'quarry'), game('s2', 'g3', 'quarry'), game('s3', 'g4', 'quarry')],
    teamId: 'team-a',
    draftActions: [
      { ...action('ban', 'basin'), seriesId: 's1' },
      { ...action('ban', 'basin'), seriesId: 's2' },
      { ...action('ban', 'basin'), seriesId: 's4' },
      { ...action('ban', 'ascent'), seriesId: 's1' },
      { ...action('ban', 'ascent'), seriesId: 's2' },
      { ...action('ban', 'ascent'), seriesId: 's3' },
      { ...action('ban', 'ascent'), seriesId: 's4' }
    ]
  });
  const basin = rows.find((row) => row.map === 'basin');
  assert.deepEqual({ matchN: basin.matchN, picks: basin.picks, bans: basin.bans }, { matchN: 0, picks: null, bans: 3 });
  const ascent = rows.find((row) => row.map === 'ascent');
  assert.deepEqual({ matchN: ascent.matchN, picks: ascent.picks, bans: ascent.bans }, { matchN: 0, picks: null, bans: 4 });
});

test('bans exceeding distinct total series produce structured corruption details', () => {
  assert.throws(
    () => buildVetoTable({
      games: [game('s1', 'g1', 'quarry'), game('s1', 'g2', 'quarry')],
      teamId: 'team-a',
      draftActions: [
        { ...action('ban', 'basin'), seriesId: 's1' },
        { ...action('ban', 'basin'), seriesId: 's2' },
        { ...action('ban', 'basin'), seriesId: 's2' },
        action('ban', 'basin')
      ]
    }),
    (error) => error.code === 'CORRUPT' && error.map === 'basin' && Array.isArray(error.errors) && error.errors.length > 0
  );
});

test('explicit picks and bans are counted per team and map up to matchN', () => {
  const rows = buildVetoTable({
    games: [game('s1', 'g1', 'Quarry'), game('s2', 'g2', 'quarry'), game('s3', 'g3', 'quarry')],
    teamId: 'team-a',
    draftActions: [action('pick', 'QUARRY'), action('ban', 'quarry'), action('ban', 'quarry'), action('pick', 'quarry', 'team-b')]
  });
  assert.equal(rows.length, 1);
  assert.deepEqual({ matchN: rows[0].matchN, picks: rows[0].picks, bans: rows[0].bans }, { matchN: 3, picks: 1, bans: 2 });
});

test('without explicit drafts picks and bans remain unknown rather than inferred', () => {
  const [row] = buildVetoTable({ games: [game('s1', 'g1', 'quarry')], teamId: 'team-a' });
  assert.equal(row.picks, null);
  assert.equal(row.bans, null);
});

test('allowed and removed pools filter games and actions; removal overrides pinning', () => {
  const rows = buildVetoTable({
    games: [game('s1', 'g1', 'quarry'), game('s2', 'g2', 'basin'), game('s3', 'g3', 'ascent')],
    teamId: 'team-a',
    allowedPool: ['QUARRY', 'BASIN'],
    removedMaps: ['Basin'],
    pinnedMaps: ['BASIN'],
    draftActions: [action('pick', 'QUARRY'), action('ban', 'basin'), action('ban', 'ascent')]
  });
  assert.deepEqual(rows.map((row) => row.map), ['quarry']);
  assert.equal(rows[0].picks, 1);
  assert.equal(rows[0].bans, null);
});

test('empty pool is unrestricted and ignores games from other teams', () => {
  const games = [game('s1', 'g1', 'basin'), game('s2', 'g2', 'quarry', 'team-b', '1.0', [{ id: 'team-b' }])];
  for (const allowedPool of [undefined, null, []]) {
    const rows = buildVetoTable({ games, teamId: 'team-a', allowedPool });
    assert.deepEqual(rows.map((row) => row.map), ['basin']);
  }
});

test('veto rows count distinct series and games, wins, latest patch, and custom setup', () => {
  const customSetup = { unit: 'round', hits: 2, eligible: 3, observed: 2, series: 2, games: 3, unknown: 1, win: null, lowBp: null, highBp: null };
  const [row] = buildVetoTable({
    games: [game('s1', 'g1', 'quarry', 'team-a', '1.1'), game('s1', 'g2', 'quarry', 'team-b', '1.3'), game('s2', 'g3', 'quarry', null, '1.2')],
    teamId: 'team-a',
    setupByMap: new Map([['quarry', customSetup]])
  });
  assert.deepEqual(row, { map: 'quarry', matchN: 2, gameN: 3, wins: 1, picks: null, bans: null, patch: '1.3', setup: customSetup });
});

test('default setup reports zero round coverage and map support', () => {
  const [row] = buildVetoTable({ games: [game('s1', 'g1', 'basin')], teamId: 'team-a' });
  assert.deepEqual(row.setup, { unit: 'round', hits: 0, eligible: 0, observed: 0, series: 1, games: 1, unknown: 0, win: null, lowBp: null, highBp: null });
});

test('sorting prioritizes pins, then game counts, then code-unit map ID regardless of input order', () => {
  const games = [game('s1', 'g1', 'zeta'), game('s2', 'g2', 'éclair'), game('s3', 'g3', 'alpha'), game('s4', 'g4', 'basin'), game('s5', 'g5', 'basin')];
  const params = { games, teamId: 'team-a', pinnedMaps: ['ZETA', 'ÉCLAIR'] };
  assert.deepEqual(buildVetoTable(params).map((row) => row.map), ['zeta', 'éclair', 'basin', 'alpha']);
  assert.deepEqual(buildVetoTable({ ...params, games: [...games].reverse() }).map((row) => row.map), ['zeta', 'éclair', 'basin', 'alpha']);
});