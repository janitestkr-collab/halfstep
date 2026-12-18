// Reducer & UndoJournal hostile counterexample tests (§3.1, §3.2, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import { SeriesReducer, mergeSeriesState } from '../local/reducer.mjs';
import { parseCsv, parseExplicitBool } from '../local/indexes.mjs';

function mkFullState(valid, games) {
  return {
    id: 'syn-series-1',
    valid,
    started: true,
    finished: true,
    games
  };
}

function mkGame(gameId, roundId, winnerId, itemsByPlayer = {}) {
  return {
    id: gameId,
    sequenceNumber: 1,
    map: { id: 'quarry', name: 'Quarry', bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } } },
    titleVersion: { name: '10.0' },
    started: true,
    finished: true,
    paused: false,
    teams: [
      {
        id: 't1',
        name: 'Alpha',
        side: 'defender',
        score: 1,
        won: winnerId === 't1',
        players: [
          {
            id: 'p1',
            character: { id: 'vyse', name: 'Vyse' },
            money: 3000,
            loadoutValue: 4000,
            alive: true,
            position: { x: 2000, y: 2000 },
            inventory: {
              items: (itemsByPlayer.p1 ?? ['operator', 'classic']).map((id) => ({
                id,
                name: id,
                quantity: 1
              }))
            }
          }
        ]
      },
      {
        id: 't2',
        name: 'Beta',
        side: 'attacker',
        score: 0,
        won: winnerId === 't2',
        players: [
          {
            id: 'p2',
            character: { id: 'jett', name: 'Jett' },
            money: 3000,
            loadoutValue: 4000,
            alive: true,
            position: { x: 8000, y: 8000 },
            inventory: { items: [{ id: 'vandal', name: 'vandal', quantity: 1 }] }
          }
        ]
      }
    ],
    segments: [
      {
        id: roundId,
        type: 'round',
        sequenceNumber: 1,
        started: true,
        finished: true,
        teams: [
          { id: 't1', side: 'defender', won: winnerId === 't1' },
          { id: 't2', side: 'attacker', won: winnerId === 't2' }
        ]
      }
    ]
  };
}

test('CSV parser handles BOM, quoted commas, doubled quotes, CRLF, quoted newlines, and explicit booleans', () => {
  const csv = '\uFEFFa,b,c\r\n"hello, ""world""",True,"line1\nline2"\r\nx,False,y\r\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].a, 'hello, "world"');
  assert.equal(parseExplicitBool(rows[0].b), true);
  assert.equal(rows[0].c, 'line1\nline2');
  assert.equal(parseExplicitBool(rows[1].b), false);
  assert.throws(() => parseExplicitBool('yes'));
});

