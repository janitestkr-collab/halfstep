// Comprehensive regression tests reproducing all 19 Stage 4 Blind G3 audit counterexamples
// (P0-1, P0-2, P1-1..P1-12, P2-1..P2-5). Synthetic data only — zero raw GRID files.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

import { encodeRoundKey } from '../contracts/canonical.mjs';
import { validateView } from '../contracts/validate.mjs';
import { checkLicense } from '../local/expiry.mjs';
import { SHARD_FORMAT_VERSION, compactSeriesPayload, loadManifest } from '../local/compact.mjs';
import { ingestSeriesBatch } from '../local/cli.mjs';
import { loadIndexes } from '../local/indexes.mjs';
import { SeriesReducer, mergeSeriesState, projectSeriesState } from '../local/reducer.mjs';
import { evaluateCastQuality, inferGameSampling } from '../local/quality.mjs';
import { createLocalServer } from '../local/serve.mjs';
import { executeViewQuery } from '../engine/query.mjs';
import { classifyHolderBin, summarizeAngleWindows } from '../engine/angles.mjs';
import { summarizeWeaponPossession } from '../engine/possession.mjs';
import { buildPracticeCall } from '../engine/advice.mjs';
import { evaluatePromotionGate } from '../engine/uncertainty.mjs';
import { runLandmarkTrial } from '../engine/trial.mjs';
import { createLoopbackAdapter } from '../web/adapters/loopback.mjs';
import { createWorkbenchState, createExpiryMonitor } from '../web/state.mjs';
import { createPlaybackCursor } from '../web/cursor.mjs';
import { renderPrintBrief } from '../web/brief.mjs';
import { computeCellRectCm, computeValidatedCastFan } from '../web/canvas.mjs';
import { createAccessController } from '../web/access.mjs';
import { verifySarifObject } from '../tools/verify-sarif.mjs';
import { buildQuarryFixture } from './fixtures.test.mjs';

function makeCsv(cols, rows) {
  return [cols.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
}

function httpRequest(opts, bodyStr = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function createTempSyntheticStarter({
  eventName = 'Synthetic Cup',
  extraLiveSnapshot = false,
  firstCastOob = false,
  allPartialOnly = false,
  damageInverse = false,
  dropInverseNoFreezeFullState = false,
  roundsCount = 2
} = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-audit-reg-'));
  const dataDir = path.join(baseDir, 'starter');
  const cacheDir = path.join(baseDir, 'cache');

  fs.mkdirSync(path.join(dataDir, 'val'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'val-ability-supplements'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'LICENSE.md'), 'Synthetic audit regression license.\n', 'utf8');

  const seriesId = 'syn9901';
  const gameId = 'game-reg-1';
  const mapName = 'quarry';
  const patchStr = '11.04';

  const makePlayers = (prefix, side, baseX, baseY, hasOp) => [
    {
      id: `${prefix}1`,
      character: { id: side === 'defender' ? 'vyse' : 'sova', name: side === 'defender' ? 'Vyse' : 'Sova' },
      money: 5200,
      loadoutValue: 4100,
      alive: true,
      position: { x: baseX, y: baseY },
      inventory: { items: [{ id: 'vandal', name: 'Vandal', quantity: 1 }] }
    },
    {
      id: `${prefix}2`,
      character: { id: 'jett', name: 'Jett' },
      money: 5000,
      loadoutValue: hasOp ? 5700 : 3900,
      alive: true,
      position: { x: baseX + 200, y: baseY + 100 },
      inventory: {
        items: hasOp
          ? [{ id: 'operator', name: 'Operator', quantity: 1 }]
          : [{ id: 'phantom', name: 'Phantom', quantity: 1 }]
      }
    },
    {
      id: `${prefix}3`,
      character: { id: 'omen', name: 'Omen' },
      money: 3200,
      loadoutValue: 3900,
      alive: true,
      position: { x: baseX + 400, y: baseY },
      inventory: { items: [{ id: 'phantom', name: 'Phantom', quantity: 1 }] }
    },
    {
      id: `${prefix}4`,
      character: { id: 'viper', name: 'Viper' },
      money: 3000,
      loadoutValue: 3900,
      alive: true,
      position: { x: baseX + 600, y: baseY },
      inventory: { items: [{ id: 'phantom', name: 'Phantom', quantity: 1 }] }
    },
    {
      id: `${prefix}5`,
      character: { id: 'killjoy', name: 'Killjoy' },
      money: 3100,
      loadoutValue: 3900,
      alive: true,
      position: { x: baseX + 800, y: baseY },
      inventory: { items: [{ id: 'vandal', name: 'Vandal', quantity: 1 }] }
    }
  ];

  const makeGameState = (segments, finished = false, hasOp = true) => ({
    id: gameId,
    sequenceNumber: 1,
    map: { name: mapName, bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } } },
    titleVersion: { name: patchStr },
    clock: { currentSeconds: 100 },
    started: true,
    finished,
    paused: false,
    teams: [
      {
        id: 'syn-team-a',
        name: 'SynAlpha',
        side: 'defender',
        score: 1,
        won: true,
        players: makePlayers('pa', 'defender', 2000, 4000, hasOp)
      },
      {
        id: 'syn-team-b',
        name: 'SynBeta',
        side: 'attacker',
        score: 1,
        won: false,
        players: makePlayers('pb', 'attacker', 8000, 4000, false)
      }
    ],
    segments
  });

  const envelopes = [];
  const supplements = [];
  let seq = 1;
  const fullFlag = !allPartialOnly;
  const pushEnv = (occurredAt, events, corrId = null) => {
    envelopes.push({
      id: `env-${seq}`,
      correlationId: corrId ?? `corr-${seq}`,
      occurredAt,
      seriesId,
      sequenceNumber: seq,
      events
    });
    seq += 1;
  };

  pushEnv('2026-12-01T10:00:00.000Z', [{ id: 'ev-start', type: 'grid-started-feed', includesFullState: false }]);

  const doneSegs = [];
  const firstSegOpen = {
    id: 'round-1',
    type: 'round',
    sequenceNumber: 1,
    finished: false,
    teams: [
      { id: 'syn-team-a', side: 'defender', won: false },
      { id: 'syn-team-b', side: 'attacker', won: false }
    ]
  };
  pushEnv('2026-12-01T10:00:01.000Z', [
    {
      id: 'ev-start-game',
      type: 'series-started-game',
      includesFullState: fullFlag,
      seriesState: { valid: true, games: [makeGameState([firstSegOpen], false, true)] }
    }
  ]);

  for (let rIdx = 1; rIdx <= roundsCount; rIdx += 1) {
    const segId = `round-${rIdx}`;
    const segOpen = {
      id: segId,
      type: 'round',
      sequenceNumber: rIdx,
      finished: false,
      teams: [
        { id: 'syn-team-a', side: 'defender', won: false },
        { id: 'syn-team-b', side: 'attacker', won: false }
      ]
    };
    const segDone = {
      ...segOpen,
      finished: true,
      teams: [
        { id: 'syn-team-a', side: 'defender', won: rIdx % 2 === 1 },
        { id: 'syn-team-b', side: 'attacker', won: rIdx % 2 === 0 }
      ]
    };
    const minStr = String(rIdx - 1).padStart(2, '0');
    const hasOp = rIdx === 1;

    pushEnv(`2026-12-01T10:${minStr}:05.000Z`, [
      {
        id: `ev-r${rIdx}-start`,
        type: 'game-started-round',
        target: { id: segId, state: { sequenceNumber: rIdx } },
        includesFullState: fullFlag,
        seriesState: { valid: true, games: [makeGameState([...doneSegs, segOpen], false, hasOp)] }
      }
    ]);

    if (dropInverseNoFreezeFullState && rIdx === 1) {
      pushEnv(
        `2026-12-01T10:${minStr}:08.000Z`,
        [
          {
            id: 'ev-drop-1',
            type: 'player-dropped-item',
            actor: { id: 'pa2', state: { teamId: 'syn-team-a', game: { position: { x: 2200, y: 4100 } } } },
            target: { id: 'operator', state: { id: 'operator', statePath: [] } }
          },
          {
            id: 'ev-undrop-1',
            type: 'player-!dropped-item',
            actor: { id: 'pa2', state: { teamId: 'syn-team-a', game: { position: { x: 2200, y: 4100 } } } },
            target: { id: 'operator', state: { id: 'operator', statePath: [] } }
          }
        ],
        'corr-drop-undo'
      );
    }

    const castX = rIdx === 1 && firstCastOob ? 15000 : rIdx === 1 ? 2000 : 6000;
    const castY = rIdx === 1 ? 4200 : 2000;
    pushEnv(`2026-12-01T10:${minStr}:10.000Z`, [
      {
        id: `ev-r${rIdx}-cast`,
        type: 'player-used-ability',
        actor: { id: 'pa1', state: { teamId: 'syn-team-a', game: { position: { x: castX, y: castY } } } },
        target: { id: 'shear', state: { id: 'shear', name: 'Shear' } }
      }
    ]);
    supplements.push({
      series_id: seriesId,
      game_id: gameId,
      grid_event_id: `ev-r${rIdx}-cast`,
      in_grid: true,
      occurred_at: `2026-12-01T10:${minStr}:10.000Z`,
      player_id: 'pa1',
      ability: 'shear',
      frame_before: { offset_ms: -100, position: { x: castX, y: castY, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
      frame_after: { offset_ms: 100, position: { x: castX, y: castY, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
      interpolated: { weight: 0.5, position: { x: castX, y: castY, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
      quality: 'ok'
    });

    if (dropInverseNoFreezeFullState && rIdx === 1) {
      pushEnv(`2026-12-01T10:${minStr}:15.000Z`, [
        {
          id: `ev-r${rIdx}-freeze-end`,
          type: 'round-ended-freezetime',
          actor: { id: segId },
          includesFullState: false
        }
      ]);
    } else {
      pushEnv(`2026-12-01T10:${minStr}:15.000Z`, [
        {
          id: `ev-r${rIdx}-freeze-end`,
          type: 'round-ended-freezetime',
          actor: { id: segId },
          includesFullState: fullFlag,
          seriesState: { valid: true, games: [makeGameState([...doneSegs, segOpen], false, hasOp)] }
        }
      ]);
    }

    if (extraLiveSnapshot && rIdx === 1) {
      pushEnv(`2026-12-01T10:${minStr}:16.000Z`, [
        {
          id: `ev-r${rIdx}-snap-1s`,
          type: 'game-state-snapshot',
          includesFullState: false,
          seriesState: { valid: true, games: [makeGameState([...doneSegs, segOpen], false, hasOp)] }
        }
      ]);
    }

    if (rIdx === 1) {
      pushEnv(
        `2026-12-01T10:${minStr}:25.000Z`,
        [
          {
            id: 'ev-r1-dmg',
            type: 'player-damaged-player',
            actor: {
              id: 'pa2',
              state: { teamId: 'syn-team-a', game: { position: { x: 2800, y: 4100 } } },
              stateDelta: { game: { damageDealtSources: [{ source: { name: 'operator' }, damageAmount: 150 }] } }
            },
            target: { id: 'pb1', state: { teamId: 'syn-team-b', game: { position: { x: 7600, y: 4100 } } } }
          },
          ...(damageInverse
            ? [
                {
                  id: 'ev-r1-undmg',
                  type: 'player-!damaged-player',
                  actor: { id: 'pa2', state: { teamId: 'syn-team-a' } },
                  target: { id: 'pb1', state: { teamId: 'syn-team-b' } }
                }
              ]
            : [])
        ],
        'corr-dmg-1'
      );
    }

    doneSegs.push(segDone);
    pushEnv(`2026-12-01T10:${minStr}:35.000Z`, [
      { id: `ev-r${rIdx}-win`, type: 'team-won-round', actor: { id: rIdx % 2 === 1 ? 'syn-team-a' : 'syn-team-b' }, target: { id: segId } },
      {
        id: `ev-r${rIdx}-end`,
        type: 'game-ended-round',
        target: { id: segId },
        includesFullState: fullFlag,
        seriesState: { valid: true, games: [makeGameState([...doneSegs], rIdx === roundsCount, hasOp)] }
      }
    ]);
  }

  pushEnv('2026-12-01T10:09:40.000Z', [{ id: 'ev-end', type: 'grid-ended-feed', includesFullState: true }]);

  const eventsFile = `val/events_${seriesId}_grid.jsonl.zst`;
  const suppFile = `val-ability-supplements/${seriesId}.jsonl.zst`;
  fs.writeFileSync(
    path.join(dataDir, ...eventsFile.split('/')),
    zlib.zstdCompressSync(Buffer.from(envelopes.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8'))
  );
  fs.writeFileSync(
    path.join(dataDir, ...suppFile.split('/')),
    zlib.zstdCompressSync(Buffer.from(supplements.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8'))
  );

  fs.writeFileSync(
    path.join(dataDir, 'val', 'series.csv'),
    makeCsv(
      ['series_id', 'event', 'stage', 'scheduled_start', 'teams', 'file', 'ability_supplement'],
      [[seriesId, eventName, 'Groups', '2026-12-01T10:00:00Z', 'SynAlpha vs SynBeta', eventsFile, suppFile]]
    )
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'games.csv'),
    makeCsv(
      [
        'title', 'series_id', 'game_id', 'game_number', 'map', 'patch', 'started_at', 'finished',
        'winner_team_id', 'team1_id', 'team1_name', 'team1_side', 'team1_score',
        'team2_id', 'team2_name', 'team2_side', 'team2_score', 'session', 'session_valid'
      ],
      [[
        'val', seriesId, gameId, '1', mapName, patchStr, '2026-12-01T10:00:01Z', 'True',
        'syn-team-a', 'syn-team-a', 'SynAlpha', 'defender', '1',
        'syn-team-b', 'SynBeta', 'attacker', '1', '1', 'True'
      ]]
    )
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'rosters.csv'),
    makeCsv(
      [
        'title', 'series_id', 'game_id', 'game_number', 'team_id', 'team_name', 'side',
        'player_id', 'player_name', 'character_id', 'character_name', 'participation_status', 'session'
      ],
      [['val', seriesId, gameId, '1', 'syn-team-a', 'SynAlpha', 'defender', 'pa1', 'Alpha1', 'vyse', 'Vyse', 'active', '1']]
    )
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'teams.csv'),
    makeCsv(
      ['title', 'team_id', 'name', 'other_names', 'series_count', 'events', 'first_seen', 'last_seen'],
      [
        ['val', 'syn-team-a', 'SynAlpha', '', '1', eventName, '2026-12-01', '2026-12-01'],
        ['val', 'syn-team-b', 'SynBeta', '', '1', eventName, '2026-12-01', '2026-12-01']
      ]
    )
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'players.csv'),
    makeCsv(
      ['title', 'player_id', 'name', 'other_names', 'latest_team_id', 'latest_team_name', 'series_count'],
      [['val', 'pa1', 'Alpha1', '', 'syn-team-a', 'SynAlpha', '1']]
    )
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'characters.csv'),
    makeCsv(['title', 'character_id', 'name', 'games_played'], [['val', 'vyse', 'Vyse', '1']])
  );
  fs.writeFileSync(
    path.join(dataDir, 'meta', 'tournaments.csv'),
    makeCsv(
      ['title', 'tournament_id', 'tournament_name', 'event', 'stage', 'series_count', 'first_scheduled', 'last_scheduled'],
      [['val', 't1', eventName, eventName, 'Groups', '1', '2026-12-01', '2026-12-01']]
    )
  );

  return { baseDir, dataDir, cacheDir, eventsPath: path.join(dataDir, ...eventsFile.split('/')) };
}

test('P0-1: fail-closed expiry rejects missing/unknown/conflicting deadlines and purges all client state on 403 EXPIRED', async () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-p01-'));
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter();
  let srv = null;
  try {
    const now = Date.parse('2026-12-20T00:00:00Z');
    // 1. Missing expiry / missing ack / unknown ack all fail closed
    assert.equal(checkLicense({ env: {}, now }).ok, false);
    assert.equal(checkLicense({ env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-15T00:00:00Z', HALFSTEP_TERMS_ACK: 'unknown' }, now }).ok, false);

    // 2. Expired receipt (2026-12-19) cannot be overridden by later env (2027-01-01)
    fs.writeFileSync(
      path.join(tmpCache, 'license-receipt.json'),
      JSON.stringify({ status: 'active', termsAcknowledged: true, expiresAt: '2026-12-19T00:00:00Z' })
    );
    const conflictExpired = checkLicense({
      now,
      cacheDir: tmpCache,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-01T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' }
    });
    assert.equal(conflictExpired.ok, false);
    assert.equal(conflictExpired.code, 'EXPIRED');

    // 3. Earliest verified deadline applies when both receipt and env are valid in future
    fs.writeFileSync(
      path.join(tmpCache, 'license-receipt.json'),
      JSON.stringify({ status: 'active', termsAcknowledged: true, expiresAt: '2027-01-10T00:00:00Z' })
    );
    const earliest = checkLicense({
      now,
      cacheDir: tmpCache,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-25T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' }
    });
    assert.equal(earliest.ok, true);
    assert.equal(earliest.expiresAt, '2027-01-10T00:00:00.000Z');

    // 4. Live loopback expiry purges view, activeReplay, compareReplay, catalog completely
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    let mockNow = Date.parse('2026-12-20T00:00:00Z');
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2026-12-21T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => mockNow
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const store = createWorkbenchState(adapter);
    const okView = await store.refresh('boot');
    assert.ok(okView);
    assert.ok(store.state.activeReplay);
    assert.ok(adapter.catalog);

    // Advance clock past deadline and re-query -> 403 EXPIRED -> all volatile client state cleared!
    mockNow = Date.parse('2026-12-22T00:00:00Z');
    const afterExp = await store.refresh('after-expiry');
    assert.equal(afterExp, null);
    assert.equal(store.state.error?.code, 'EXPIRED');
    assert.equal(store.state.view, null);
    assert.equal(store.state.activeReplay, null);
    assert.equal(store.state.compareReplay, null);
    assert.equal(adapter.catalog, null);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(tmpCache, { recursive: true, force: true });
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('P0-2: compactSeriesPayload and full local shard round-trip preserve exact 8/10 · 1/10 · 2/8 and 0/1 holds', async () => {
  assert.ok(SHARD_FORMAT_VERSION >= 2, 'SHARD_FORMAT_VERSION must be bumped to invalidate v1 shards');

  const { rounds, games } = buildQuarryFixture();
  const holdQuery = {
    team: 'team-alpha',
    opponents: [],
    map: 'quarry',
    leagues: ['Fiction League'],
    players: [],
    agents: [],
    comp: [],
    patches: [],
    sides: ['defender'],
    weapons: ['operator'],
    abilities: [],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'all',
    phase: null,
    layer: 'hold',
    cell: null,
    polygon: [],
    leadMs: 2000,
    model: null
  };

  // Before compact
  const beforeView = executeViewQuery({
    mode: 'local',
    corpus: 'fiction-seed-2627',
    revision: 1,
    scope: 'complete',
    query: holdQuery,
    rounds,
    games
  });
  const beforeBins = beforeView.profiles[0].windows.map((w) => `${w.forward}/${w.observable}`);
  assert.deepEqual(beforeBins, ['8/10', '1/10', '2/8']);

  // After compactSeriesPayload (without opts.holdExtractor, just like local/cli.mjs!)
  const reducedLike = {
    seriesId: 'fic-series-all',
    eventName: 'Fiction League',
    scheduledStart: '2026-05-01T18:00:00Z',
    exclusions: [],
    sessions: [
      {
        session: 1,
        closeReason: 'grid-ended-feed',
        valid: true,
        envelopes: 100,
        events: 100,
        fullFlags: 10,
        timestampReversals: 0,
        duplicateEnvelopes: 0,
        sequenceGaps: 0,
        anomalies: [],
        draftActions: [],
        flags: [],
        games: games.map((g) => ({
          ...g,
          sequenceNumber: 1,
          bounds: rounds[0].bounds,
          sampling: { hz: 5, capMs: 500 },
          boundsGate: { okTotal: 5, okOutOfBounds: 0, oobRate: 0, spatialDisabled: false },
          flags: [],
          rounds: rounds.filter((r) => r.gameId === g.gameId)
        }))
      }
    ]
  };
  const compacted = compactSeriesPayload(reducedLike);
  const compactedRounds = [];
  for (const g of compacted.sessions[0].games) {
    for (const r of g.rounds) {
      assert.equal(r.snapshots, undefined, 'Compacted shard must strip heavy 10-player snapshots');
      compactedRounds.push({ ...r, league: 'Fiction League' });
    }
  }

  const afterView = executeViewQuery({
    mode: 'local',
    corpus: 'fiction-seed-2627',
    revision: 1,
    scope: 'complete',
    query: holdQuery,
    rounds: compactedRounds,
    games
  });
  const afterBins = afterView.profiles[0].windows.map((w) => `${w.forward}/${w.observable}`);
  assert.deepEqual(afterBins, ['8/10', '1/10', '2/8']);

  // Real ETL -> shard -> loopback server -> /v1/view parity on synthetic corpus with barrier+1s snapshot
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter({ extraLiveSnapshot: true });
  let srv = null;
  try {
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const view = await adapter.queryView({
      ...adapter.initialQuery,
      layer: 'hold',
      phase: null,
      bin: 'all',
      weapons: ['operator'],
      abilities: []
    }, 1);
    assert.equal(view.profiles[0].windows[0].observable, 1);
    assert.equal(view.profiles[0].windows[0].forward, 0);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('P1-1 & P1-2: layer-distinct marks (no cast fallback for hold/contact/estimate) and consistent subject/location/weaponScope filtering', () => {
  const { rounds, games } = buildQuarryFixture();
  const baseQuery = {
    team: 'team-alpha',
    opponents: [],
    map: 'quarry',
    leagues: ['Fiction League'],
    players: [],
    agents: [],
    comp: [],
    patches: [],
    sides: ['defender'],
    weapons: ['operator'],
    abilities: [],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'all',
    phase: null,
    layer: 'hold',
    cell: null,
    polygon: [],
    leadMs: 2000,
    model: null
  };

  // P1-1a: hold layer with EMPTY casts still produces weapon-holder forward marks (not origin marks)
  const noCastRounds = rounds.map((r) => ({ ...r, casts: [] }));
  const holdNoCasts = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 1,
    scope: 'complete',
    query: baseQuery,
    rounds: noCastRounds,
    games
  });
  assert.equal(validateView(holdNoCasts).ok, true);
  assert.ok(holdNoCasts.marks.length > 0);
  assert.ok(holdNoCasts.marks.every((m) => m.kind !== 'origin'));
  assert.equal(holdNoCasts.marks[0].kind, 'forward');
  assert.equal(holdNoCasts.marks[0].stat.hits, 8);

  // P1-1b: contact layer with 0 actual weapon contacts produces 0 marks (never 10/10 from casts)
  const contactView = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 2,
    scope: 'complete',
    query: { ...baseQuery, layer: 'contact' },
    rounds,
    games
  });
  assert.equal(contactView.marks.length, 0);

  // P1-1c: unpromoted estimate layer produces 0 marks + explicit hold exclusion
  const estView = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 3,
    scope: 'complete',
    query: { ...baseQuery, layer: 'estimate', weapons: [] },
    rounds,
    games
  });
  assert.equal(estView.marks.length, 0);
  assert.ok(estView.exclusions.some((e) => e.reason === 'impact_estimate_withheld_unpromoted'));

  // P1-2a: players=['p-sentinel'], samePlayer=true must NOT leak p-awper's 10 holds / 8/10
  const wrongPlayerHold = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 4,
    scope: 'complete',
    query: { ...baseQuery, players: ['p-sentinel'], samePlayer: true },
    rounds,
    games
  });
  assert.equal(wrongPlayerHold.profiles[0].holder.hits, 0);
  assert.deepEqual(wrongPlayerHold.profiles[0].windows.map((w) => `${w.forward}/${w.observable}`), ['0/0', '0/0', '0/0']);

  // P1-2b: cell=[0,0] with no samples yields 0/0 across all bins
  const emptyCellHold = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 5,
    scope: 'complete',
    query: { ...baseQuery, cell: [0, 0] },
    rounds,
    games
  });
  assert.deepEqual(emptyCellHold.profiles[0].windows.map((w) => `${w.forward}/${w.observable}`), ['0/0', '0/0', '0/0']);
});

test('P1-3: preserves real event/region/year leagues (no EMEA->NA collapse) and resets invalid league on team switch', async () => {
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter({ eventName: 'Game Changers EMEA 2025' });
  let srv = null;
  try {
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    const session = await adapter.init();
    assert.deepEqual(session.initialQuery.leagues, ['Game Changers EMEA 2025']);
    assert.ok(session.catalog.leagues.some((l) => l.id === 'Game Changers EMEA 2025'));

    // Switching teams resets league cleanly to the new team's valid league
    const mockAdapter = {
      mode: 'local',
      catalog: {
        teams: [
          { id: 't-emea', name: 'EMEA Squad', leagues: ['Game Changers EMEA 2025'], roster: [] },
          { id: 't-pac', name: 'PAC Squad', leagues: ['VCT Pacific 2026'], roster: [] }
        ],
        maps: [{ id: 'quarry', name: 'Quarry' }],
        leagues: [{ id: 'Game Changers EMEA 2025', label: 'Game Changers EMEA 2025' }, { id: 'VCT Pacific 2026', label: 'VCT Pacific 2026' }]
      },
      initialQuery: { ...session.initialQuery, team: 't-emea', leagues: ['Game Changers EMEA 2025'] },
      async queryView(query, revision) {
        return {
          v: 1,
          mode: 'local',
          corpus: 'c',
          digest: 'd',
          revision,
          query,
          scope: 'complete',
          marks: [],
          profiles: [],
          veto: [],
          call: null,
          exclusions: []
        };
      }
    };
    const store = createWorkbenchState(mockAdapter);
    await store.updateQuery({ team: 't-pac' });
    assert.deepEqual(store.state.query.leagues, ['VCT Pacific 2026']);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('P1-4: enforces spatial_disabled_oob_gt_2pct on marks & replay, and rejects ok frames crossing round boundary', async () => {
  // 1. ok cast 10 ms before roundEndMs with frame_after +500 ms -> degraded, not eligible
  const sampling1Hz = inferGameSampling(new Array(25).fill(1000), { eventName: 'VCT Americas 2025' });
  const boundaryRow = {
    series_id: 's1',
    game_id: 'g1',
    grid_event_id: 'ev-edge',
    in_grid: true,
    occurred_at: '2026-01-01T00:00:39.990Z',
    player_id: 'p1',
    ability: 'shear',
    quality: 'ok',
    frame_before: { offset_ms: -500, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    frame_after: { offset_ms: 500, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    interpolated: { weight: 0.5, position: { x: 1000, y: 2000, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }
  };
  const qRes = evaluateCastQuality({
    cast: {
      seriesId: 's1',
      gameId: 'g1',
      eventId: 'ev-edge',
      playerId: 'p1',
      ability: 'shear',
      occurredAt: '2026-01-01T00:00:39.990Z',
      tMs: 39990,
      roundStartMs: -15000,
      roundEndMs: 40000
    },
    supplementRow: boundaryRow,
    sampling: sampling1Hz,
    bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } }
  });
  assert.equal(qRes.eligibleForHardHotspot, false);
  assert.equal(qRes.eligibleForFitting, false);
  assert.equal(qRes.reason, 'ok_frame_outside_round');

  // 2. Game with 1/2 (50% > 2%) OOB ok origins blocks ALL spatial marks and replay, preserving non-spatial counts
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter({ firstCastOob: true });
  let srv = null;
  try {
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const view = await adapter.queryView(adapter.initialQuery, 1);
    assert.equal(view.marks.length, 0, 'OOB >2% game must emit 0 spatial marks');
    assert.ok(view.exclusions.some((e) => e.reason === 'spatial_disabled_oob_gt_2pct'));
    assert.equal(view.profiles[0].team.eligible, 2, 'Non-spatial team counts must remain preserved');

    // Attempt to fetch replay for any round in that game -> 403 OUT_OF_SCOPE
    const r2Key = encodeRoundKey('val', 'syn9901', 1, 'game-reg-1', 'round-2', 1);
    const replayRes = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/replay',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'X-Halfstep-Nonce': nonce, 'Content-Type': 'application/json' }
      },
      JSON.stringify({ revision: 1, digest: view.digest, ref: { round: r2Key, subject: null, event: null, ms: 0, ordinal: 0 } })
    );
    assert.equal(replayRes.status, 403);
    assert.equal(replayRes.json.code, 'OUT_OF_SCOPE');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('P1-5: player-!damaged-player removes damage cleanly and player-!dropped-item restores dropped weapon in inventory', async () => {
  // 1. player-!damaged-player
  const dmgSetup = createTempSyntheticStarter({ damageInverse: true });
  try {
    const indexes = loadIndexes(dmgSetup.dataDir);
    await ingestSeriesBatch({
      dataDir: dmgSetup.dataDir,
      cacheDir: dmgSetup.cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    const manifest = loadManifest(dmgSetup.cacheDir);
    const rawShard = zlib.zstdDecompressSync(
      fs.readFileSync(path.join(dmgSetup.cacheDir, 'shards', 'syn9901.hstep.zst'))
    );
    const shard = JSON.parse(rawShard.toString('utf8'));
    assert.equal(shard.sessions[0].anomalies.length, 0);
    assert.equal(shard.sessions[0].games[0].rounds[0].damages.length, 0);
    assert.ok(manifest.entries.syn9901);
  } finally {
    fs.rmSync(dmgSetup.baseDir, { recursive: true, force: true });
  }

  // 2. player-dropped-item + player-!dropped-item restores Operator in pa2's barrier inventory
  const dropSetup = createTempSyntheticStarter({ dropInverseNoFreezeFullState: true });
  try {
    const indexes = loadIndexes(dropSetup.dataDir);
    await ingestSeriesBatch({
      dataDir: dropSetup.dataDir,
      cacheDir: dropSetup.cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    const rawShard = zlib.zstdDecompressSync(
      fs.readFileSync(path.join(dropSetup.cacheDir, 'shards', 'syn9901.hstep.zst'))
    );
    const shard = JSON.parse(rawShard.toString('utf8'));
    const r1 = shard.sessions[0].games[0].rounds[0];
    assert.equal(r1.weaponEvents.length, 0);
    const pa2 = r1.actors.find((a) => a.id === 'pa2');
    assert.ok(pa2.items.includes('operator'), 'Undoing drop must restore operator in player inventory');
  } finally {
    fs.rmSync(dropSetup.baseDir, { recursive: true, force: true });
  }
});

test('P1-6: partial map projection preserves bounds (explicit null distinct from omitted) and partial-only stream never finalizes valid=true', async () => {
  const base = {
    valid: true,
    games: [{ id: 'g1', map: { id: 'quarry', name: 'Quarry', bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } } } }]
  };
  const partialProjected = projectSeriesState({ games: [{ id: 'g1', map: { name: 'Quarry' } }] });
  const merged = mergeSeriesState(base, partialProjected);
  assert.deepEqual(merged.games[0].map.bounds, { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } });

  const explicitNullProjected = projectSeriesState({ games: [{ id: 'g1', map: { bounds: null } }] });
  const mergedNull = mergeSeriesState(base, explicitNullProjected);
  assert.equal(mergedNull.games[0].map.bounds, null);

  // All state-bearing events have includesFullState=false; only state-less grid-ended-feed has includesFullState=true
  const partialSetup = createTempSyntheticStarter({ allPartialOnly: true });
  try {
    const indexes = loadIndexes(partialSetup.dataDir);
    const summary = await ingestSeriesBatch({
      dataDir: partialSetup.dataDir,
      cacheDir: partialSetup.cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    assert.equal(summary.totalValidGames, 0);
    assert.equal(summary.totalRetainedRounds, 0);
  } finally {
    fs.rmSync(partialSetup.baseDir, { recursive: true, force: true });
  }
});

test('P1-7: corrupt forced re-ingest quarantines stale manifest entry and marks scope partial', async () => {
  const setup = createTempSyntheticStarter();
  let srv = null;
  try {
    const indexes = loadIndexes(setup.dataDir);
    const okRun = await ingestSeriesBatch({
      dataDir: setup.dataDir,
      cacheDir: setup.cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    assert.equal(okRun.scope, 'complete');
    assert.equal(okRun.totalRetainedRounds, 2);

    // Corrupt feed and force re-ingest
    fs.writeFileSync(setup.eventsPath, Buffer.from('not-valid-zstd-bytes'));
    const badRun = await ingestSeriesBatch({
      dataDir: setup.dataDir,
      cacheDir: setup.cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    assert.equal(badRun.processed, 0);
    assert.equal(badRun.quarantined, 1);
    assert.equal(badRun.scope, 'partial');

    const manifest = loadManifest(setup.cacheDir);
    assert.equal(manifest.scope, 'partial');
    assert.equal(Object.keys(manifest.entries).length, 0);

    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir: setup.dataDir,
      cacheDir: setup.cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    const session = await adapter.init();
    assert.equal(session.scope, 'partial');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(setup.baseDir, { recursive: true, force: true });
  }
});

test('P1-8: common bounds.min cell origin, real >=3-round local footprint, and validated cast-bearing fan only', async () => {
  // 1. Cell origin anchored to negative bounds.min (-4000, -3000)
  const rect = computeCellRectCm([0, 0], [[-4000, -3000], [4000, 5000]], 800);
  assert.deepEqual(rect, { rx: -4000, ry: -3000, rw: 800, rh: 800 });

  // 2. Remote smoke and near-vertical aim produce NO fan; opposite aim (-1, 0, 0) points to pi (not 0.36pi..0.64pi)
  assert.equal(
    computeValidatedCastFan({
      casts: [{ ability: 'dark-cover', pose: { q: 'ok', viewPpm: [1000000, 0, 0] } }]
    }),
    null
  );
  assert.equal(
    computeValidatedCastFan({
      casts: [{ ability: 'shear', pose: { q: 'ok', viewPpm: [0, 0, 1000000] } }]
    }),
    null
  );
  const westFan = computeValidatedCastFan({
    casts: [{ ability: 'shear', pose: { q: 'ok', viewPpm: [-1000000, 0, 0] } }],
    corridorWidthM: 6
  });
  assert.ok(westFan);
  assert.ok(Math.abs(Math.abs(westFan.centerWorldRad) - Math.PI) < 1e-6);

  // 3. Local server exposes empirical >=3-round 2m footprint bins in /v1/session
  const setup = createTempSyntheticStarter({ roundsCount: 3 });
  let srv = null;
  try {
    const indexes = loadIndexes(setup.dataDir);
    await ingestSeriesBatch({ dataDir: setup.dataDir, cacheDir: setup.cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir: setup.dataDir,
      cacheDir: setup.cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const fp = adapter.getEmpiricalFootprint('quarry');
    assert.ok(fp.length > 0, 'Local session must return >=3-round empirical movement footprint bins');
    assert.ok(fp.every((b) => b.rounds >= 3));
  } finally {
    if (srv) await srv.close();
    fs.rmSync(setup.baseDir, { recursive: true, force: true });
  }
});

test('P1-9: restricts $4,700 threshold to Operator only and exposes Odin 500-credit affordability bins in View', () => {
  const { rounds, games } = buildQuarryFixture();
  const odinSummary = summarizeWeaponPossession({ rounds, teamId: 'team-alpha', side: 'defender', weaponId: 'odin' });
  assert.equal(odinSummary.rich.eligible, 0);
  assert.equal(odinSummary.low.eligible, 0);
  assert.equal(odinSummary.saved.eligible, 0);
  assert.ok(odinSummary.creditBins.length > 0);

  const view = executeViewQuery({
    mode: 'local',
    corpus: 'fic',
    revision: 1,
    scope: 'complete',
    query: {
      team: 'team-alpha',
      opponents: [],
      map: 'quarry',
      leagues: ['Fiction League'],
      players: [],
      agents: [],
      comp: [],
      patches: [],
      sides: ['defender'],
      weapons: [],
      abilities: [],
      weaponScope: 'barrier',
      samePlayer: false,
      bin: 'all',
      phase: null,
      layer: 'origin',
      cell: null,
      polygon: [],
      leadMs: 2000,
      model: null
    },
    rounds,
    games
  });
  assert.equal(validateView(view).ok, true);
  const odinProfile = view.profiles.find((p) => p.id === 'odin');
  assert.ok(odinProfile);
  assert.equal(odinProfile.rich.eligible, 0);
  assert.equal(odinProfile.low.eligible, 0);
  assert.ok(odinProfile.creditBins.length > 0);
});

test('P1-10: loopback passes rehearsalCompId separately from q.comp, and advice withholds drill time when <10 contacts or <3 series', async () => {
  // 1. Deep angle with 1 contact in 1 series and medianContactMs=5000 must withhold drill timing (ms === null)
  const sparseDeepCall = buildPracticeCall({
    weaponProfile: {
      id: 'operator',
      holder: { series: 1 },
      windows: [{ bin: '0-20', forward: 0, deep: 1, medianContactMs: 5000 }],
      contacts: [{ round: 'r1', subject: 'p1', event: null, ms: 5000, ordinal: 1 }]
    },
    leadMs: 2000
  });
  assert.equal(sparseDeepCall.ms, null);

  // 2. 10 contacts across only 2 distinct series (despite holder.series=5) must withhold drill timing
  const twoSeriesContacts = Array.from({ length: 10 }, (_, i) => ({
    round: encodeRoundKey('val', `series-${i % 2}`, 1, 'g1', `seg-${i}`, 1),
    subject: 'p1',
    event: null,
    ms: 4000 + i * 500,
    ordinal: i
  }));
  const twoSeriesCall = buildPracticeCall({
    weaponProfile: {
      id: 'operator',
      holder: { series: 5 },
      windows: [{ bin: '0-20', forward: 5, deep: 0, medianContactMs: 5000 }],
      contacts: twoSeriesContacts
    },
    leadMs: 2000
  });
  assert.equal(twoSeriesCall.ms, null);

  // 3. Loopback passes rehearsalCompId='comp-no-counter' cleanly into Call without needing q.comp
  const { rounds, games } = buildQuarryFixture();
  const srv = createLocalServer({
    host: '127.0.0.1',
    port: 0,
    env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
    preloadedRounds: rounds,
    preloadedGames: games,
    corpusDigest: 'comp-test',
    scope: 'complete',
    nowFn: () => Date.parse('2026-12-20T00:00:00Z')
  });
  const { port, nonce } = await srv.listen();
  try {
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const view = await adapter.queryView(
      {
        team: 'team-alpha',
        opponents: [],
        map: 'quarry',
        leagues: ['Fiction League'],
        players: [],
        agents: [],
        comp: [],
        patches: [],
        sides: ['defender'],
        weapons: ['operator'],
        abilities: [],
        weaponScope: 'barrier',
        samePlayer: false,
        bin: 'all',
        phase: null,
        layer: 'hold',
        cell: null,
        polygon: [],
        leadMs: 2000,
        model: null
      },
      1,
      { rehearsalCompId: 'comp-no-counter' }
    );
    assert.equal(view.call?.action, 'No matching utility in this comp');
  } finally {
    await srv.close();
  }
});

test('P1-12: stale auto-replay in refresh() never overwrites a completed manual selectRound(B)', async () => {
  let resolveA;
  const pendingA = new Promise((res) => {
    resolveA = res;
  });

  const makeRep = (roundKey) => ({ v: 1, mode: 'local', corpus: 'c', digest: 'd', revision: 1, round: { key: roundKey, number: roundKey === 'round-A' ? 1 : 2 } });

  const mockAdapter = {
    mode: 'local',
    async queryView(query, revision) {
      return {
        v: 1,
        mode: 'local',
        corpus: 'c',
        digest: 'd',
        revision,
        query,
        scope: 'complete',
        marks: [
          {
            key: 'm1',
            at: [1000, 1000],
            cell: [0, 0],
            stat: { unit: 'round', hits: 2, eligible: 2, observed: 2, series: 1, games: 1, unknown: 0, win: 1, lowBp: null, highBp: null },
            evidence: [
              { round: 'round-A', subject: 'p1', event: null, ms: 0, ordinal: 1 },
              { round: 'round-B', subject: 'p1', event: null, ms: 0, ordinal: 2 }
            ],
            exceptions: [],
            kind: 'origin'
          }
        ],
        profiles: [],
        veto: [],
        call: null,
        exclusions: []
      };
    },
    async getReplay(ref) {
      if (ref.round === 'round-A') {
        await pendingA;
        return makeRep('round-A');
      }
      return makeRep(ref.round);
    }
  };

  const store = createWorkbenchState(mockAdapter);
  const refreshPromise = store.refresh('boot');
  // Yield until refresh has set state.view and started waiting on round-A
  await new Promise((r) => setTimeout(r, 10));
  await store.selectRound('round-B');
  assert.equal(store.state.selectedRoundKey, 'round-B');

  // Now resolve the older auto-replay A -> MUST NOT clobber B!
  resolveA();
  await refreshPromise;
  assert.equal(store.state.selectedRoundKey, 'round-B');
  assert.equal(store.state.activeReplay?.round?.key, 'round-B');
});

test('P2-1: evaluatePromotionGate rejects overlapping series splits and uses candidate-specific r95/coverage', () => {
  // 1. Overlapping 5 series cycled across fit(50)/cal(40)/test(40)
  const sharedFit = Array.from({ length: 50 }, (_, i) => ({ seriesId: `s-${i % 5}` }));
  const makeEval = (n, seriesPrefix, hybridErr, rayErr, originErr) => ({
    n,
    originRmseM: originErr,
    rayRmseM: rayErr,
    hybridRmseM: hybridErr,
    abstentions: 0,
    residuals: Array.from({ length: n }, (_, i) => ({
      seriesId: `${seriesPrefix}-${i % 5}`,
      originErrM: originErr,
      rayErrM: rayErr,
      hybridErrM: hybridErr
    }))
  });

  const overlapGate = evaluatePromotionGate({
    fitRows: sharedFit,
    calEval: makeEval(40, 's', 1, 6, 10),
    testEval: makeEval(40, 's', 1, 6, 10),
    halfLaneWidthM: 2,
    bootstrapReps: 50
  });
  assert.equal(overlapGate.promoted, false);
  assert.equal(overlapGate.spatialAdviceEligible, false);
  assert.ok(overlapGate.reasons.includes('series_split_overlap'));

  // 2. Disjoint splits where ray promotes over origin (hybrid=ray=1m on test, ray cal=5m, hybrid cal=1m, halfLaneWidth=2m)
  const disjointFit = Array.from({ length: 50 }, (_, i) => ({ seriesId: `fit-${i % 5}` }));
  const rayPromotedGate = evaluatePromotionGate({
    fitRows: disjointFit,
    calEval: makeEval(40, 'cal', 1, 5, 10),
    testEval: makeEval(40, 'test', 1, 1, 10),
    halfLaneWidthM: 2,
    bootstrapReps: 50
  });
  assert.equal(rayPromotedGate.promotedModel, 'ray');
  assert.equal(rayPromotedGate.r95.radiusM, 5);
  assert.equal(rayPromotedGate.spatialAdviceEligible, false);
});

test('P2-2: zero-variance separated constant arms are treated as infinite imbalance and suppress deltaBp', () => {
  const rows = [];
  for (let s = 0; s < 10; s += 1) {
    for (let k = 0; k < 4; k += 1) {
      rows.push({ seriesId: `ser-${s}`, outcome: 1, initiatedSlot: 0, features: [1], knownHazards: [0.5, 0.5, 0.5, 0.5] });
      rows.push({ seriesId: `ser-${s}`, outcome: 0, initiatedSlot: null, features: [0], knownHazards: [0.5, 0.5, 0.5, 0.5] });
    }
  }
  const res = runLandmarkTrial({ atMs: 0, policy: 'constant_sep', rows, skipBootstrap: true });
  assert.notEqual(res.effect.status, 'adjusted');
  assert.equal(res.effect.deltaBp, null);
  assert.ok(res.effect.reasons.includes('covariate_imbalance_gt_0_10'));
});

test('P2-3: pixel-angle requires both contacts within 1.0 m of the SAME deep hold point', () => {
  const centroids = { D: { x: 1000, y: 1000 }, A: { x: 1000, y: 9000 } };
  const twoSeparateHolds = [
    { tMs: 0, x: 1000, y: 1500 },
    { tMs: 1000, x: 1000, y: 1500 },
    { tMs: 4000, x: 1500, y: 1500 },
    { tMs: 5000, x: 1500, y: 1500 }
  ];
  const splitContacts = [
    { tMs: 500, distanceM: 15, bearingRad: Math.PI / 2, actorPos: { x: 1000, y: 1500 } },
    { tMs: 4500, distanceM: 15, bearingRad: Math.PI / 2, actorPos: { x: 1500, y: 1500 } }
  ];
  const cls = classifyHolderBin({
    samples: twoSeparateHolds,
    centroids,
    lo: 0,
    hi: 20000,
    contacts: splitContacts
  });
  assert.equal(cls.label, 'deep');
  assert.equal(cls.pixel, false);
});

test('P2-4: focus restoration recovers newly rendered button by stable data-focus-id selector', () => {
  let focusedNew = false;
  const oldBtn = { isConnected: false, dataset: { focusId: 'card-evidence-economy' }, focus() {} };
  const newBtn = {
    isConnected: true,
    dataset: { focusId: 'card-evidence-economy' },
    focus() {
      focusedNew = true;
    }
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    querySelector(sel) {
      return sel === '[data-focus-id="card-evidence-economy"]' ? newBtn : null;
    }
  };
  try {
    const access = createAccessController({});
    access.rememberFocus(oldBtn);
    access.restoreFocus();
    assert.equal(focusedNew, true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('P2-5: verify-sarif rejects disabled rules, empty artifacts, and enforces default CLI scope prefixes', () => {
  const hollowSarif = {
    runs: [
      {
        tool: { driver: { rules: [{ id: 'disabled-rule', defaultConfiguration: { enabled: false } }] } },
        invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
        artifacts: [],
        results: []
      }
    ]
  };
  const res = verifySarifObject(hollowSarif, { requiredScopePrefixes: ['engine/', 'local/'] });
  assert.equal(res.enabledRules, 0);
  assert.equal(res.scannedArtifactCount, 0);
  assert.equal(res.status, 'HOLD');
  assert.ok(res.failures.includes('zero_enabled_inspections'));
  assert.ok(res.failures.includes('zero_scanned_artifacts'));
  assert.ok(res.failures.includes('missing_expected_scope_engine/'));

  // CLI enforces default requiredScopePrefixes (engine/, local/, web/)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-sarif-cli-'));
  try {
    const sarifPath = path.join(tmpDir, 'partial.sarif.json');
    fs.writeFileSync(
      sarifPath,
      JSON.stringify({
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            artifacts: [{ location: { uri: 'engine/query.mjs' } }, { location: { uri: 'local/serve.mjs' } }],
            results: []
          }
        ]
      })
    );
    const cli = spawnSync(process.execPath, ['tools/verify-sarif.mjs', sarifPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(cli.status, 1);
    const out = JSON.parse(cli.stdout);
    assert.equal(out.status, 'HOLD');
    assert.ok(out.failures.includes('missing_expected_scope_web/'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R2 P0-1a: compare 403 EXPIRED purges all state in both arrival orders, locks cursor, clears live/brief, and chains >24.8d timers', async () => {
  const makeMockView = (rev) => ({
    v: 1,
    mode: 'local',
    corpus: 'syn-r2',
    digest: 'digest-r2',
    revision: rev,
    query: { team: 'c9', map: 'quarry', leagues: ['VCT'], sides: ['defender'], weapons: ['operator'], abilities: [], layer: 'origin' },
    scope: 'complete',
    marks: [
      {
        key: 'origin:m1',
        kind: 'origin',
        stat: { unit: 'round', hits: 1, eligible: 2, observed: 2, series: 1, games: 1, unknown: 0, win: 1, lowBp: null, highBp: null },
        evidence: [{ round: 'r1', subject: 'p1', event: 'e1', ms: -3500, ordinal: 1 }],
        exceptions: [{ round: 'r2', subject: 'p1', event: 'e2', ms: -3500, ordinal: 2 }]
      }
    ],
    profiles: [],
    veto: [],
    call: { rule: 'r', action: 'Check mid', lane: null, ms: null, support: null, exception: null, effect: null },
    exclusions: []
  });
  const makeMockReplay = (roundKey, num) => ({
    v: 1,
    revision: 1,
    digest: 'digest-r2',
    round: {
      key: roundKey,
      number: num,
      patch: '11.04',
      start: -10000,
      end: 20000,
      bounds: [[0, 0], [10000, 10000]],
      actors: [],
      casts: [],
      spans: [],
      samples: [],
      beats: [],
      flags: []
    }
  });

  // Both arrival orders: compare 403 BEFORE primary 200, AND primary 200 BEFORE compare 403
  for (const order of ['compare-first', 'primary-first']) {
    let resolvePrimary;
    let rejectCompare;
    const primaryP = new Promise((res) => { resolvePrimary = res; });
    const compareP = new Promise((_, rej) => { rejectCompare = rej; });
    let cleared = false;

    const adapter = {
      mode: 'local',
      scope: 'complete',
      catalog: { teams: [{ id: 'c9', name: 'C9' }], maps: [{ id: 'quarry', name: 'Quarry' }] },
      initialQuery: { team: 'c9', map: 'quarry', leagues: ['VCT'], sides: ['defender'], layer: 'origin' },
      clearVolatileData() {
        cleared = true;
        this.catalog = null;
      },
      async queryView(_q, rev) {
        return makeMockView(rev);
      },
      getReplay(ref) {
        if (ref.round === 'r1') return primaryP;
        return compareP;
      }
    };

    const store = createWorkbenchState(adapter);
    const cursor = createPlaybackCursor({ reducedMotion: false });
    cursor.configure(makeMockReplay('r1', 1).round, { cueMs: -3500 });
    const liveEl = { textContent: 'Previous status announcement' };
    const access = createAccessController({ liveEl });
    const briefChildren = [];
    const briefContainer = {
      replaceChildren(...nodes) {
        briefChildren.length = 0;
        briefChildren.push(...nodes);
      }
    };

    store.subscribe((st, reason) => {
      if (reason === 'expired' || st.expired || st.error?.code === 'EXPIRED') {
        cursor.reset({ lock: true });
        access.clear();
        renderPrintBrief(briefContainer, st);
      }
    });

    const refreshP = store.refresh('boot');
    await new Promise((r) => setTimeout(r, 15));

    const expErr = new Error('Local API error (EXPIRED)');
    expErr.envelope = { v: 1, code: 'EXPIRED', revision: 1, retryable: false };

    if (order === 'compare-first') {
      rejectCompare(expErr);
      await new Promise((r) => setTimeout(r, 15));
      resolvePrimary(makeMockReplay('r1', 1));
    } else {
      resolvePrimary(makeMockReplay('r1', 1));
      await new Promise((r) => setTimeout(r, 15));
      rejectCompare(expErr);
    }

    const resView = await refreshP;
    assert.equal(resView, null, `${order}: refresh must return null on compare EXPIRED`);
    assert.equal(cleared, true, `${order}: adapter volatile data must be cleared`);
    assert.equal(adapter.catalog, null, `${order}: adapter.catalog must be null`);
    assert.equal(store.state.expired, true, `${order}: state.expired must be true`);
    assert.equal(store.state.error?.code, 'EXPIRED', `${order}: state.error.code must be EXPIRED`);
    assert.equal(store.state.view, null, `${order}: state.view must be null`);
    assert.equal(store.state.activeReplay, null, `${order}: state.activeReplay must be null`);
    assert.equal(store.state.compareReplay, null, `${order}: state.compareReplay must be null`);
    assert.equal(store.state.query.team, '', `${order}: state.query.team must be purged`);
    assert.deepEqual(store.state.vetoPool, [], `${order}: state.vetoPool must be purged`);
    assert.equal(briefChildren.length, 0, `${order}: print brief must be empty (0 chars)`);
    assert.equal(liveEl.textContent, '', `${order}: accessibility live text must be cleared`);

    // Cursor must be stopped, reset to empty range 0..0, and locked against Play()
    cursor.play();
    const cs = cursor.getState();
    assert.equal(cs.playing, false, `${order}: cursor.play() must be a no-op after expiry`);
    assert.equal(cs.startMs, 0, `${order}: cursor startMs must be reset to 0`);
    assert.equal(cs.endMs, 0, `${order}: cursor endMs must be reset to 0`);
    assert.equal(cs.currentMs, 0, `${order}: cursor currentMs must be reset to 0`);
    assert.equal(cs.locked, true, `${order}: cursor must be locked after expiry`);
  }

  // Exact R2 live loopback reproduction: 2nd /v1/replay returns 403 EXPIRED
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter({ extraLiveSnapshot: true });
  let srv = null;
  try {
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
    const now = Date.parse('2026-12-20T00:00:00Z');
    const env = { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' };
    let replayHits = 0;
    srv = createLocalServer({
      dataDir,
      cacheDir,
      env,
      host: '127.0.0.1',
      port: 0,
      nowFn: () => (replayHits >= 2 ? Date.parse(env.HALFSTEP_LICENSE_EXPIRES_AT) : now)
    });
    const { port, nonce } = await srv.listen();
    srv.server.prependListener('request', (req) => {
      if (req.url === '/v1/replay') ++replayHits;
    });
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    const store = createWorkbenchState(adapter);
    const out = await store.refresh('boot');
    assert.equal(out, null);
    assert.equal(store.state.error?.code, 'EXPIRED');
    assert.equal(store.state.view, null);
    assert.equal(store.state.activeReplay, null);
    assert.equal(store.state.compareReplay, null);
    assert.equal(store.state.query.team, '');
    assert.deepEqual(store.state.vetoPool, []);
    assert.equal(adapter.catalog, null);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }

  // Chained timer > 2,147,483,647 ms + visibilitychange re-check
  let fakeNow = Date.parse('2026-12-20T00:00:00Z');
  const expMs = fakeNow + 2147483647 + 60000;
  const scheduledDelays = [];
  let pendingCb = null;
  let expireCount = 0;
  const mon = createExpiryMonitor({
    expiresAt: expMs,
    nowFn: () => fakeNow,
    onExpire: () => { expireCount++; },
    setTimeoutFn: (fn, ms) => {
      scheduledDelays.push(ms);
      pendingCb = fn;
      return scheduledDelays.length;
    },
    clearTimeoutFn: () => { pendingCb = null; }
  });
  mon.check();
  assert.deepEqual(scheduledDelays, [2147483647]);
  assert.equal(expireCount, 0);
  fakeNow += 2147483647;
  pendingCb();
  assert.deepEqual(scheduledDelays, [2147483647, 60000]);
  assert.equal(expireCount, 0);
  fakeNow += 60000;
  // Simulate visibilitychange re-check triggering immediate expiry
  const visListeners = [];
  const doc = {
    visibilityState: 'visible',
    addEventListener: (ev, fn) => { if (ev === 'visibilitychange') visListeners.push(fn); },
    removeEventListener: () => {}
  };
  mon.attach({ addEventListener: () => {}, removeEventListener: () => {} }, doc);
  visListeners[0]();
  assert.equal(expireCount, 1);
});

test('R2 P0-1b: strict calendar date validation rejects 2027-02-30 and verify-pilot enforces receipt_revoked identically to cli', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  for (const badDate of ['2027-02-30', '2027-02-30T00:00:00Z', '2027-02-29T00:00:00Z', '2027-04-31T12:00:00Z', '2027-01-31T00:00:00']) {
    const res = checkLicense({
      now,
      env: { HALFSTEP_TERMS_ACK: 'true', HALFSTEP_LICENSE_EXPIRES_AT: badDate }
    });
    assert.equal(res.ok, false, `Invalid calendar/tz date must be rejected: ${badDate}`);
    assert.equal(res.code, 'EXPIRED');
  }
  const leapOk = checkLicense({
    now,
    env: { HALFSTEP_TERMS_ACK: 'true', HALFSTEP_LICENSE_EXPIRES_AT: '2028-02-29T00:00:00Z' }
  });
  assert.equal(leapOk.ok, true);

  // Entry-point parity: revoked cache receipt blocks BOTH local/cli.mjs pilot AND tools/verify-pilot.mjs
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter();
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, 'license-receipt.json'),
      JSON.stringify({ status: 'active', revoked: true, termsAcknowledged: true, expiresAt: '2027-01-31T00:00:00Z' })
    );
    const childEnv = {
      ...process.env,
      STL_DATA_DIR: dataDir,
      HALFSTEP_CACHE_DIR: cacheDir,
      HALFSTEP_TERMS_ACK: 'true',
      HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z'
    };
    const cliRes = spawnSync(process.execPath, ['local/cli.mjs', 'pilot'], {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: 'utf8'
    });
    const pilotRes = spawnSync(process.execPath, ['tools/verify-pilot.mjs'], {
      cwd: REPO_ROOT,
      env: childEnv,
      encoding: 'utf8'
    });
    assert.equal(cliRes.status, 1);
    assert.equal(pilotRes.status, 1);
    const cliErr = JSON.parse(cliRes.stderr);
    const pilotErr = JSON.parse(pilotRes.stderr);
    assert.equal(cliErr.code, 'EXPIRED');
    assert.equal(pilotErr.code, 'EXPIRED');
    assert.match(cliErr.message, /receipt_revoked/);
    assert.match(pilotErr.message, /receipt_revoked/);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2 P1-2: holds and atRisk enforce strict half-open [start, end) ownership and never pair across disjoint re-acquisition spans', () => {
  // 1. Late pickup at 30,000 ms ([30000, 55000)) under weaponScope='ever':
  //    samples at 5,000/6,000 ms and 25,000/26,000 ms MUST be excluded -> 0-20s and 20-40s are 0/0!
  const q1 = buildQuarryFixture();
  const rPickup = structuredClone(q1.rounds[0]);
  for (const a of rPickup.actors) {
    if (a.id === 'p-awper') {
      a.items = ['classic'];
      a.prepItems = ['classic'];
    }
  }
  rPickup.weaponEvents = [
    { kind: 'pickup', playerId: 'p-awper', teamId: 'team-alpha', itemId: 'operator', tMs: 30000, ordinal: 500, eventId: 'ev-pk-30k', reversed: false }
  ];
  const angPickup = summarizeAngleWindows({
    rounds: [rPickup],
    teamId: 'team-alpha',
    side: 'defender',
    weaponId: 'operator',
    weaponScope: 'ever'
  });
  const w0 = angPickup.windows.find((w) => w.bin === '0-20');
  const w1 = angPickup.windows.find((w) => w.bin === '20-40');
  const w2 = angPickup.windows.find((w) => w.bin === '40+');
  assert.equal(w0.atRisk, 0, '0-20 atRisk must be 0 when weapon is picked up at 30,000 ms');
  assert.equal(`${w0.forward}/${w0.observable}`, '0/0');
  assert.equal(w1.atRisk, 1, '20-40 atRisk must be 1 because [30000,55000) overlaps [20000,40000)');
  assert.equal(`${w1.forward}/${w1.observable}`, '0/0', 'Samples at 25s/26s before 30s pickup must be excluded');
  assert.equal(w2.atRisk, 1);
  assert.ok(angPickup.holdObservations.every((h) => h.ms >= 30000), 'No hold evidence may precede pickup at 30,000 ms');

  // 2. Drop at 6,000 ms ([0, 6000)): sample at exactly 6,000 ms MUST be excluded -> 5,000/6,000 pair must NOT form!
  const q2 = buildQuarryFixture();
  const rDrop = structuredClone(q2.rounds[0]);
  rDrop.weaponEvents = [
    { kind: 'drop', playerId: 'p-awper', teamId: 'team-alpha', itemId: 'operator', tMs: 6000, ordinal: 500, eventId: 'ev-dr-6k', reversed: false }
  ];
  const angDrop = summarizeAngleWindows({
    rounds: [rDrop],
    teamId: 'team-alpha',
    side: 'defender',
    weaponId: 'operator',
    weaponScope: 'barrier'
  });
  const d0 = angDrop.windows.find((w) => w.bin === '0-20');
  const d1 = angDrop.windows.find((w) => w.bin === '20-40');
  assert.equal(d0.atRisk, 1);
  assert.equal(`${d0.forward}/${d0.observable}`, '0/0', 'Drop at 6,000 ms must exclude 6,000 ms sample (half-open)');
  assert.equal(d1.atRisk, 0);

  // 3. Disjoint re-acquisition: [0, 6000) drop + [7000, 55000) pickup with samples at 5,500 ms and 7,000 ms (dt=1,500ms <= 2s)
  //    MUST NOT pair across disjoint spans!
  const q3 = buildQuarryFixture();
  const rReacq = structuredClone(q3.rounds[0]);
  const forwardSnap = rReacq.snapshots.find((s) => s.tMs === 5000);
  rReacq.snapshots = [
    { ...structuredClone(forwardSnap), tMs: 5500, ordinal: 10 },
    { ...structuredClone(forwardSnap), tMs: 7000, ordinal: 20 }
  ];
  rReacq.weaponEvents = [
    { kind: 'drop', playerId: 'p-awper', teamId: 'team-alpha', itemId: 'operator', tMs: 6000, ordinal: 15, eventId: 'ev-dr', reversed: false },
    { kind: 'pickup', playerId: 'p-awper', teamId: 'team-alpha', itemId: 'operator', tMs: 7000, ordinal: 18, eventId: 'ev-pk', reversed: false }
  ];
  const angReacq = summarizeAngleWindows({
    rounds: [rReacq],
    teamId: 'team-alpha',
    side: 'defender',
    weaponId: 'operator',
    weaponScope: 'ever'
  });
  const rq0 = angReacq.windows.find((w) => w.bin === '0-20');
  assert.equal(`${rq0.forward}/${rq0.observable}`, '0/0', 'Samples across disjoint re-acquisition spans must never pair');
});

test('R2 P1-3: changing series.csv event forces re-ingest with force=false and updates corpusDigest', async () => {
  const { baseDir, dataDir, cacheDir } = createTempSyntheticStarter({ eventName: 'Game Changers EMEA 2025' });
  let srv = null;
  try {
    const idx1 = loadIndexes(dataDir);
    const run1 = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: idx1.seriesList,
      scope: 'complete',
      force: false
    });
    assert.equal(run1.resumed, 0);
    const digest1 = loadManifest(cacheDir).corpusDigest;
    assert.ok(digest1);

    // Unchanged resume hits cache cleanly
    const runResume = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: idx1.seriesList,
      scope: 'complete',
      force: false
    });
    assert.equal(runResume.resumed, 1);
    assert.equal(loadManifest(cacheDir).corpusDigest, digest1);

    // Mutate ONLY val/series.csv event from GC EMEA -> VCT Pacific (zstd feed untouched!)
    const seriesCsvPath = path.join(dataDir, 'val', 'series.csv');
    const updatedCsv = fs.readFileSync(seriesCsvPath, 'utf8').replace('Game Changers EMEA 2025', 'VCT Pacific 2026');
    fs.writeFileSync(seriesCsvPath, updatedCsv, 'utf8');

    const idx2 = loadIndexes(dataDir);
    const run2 = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: idx2.seriesList,
      scope: 'complete',
      force: false
    });
    assert.equal(run2.resumed, 0, 'Metadata event change must invalidate cached shard even with force=false');
    assert.equal(run2.processed, 1);
    assert.equal(run2.scope, 'complete');
    const digest2 = loadManifest(cacheDir).corpusDigest;
    assert.notEqual(digest2, digest1, 'corpusDigest must change when series metadata changes');

    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => Date.parse('2026-12-20T00:00:00Z')
    });
    const { port, nonce } = await srv.listen();
    const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
    await adapter.init();
    assert.deepEqual(adapter.initialQuery.leagues, ['VCT Pacific 2026']);
    assert.equal(adapter.corpusDigest, digest2);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2 P2-5: verify-sarif rejects directory URIs and nested docs/engine/ paths while accepting repo-relative .mjs files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-sarif-r2-'));
  try {
    // 1. Exact R2 counterexample: docs/engine/, docs/local/, docs/web/ directories -> 0 source files, HOLD, exit 1
    const dirSarif = {
      runs: [
        {
          tool: { driver: { rules: [{ id: 'active-rule' }] } },
          invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
          artifacts: [
            { location: { uri: 'docs/engine/' } },
            { location: { uri: 'docs/local/' } },
            { location: { uri: 'docs/web/' } }
          ],
          results: []
        }
      ]
    };
    const dirPath = path.join(tmpDir, 'dirs.sarif.json');
    fs.writeFileSync(dirPath, JSON.stringify(dirSarif));
    const dirCli = spawnSync(process.execPath, ['tools/verify-sarif.mjs', dirPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(dirCli.status, 1);
    const dirOut = JSON.parse(dirCli.stdout);
    assert.equal(dirOut.status, 'HOLD');
    assert.equal(dirOut.scannedArtifactCount, 0);
    assert.ok(dirOut.failures.includes('zero_scanned_artifacts'));
    assert.ok(dirOut.failures.includes('missing_expected_scope_engine/'));

    // 2. Nested non-root paths docs/engine/a.mjs -> HOLD
    const nestedRes = verifySarifObject(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            artifacts: [
              { location: { uri: 'docs/engine/a.mjs' } },
              { location: { uri: 'docs/local/b.mjs' } },
              { location: { uri: 'docs/web/c.mjs' } }
            ],
            results: []
          }
        ]
      },
      { requiredScopePrefixes: ['engine/', 'local/', 'web/'] }
    );
    assert.equal(nestedRes.status, 'HOLD');
    assert.ok(nestedRes.failures.includes('missing_expected_scope_engine/'));
    assert.ok(nestedRes.failures.includes('missing_expected_scope_local/'));
    assert.ok(nestedRes.failures.includes('missing_expected_scope_web/'));

    // 3. Valid normalized .mjs URIs (repo-contained file:///, ./, backslashes) -> PASS
    const okPath = path.join(tmpDir, 'ok.sarif.json');
    fs.writeFileSync(
      okPath,
      JSON.stringify({
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            artifacts: [
              { location: { uri: pathToFileURL(path.join(REPO_ROOT, 'engine', 'query.mjs')).href } },
              { location: { uri: './local/serve.mjs' } },
              { location: { uri: 'web\\main.mjs' } }
            ],
            results: []
          }
        ]
      })
    );
    const okCli = spawnSync(process.execPath, ['tools/verify-sarif.mjs', okPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(okCli.status, 0);
    const okOut = JSON.parse(okCli.stdout);
    assert.equal(okOut.status, 'PASS');
    assert.equal(okOut.scannedArtifactCount, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R3 P2-5: verify-sarif requires real on-disk .mjs files inside repo root and resolves only explicit uriBaseId', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-sarif-r3-'));
  const emptyRoot = path.join(tmpDir, 'empty-root');
  fs.mkdirSync(emptyRoot, { recursive: true });
  try {
    const runVerifyCli = (sarifObj, filename, extraArgs = []) => {
      const sarifPath = path.join(tmpDir, filename);
      fs.writeFileSync(sarifPath, JSON.stringify(sarifObj));
      const cli = spawnSync(process.execPath, ['tools/verify-sarif.mjs', sarifPath, ...extraArgs], {
        cwd: REPO_ROOT,
        encoding: 'utf8'
      });
      return { status: cli.status, out: JSON.parse(cli.stdout) };
    };

    // (a) R3 counterexample 1: non-existent files under valid scope prefixes -> HOLD, exit 1
    const missingRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            artifacts: [
              { location: { uri: 'engine/audit-missing-8c4b.mjs' } },
              { location: { uri: 'local/audit-missing-8c4b.mjs' } },
              { location: { uri: 'web/audit-missing-8c4b.mjs' } }
            ],
            results: []
          }
        ]
      },
      'missing-files.sarif.json'
    );
    assert.equal(missingRes.status, 1);
    assert.equal(missingRes.out.status, 'HOLD');
    assert.equal(missingRes.out.scannedArtifactCount, 0);
    assert.ok(missingRes.out.failures.includes('zero_scanned_artifacts'));
    assert.ok(missingRes.out.failures.includes('missing_expected_scope_engine/'));
    assert.ok(missingRes.out.failures.includes('missing_expected_scope_local/'));
    assert.ok(missingRes.out.failures.includes('missing_expected_scope_web/'));

    // (b) R3 counterexample 2: docs/ paths with unreferenced originalUriBaseIds.SRC.uri="docs/" and NO uriBaseId -> HOLD, exit 1
    const unrefBaseRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: { SRC: { uri: 'docs/' } },
            artifacts: [
              { location: { uri: 'docs/engine/angles.mjs' } },
              { location: { uri: 'docs/local/serve.mjs' } },
              { location: { uri: 'docs/web/main.mjs' } }
            ],
            results: []
          }
        ]
      },
      'unreferenced-base.sarif.json'
    );
    assert.equal(unrefBaseRes.status, 1);
    assert.equal(unrefBaseRes.out.status, 'HOLD');
    assert.equal(unrefBaseRes.out.scannedArtifactCount, 0);
    assert.ok(unrefBaseRes.out.failures.includes('missing_expected_scope_engine/'));
    assert.ok(unrefBaseRes.out.failures.includes('missing_expected_scope_local/'));
    assert.ok(unrefBaseRes.out.failures.includes('missing_expected_scope_web/'));

    // (b2) Explicit uriBaseId pointing to docs/ joins docs/ (never strips it) -> HOLD, exit 1
    const docsBaseRefRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: { SRC: { uri: 'docs/' } },
            artifacts: [
              { location: { uri: 'engine/angles.mjs', uriBaseId: 'SRC' } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'SRC' } },
              { location: { uri: 'web/main.mjs', uriBaseId: 'SRC' } }
            ],
            results: []
          }
        ]
      },
      'explicit-docs-base.sarif.json'
    );
    assert.equal(docsBaseRefRes.status, 1);
    assert.equal(docsBaseRefRes.out.status, 'HOLD');
    assert.equal(docsBaseRefRes.out.scannedArtifactCount, 0);

    // (b3) Unknown uriBaseId or traversal base -> HOLD, exit 1
    const badBaseRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: { ESC: { uri: '../outside/' } },
            artifacts: [
              { location: { uri: 'engine/angles.mjs', uriBaseId: 'UNKNOWN_BASE' } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'ESC' } },
              { location: { uri: 'web/main.mjs', uriBaseId: 'UNKNOWN_BASE' } }
            ],
            results: []
          }
        ]
      },
      'bad-base.sarif.json'
    );
    assert.equal(badBaseRes.status, 1);
    assert.equal(badBaseRes.out.status, 'HOLD');
    assert.equal(badBaseRes.out.scannedArtifactCount, 0);

    // (c) Real existing files -> PASS, exit 0
    const realSarif = {
      runs: [
        {
          tool: { driver: { rules: [{ id: 'active-rule' }] } },
          invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
          artifacts: [
            { location: { uri: 'engine/angles.mjs' } },
            { location: { uri: 'local/serve.mjs' } },
            { location: { uri: 'web/main.mjs' } }
          ],
          results: []
        }
      ]
    };
    const realRes = runVerifyCli(realSarif, 'real-files.sarif.json');
    assert.equal(realRes.status, 0);
    assert.equal(realRes.out.status, 'PASS');
    assert.equal(realRes.out.scannedArtifactCount, 3);
    assert.deepEqual(realRes.out.failures, []);

    // (c2) Explicit uriBaseId matching repo root (file:/// and empty SRCROOT) -> PASS, exit 0
    const repoFileUri = `file:///${REPO_ROOT.replace(/\\/g, '/').replace(/^\//, '')}/`;
    const explicitRootRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: {
              SRCROOT: { uri: '' },
              REPOABS: { uri: repoFileUri }
            },
            artifacts: [
              { location: { uri: 'engine/angles.mjs', uriBaseId: 'SRCROOT' } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'REPOABS' } },
              { location: { uri: 'web/main.mjs', uriBaseId: 'SRCROOT' } }
            ],
            results: []
          }
        ]
      },
      'explicit-root-base.sarif.json'
    );
    assert.equal(explicitRootRes.status, 0);
    assert.equal(explicitRootRes.out.status, 'PASS');
    assert.equal(explicitRootRes.out.scannedArtifactCount, 3);

    // (d) Same real SARIF against an empty --root directory fails because files do not exist under --root
    const emptyRootRes = runVerifyCli(realSarif, 'empty-root-check.sarif.json', ['--root', emptyRoot]);
    assert.equal(emptyRootRes.status, 1);
    assert.equal(emptyRootRes.out.status, 'HOLD');
    assert.equal(emptyRootRes.out.scannedArtifactCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R3 P1-B: README accurately distinguishes startup rejection vs runtime expiry and LICENSE.md deletion upon written notice', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Startup rejection:/);
  assert.match(readme, /exits immediately with code `1`/);
  assert.match(readme, /Mid-session runtime expiry:/);
  assert.match(readme, /node qa\/macro\.mjs/);
  assert.match(readme, /403 EXPIRED/);
  assert.match(readme, /only upon written notice\/request/i);
  assert.match(readme, /optional housekeeping/i);
  assert.doesNotMatch(readme, /delete local cache shards and derived copies as required by `LICENSE\.md`/i);
  assert.doesNotMatch(readme, /delete all local cache copies per `LICENSE\.md`/i);
});