test('includesFullState=true on state-less grid-ended-feed NEVER erases lastFullSeriesState (§3.1)', () => {
  const reducer = new SeriesReducer({ seriesId: 'syn-1' });
  const game = mkGame('g1', 'r1', 't1');

  reducer.processEnvelope({
    sequenceNumber: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    correlationId: 'c0',
    events: [{ id: 'e0', type: 'grid-started-feed', includesFullState: true, seriesState: null }]
  });
  reducer.processEnvelope({
    sequenceNumber: 2,
    occurredAt: '2026-01-01T00:00:01Z',
    correlationId: 'c1',
    events: [
      {
        id: 'e1',
        type: 'series-started-game',
        includesFullState: true,
        actor: { type: 'series', id: 'syn-1' },
        target: { type: 'game', id: 'g1' },
        seriesState: mkFullState(true, [game])
      }
    ]
  });
  reducer.processEnvelope({
    sequenceNumber: 3,
    occurredAt: '2026-01-01T00:00:02Z',
    correlationId: 'c2',
    events: [
      { id: 'e2', type: 'game-started-round', actor: { type: 'game', id: 'g1' }, target: { type: 'round', id: 'r1', state: { sequenceNumber: 1 } }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e3', type: 'round-ended-freezetime', actor: { type: 'round', id: 'r1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e4', type: 'team-won-round', actor: { type: 'team', id: 't1' }, target: { type: 'round', id: 'r1' }, includesFullState: false },
      { id: 'e5', type: 'game-ended-round', actor: { type: 'game', id: 'g1' }, target: { type: 'round', id: 'r1', state: { finished: true, teams: [{ id: 't1', won: true }] } }, includesFullState: true, seriesState: mkFullState(true, [game]) }
    ]
  });
  // State-less end marker with includesFullState=true!
  reducer.processEnvelope({
    sequenceNumber: 4,
    occurredAt: '2026-01-01T00:00:03Z',
    correlationId: 'c3',
    events: [{ id: 'e6', type: 'grid-ended-feed', includesFullState: true, seriesState: null }]
  });

  const out = reducer.finish();
  assert.equal(out.sessions.length, 1);
  assert.equal(out.sessions[0].valid, true);
  assert.equal(out.sessions[0].games.length, 1);
  assert.equal(out.sessions[0].games[0].rounds.length, 1);
});

test('partial merge preserves untouched siblings and explicit null distinct from missing', () => {
  const base = {
    valid: true,
    games: [{ id: 'g1', teams: [{ id: 't1', players: [{ id: 'p1', money: 4700 }, { id: 'p2', money: 2100 }] }] }]
  };
  const patched = mergeSeriesState(base, {
    games: [{ id: 'g1', teams: [{ id: 't1', players: [{ id: 'p1', money: null }] }] }]
  });
  assert.equal(patched.games[0].teams[0].players[0].money, null);
  assert.equal(patched.games[0].teams[0].players[1].money, 2100);
});

test('delta tombstone player-dropped-item removes dropped weapon without deleting untouched sibling items', () => {
  const reducer = new SeriesReducer({ seriesId: 'syn-drop' });
  const game = mkGame('g1', 'r1', 't1', { p1: ['operator', 'classic'] });

  reducer.processEnvelope({
    sequenceNumber: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    correlationId: 'c0',
    events: [{ id: 'e0', type: 'grid-started-feed', includesFullState: true, seriesState: null }]
  });
  reducer.processEnvelope({
    sequenceNumber: 2,
    occurredAt: '2026-01-01T00:00:01Z',
    correlationId: 'c1',
    events: [
      { id: 'e1', type: 'series-started-game', actor: { id: 'syn-drop' }, target: { id: 'g1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e2', type: 'game-started-round', actor: { id: 'g1' }, target: { id: 'r1', state: { sequenceNumber: 1 } }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e3', type: 'round-ended-freezetime', actor: { id: 'r1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      {
        id: 'e4',
        type: 'player-dropped-item',
        includesFullState: false,
        actor: { id: 'p1', state: { teamId: 't1', game: { position: { x: 2000, y: 2000 } } } },
        target: { id: 'operator', state: { id: 'operator', statePath: [] } } // empty statePath tombstone!
      }
    ]
  });

  const p1Items = reducer.current.seriesState.games[0].teams[0].players[0].inventory.items.map((x) => x.id);
  assert.deepEqual(p1Items, ['classic']);
});

test('repeated correlation player-!used-ability triggers ambiguous-inverse quarantine, while session 2 stays clean (§3.1, §11.1.2)', () => {
  const reducer = new SeriesReducer({ seriesId: 'syn-ambig' });
  const game = mkGame('g1', 'r1', 't1');

  // Session 1: 2 casts under SAME correlationId, then 1 inverse -> ambiguous -> round quarantined!
  reducer.processEnvelope({
    sequenceNumber: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    correlationId: 's1-0',
    events: [{ id: 'e0', type: 'grid-started-feed', includesFullState: true, seriesState: null }]
  });
  reducer.processEnvelope({
    sequenceNumber: 2,
    occurredAt: '2026-01-01T00:00:01Z',
    correlationId: 's1-dup',
    events: [
      { id: 'e1', type: 'series-started-game', actor: { id: 'syn-ambig' }, target: { id: 'g1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e2', type: 'game-started-round', actor: { id: 'g1' }, target: { id: 'r1', state: { sequenceNumber: 1 } }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e3', type: 'player-used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } },
      { id: 'e4', type: 'player-used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } },
      { id: 'e5', type: 'player-!used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } },
      { id: 'e6', type: 'round-ended-freezetime', actor: { id: 'r1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e7', type: 'game-ended-round', actor: { id: 'g1' }, target: { id: 'r1', state: { finished: true, teams: [{ id: 't1', won: true }] } }, includesFullState: true, seriesState: mkFullState(true, [game]) }
    ]
  });
  reducer.processEnvelope({
    sequenceNumber: 3,
    occurredAt: '2026-01-01T00:00:05Z',
    correlationId: 's1-end',
    events: [{ id: 'e8', type: 'grid-ended-feed', includesFullState: true, seriesState: null }]
  });

  // Session 2: independent session starting at sequenceNumber 1 with clean unique undo
  const game2 = mkGame('g2', 'r1', 't1');
  reducer.processEnvelope({
    sequenceNumber: 1,
    occurredAt: '2026-01-01T01:00:00Z',
    correlationId: 's2-0',
    events: [{ id: 's2-e0', type: 'grid-started-feed', includesFullState: true, seriesState: null }]
  });
  reducer.processEnvelope({
    sequenceNumber: 2,
    occurredAt: '2026-01-01T01:00:01Z',
    correlationId: 's2-clean-undo',
    events: [
      { id: 's2-e1', type: 'series-started-game', actor: { id: 'syn-ambig' }, target: { id: 'g2' }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 's2-e2', type: 'game-started-round', actor: { id: 'g2' }, target: { id: 'r1', state: { sequenceNumber: 1 } }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 's2-e3', type: 'player-used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } },
      { id: 's2-e4', type: 'player-!used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } }
    ]
  });
  reducer.processEnvelope({
    sequenceNumber: 3,
    occurredAt: '2026-01-01T01:00:03Z',
    correlationId: 's2-keep',
    events: [
      { id: 's2-e5', type: 'player-used-ability', actor: { id: 'p1', state: { teamId: 't1' } }, target: { id: 'shear' } },
      { id: 's2-e6', type: 'round-ended-freezetime', actor: { id: 'r1' }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 's2-e7', type: 'game-ended-round', actor: { id: 'g2' }, target: { id: 'r1', state: { finished: true, teams: [{ id: 't1', won: true }] } }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 's2-e8', type: 'grid-ended-feed', includesFullState: true, seriesState: null }
    ]
  });

  const out = reducer.finish();
  assert.equal(out.sessions.length, 2);
  // Session 1 round quarantined due to ambiguous inverse!
  assert.equal(out.sessions[0].games[0].rounds.length, 0);
  assert.ok(out.sessions[0].anomalies.some((a) => a.reason === 'ambiguous_inverse'));
  // Session 2 preserved clean replay with exactly 1 active cast (first reversed cleanly, second kept)
  assert.equal(out.sessions[1].games[0].rounds.length, 1);
  assert.equal(out.sessions[1].games[0].rounds[0].casts.length, 1);
  assert.equal(out.sessions[1].games[0].rounds[0].casts[0].eventId, 's2-e5');
});

test('reversed series-!started-game tombstones game and its rounds, and timestamp reversal flags round without sorting', () => {
  const reducer = new SeriesReducer({ seriesId: 'syn-rev' });
  const game = mkGame('g1', 'r1', 't1');
  const game2 = mkGame('g2', 'r1', 't1');

  reducer.processEnvelope({
    sequenceNumber: 1,
    occurredAt: '2026-01-01T00:00:10Z',
    correlationId: 'c1',
    events: [
      { id: 'e0', type: 'grid-started-feed', includesFullState: true, seriesState: null },
      { id: 'e1', type: 'series-started-game', actor: { id: 'syn-rev' }, target: { id: 'g1' }, includesFullState: true, seriesState: mkFullState(true, [game]) },
      { id: 'e2', type: 'game-started-round', actor: { id: 'g1' }, target: { id: 'r1', state: { sequenceNumber: 1 } } },
      { id: 'e3', type: 'series-!started-game', actor: { id: 'syn-rev' }, target: { id: 'g1' } }
    ]
  });
  reducer.processEnvelope({
    sequenceNumber: 2,
    occurredAt: '2026-01-01T00:00:05Z', // earlier timestamp than seq 1 -> reversal!
    correlationId: 'c2',
    events: [
      { id: 'e4', type: 'series-started-game', actor: { id: 'syn-rev' }, target: { id: 'g2' }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 'e5', type: 'game-started-round', actor: { id: 'g2' }, target: { id: 'r1', state: { sequenceNumber: 1 } }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 'e6', type: 'round-ended-freezetime', actor: { id: 'r1' }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 'e7', type: 'game-ended-round', actor: { id: 'g2' }, target: { id: 'r1', state: { finished: true, teams: [{ id: 't1', won: true }] } }, includesFullState: true, seriesState: mkFullState(true, [game2]) },
      { id: 'e8', type: 'grid-ended-feed', includesFullState: true, seriesState: null }
    ]
  });

  const out = reducer.finish();
  assert.equal(out.sessions[0].timestampReversals, 1);
  assert.equal(out.sessions[0].games.length, 1);
  assert.equal(out.sessions[0].games[0].gameId, 'g2');
});