test('R4 P2-5: verify-sarif preserves absolute file:/// root semantics and rejects filesystem-root URIs and bases outside repoRoot', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-sarif-r4-'));
  try {
    const runVerifyCli = (sarifObj, filename) => {
      const sarifPath = path.join(tmpDir, filename);
      fs.writeFileSync(sarifPath, JSON.stringify(sarifObj));
      const cli = spawnSync(process.execPath, ['tools/verify-sarif.mjs', sarifPath], {
        cwd: REPO_ROOT,
        encoding: 'utf8'
      });
      return { status: cli.status, out: JSON.parse(cli.stdout) };
    };

    // 1. R4 counterexample 1: direct absolute file:/// URIs at filesystem root -> 0 scanned, HOLD, exit 1
    const directRootRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            artifacts: [
              { location: { uri: 'file:///engine/angles.mjs' } },
              { location: { uri: 'file:///local/serve.mjs' } },
              { location: { uri: 'file:///web/main.mjs' } }
            ],
            results: []
          }
        ]
      },
      'r4-direct-file-root.sarif.json'
    );
    assert.equal(directRootRes.status, 1);
    assert.equal(directRootRes.out.status, 'HOLD');
    assert.equal(directRootRes.out.scannedArtifactCount, 0);
    assert.ok(directRootRes.out.failures.includes('zero_scanned_artifacts'));
    assert.ok(directRootRes.out.failures.includes('missing_expected_scope_engine/'));
    assert.ok(directRootRes.out.failures.includes('missing_expected_scope_local/'));
    assert.ok(directRootRes.out.failures.includes('missing_expected_scope_web/'));

    // 2. R4 counterexample 2: explicit uriBaseId "SRC" with originalUriBaseIds.SRC.uri = "file:///" -> 0 scanned, HOLD, exit 1
    const baseFileRootRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: { SRC: { uri: 'file:///' } },
            artifacts: [
              { location: { uri: 'engine/angles.mjs', uriBaseId: 'SRC' } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'SRC' } },
              { location: { uri: 'web/main.mjs', uriBaseId: 'SRC' } }
            ],
            results: []
          }
        ]
      },
      'r4-base-file-root.sarif.json'
    );
    assert.equal(baseFileRootRes.status, 1);
    assert.equal(baseFileRootRes.out.status, 'HOLD');
    assert.equal(baseFileRootRes.out.scannedArtifactCount, 0);
    assert.ok(baseFileRootRes.out.failures.includes('zero_scanned_artifacts'));
    assert.ok(baseFileRootRes.out.failures.includes('missing_expected_scope_engine/'));
    assert.ok(baseFileRootRes.out.failures.includes('missing_expected_scope_local/'));
    assert.ok(baseFileRootRes.out.failures.includes('missing_expected_scope_web/'));

    // 2b. Additional filesystem-root / authority / POSIX-root variants -> 0 scanned, HOLD, exit 1
    const variantRootRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: {
              LOCALROOT: { uri: 'file://localhost/' },
              SLASHROOT: { uri: '/' }
            },
            artifacts: [
              { location: { uri: 'engine/angles.mjs', uriBaseId: 'LOCALROOT' } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'SLASHROOT' } },
              { location: { uri: '/web/main.mjs' } }
            ],
            results: []
          }
        ]
      },
      'r4-root-variants.sarif.json'
    );
    assert.equal(variantRootRes.status, 1);
    assert.equal(variantRootRes.out.status, 'HOLD');
    assert.equal(variantRootRes.out.scannedArtifactCount, 0);

    // 3. Valid actual repo root file:/// URI base + direct absolute file:/// URI inside REPO_ROOT -> 3 scanned, PASS, exit 0
    const repoRootUrl = pathToFileURL(REPO_ROOT + '/').href;
    const directEngineUrl = pathToFileURL(path.join(REPO_ROOT, 'engine/angles.mjs')).href;
    const validFileUrlRes = runVerifyCli(
      {
        runs: [
          {
            tool: { driver: { rules: [{ id: 'active-rule' }] } },
            invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
            originalUriBaseIds: { SRC: { uri: repoRootUrl } },
            artifacts: [
              { location: { uri: directEngineUrl } },
              { location: { uri: 'local/serve.mjs', uriBaseId: 'SRC' } },
              { location: { uri: 'web/main.mjs', uriBaseId: 'SRC' } }
            ],
            results: []
          }
        ]
      },
      'r4-valid-repo-file-urls.sarif.json'
    );
    assert.equal(validFileUrlRes.status, 0);
    assert.equal(validFileUrlRes.out.status, 'PASS');
    assert.equal(validFileUrlRes.out.scannedArtifactCount, 3);
    assert.deepEqual(validFileUrlRes.out.failures, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
