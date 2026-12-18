// Full-stack integration test uniting contracts, local ETL/shards, loopback server,
// loopback adapter, fiction adapter, and public build isolation (§8.2, §9).
// Uses ONLY synthetic temporary data generated in os.tmpdir() — NEVER real GRID files.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { validateView, validateReplay, validateError } from '../contracts/validate.mjs';
import { ingestSeriesBatch } from '../local/cli.mjs';
import { loadIndexes } from '../local/indexes.mjs';
import { createLocalServer } from '../local/serve.mjs';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';
import { createLoopbackAdapter } from '../web/adapters/loopback.mjs';
import { createWorkbenchState } from '../web/state.mjs';
import { buildPublic } from '../tools/build-public.mjs';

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

function makeCsv(cols, rows) {
  return [cols.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
}

function createSyntheticTempCorpus() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-int-corpus-'));
  const dataDir = path.join(baseDir, 'starter');
  const cacheDir = path.join(baseDir, 'cache');

  fs.mkdirSync(path.join(dataDir, 'val'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'val-ability-supplements'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'LICENSE.md'), 'Synthetic test license placeholder.\n', 'utf8');

  const seriesId = 'syn9001';
  const gameId = 'game-syn-1';
  const mapName = 'quarry';
  const patchStr = '11.04';

  const makePlayers = (teamId, side, prefix, baseX, baseY, hasOp) => [
    {
      id: `${prefix}1`,
      character: { id: side === 'defender' ? 'vyse' : 'sova', name: side === 'defender' ? 'Vyse' : 'Sova' },
      money: 5200,
      loadoutValue: 4100,
      netWorth: 9300,
      alive: true,
      currentHealth: 100,
      currentArmor: 50,
      position: { x: baseX, y: baseY },
      inventory: { items: [{ id: 'vandal', name: 'Vandal', quantity: 1, equipped: true }] }
    },
    {
      id: `${prefix}2`,
      character: { id: 'jett', name: 'Jett' },
      money: 5000,
      loadoutValue: hasOp ? 5700 : 3900,
      netWorth: 10000,
      alive: true,
      currentHealth: 100,
      currentArmor: 50,
      position: { x: baseX + 200, y: baseY + 100 },
      inventory: {
        items: hasOp
          ? [{ id: 'operator', name: 'Operator', quantity: 1, equipped: true }]
          : [{ id: 'phantom', name: 'Phantom', quantity: 1, equipped: true }]
      }
    },
    {
      id: `${prefix}3`,
      character: { id: 'omen', name: 'Omen' },
      money: 3200,
      loadoutValue: 3900,
      netWorth: 7100,
      alive: true,
      currentHealth: 100,
      currentArmor: 50,
      position: { x: baseX + 400, y: baseY },
      inventory: { items: [{ id: 'phantom', name: 'Phantom', quantity: 1, equipped: true }] }
    },
    {
      id: `${prefix}4`,
      character: { id: 'viper', name: 'Viper' },
      money: 3000,
      loadoutValue: 3900,
      netWorth: 6900,
      alive: true,
      currentHealth: 100,
      currentArmor: 50,
      position: { x: baseX + 600, y: baseY },
      inventory: { items: [{ id: 'phantom', name: 'Phantom', quantity: 1, equipped: true }] }
    },
    {
      id: `${prefix}5`,
      character: { id: 'killjoy', name: 'Killjoy' },
      money: 3100,
      loadoutValue: 3900,
      netWorth: 7000,
      alive: true,
      currentHealth: 100,
      currentArmor: 50,
      position: { x: baseX + 800, y: baseY },
      inventory: { items: [{ id: 'vandal', name: 'Vandal', quantity: 1, equipped: true }] }
    }
  ];

  const makeGameState = (segments, finished = false, defPosShift = 0) => ({
    id: gameId,
    sequenceNumber: 1,
    map: {
      name: mapName,
      bounds: { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } }
    },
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
        players: makePlayers('syn-team-a', 'defender', 'pa', 2000 + defPosShift, 4000, segments.length === 1)
      },
      {
        id: 'syn-team-b',
        name: 'SynBeta',
        side: 'attacker',
        score: 1,
        won: false,
        players: makePlayers('syn-team-b', 'attacker', 'pb', 8000, 4000, false)
      }
    ],
    segments
  });

  const segR1Open = {
    id: 'round-1',
    type: 'round',
    sequenceNumber: 1,
    startedAt: '2026-12-01T10:00:05.000Z',
    finished: false,
    teams: [
      { id: 'syn-team-a', side: 'defender', won: false },
      { id: 'syn-team-b', side: 'attacker', won: false }
    ]
  };
  const segR1Done = {
    ...segR1Open,
    finished: true,
    teams: [
      { id: 'syn-team-a', side: 'defender', won: true },
      { id: 'syn-team-b', side: 'attacker', won: false }
    ]
  };
  const segR2Open = {
    id: 'round-2',
    type: 'round',
    sequenceNumber: 2,
    startedAt: '2026-12-01T10:01:05.000Z',
    finished: false,
    teams: [
      { id: 'syn-team-a', side: 'defender', won: false },
      { id: 'syn-team-b', side: 'attacker', won: false }
    ]
  };
  const segR2Done = {
    ...segR2Open,
    finished: true,
    teams: [
      { id: 'syn-team-a', side: 'defender', won: false },
      { id: 'syn-team-b', side: 'attacker', won: true }
    ]
  };

  // Two rounds: R1 casts shear in cell (2,5) [x=2000,y=4200]; R2 casts shear outside in cell (7,2) [x=6000,y=2000]
  const envelopes = [];
  const supplements = [];
  let seq = 1;
  const pushEnv = (occurredAt, events) => {
    envelopes.push({
      id: `env-${seq}`,
      correlationId: `corr-${seq}`,
      occurredAt,
      seriesId,
      sequenceNumber: seq,
      events
    });
    seq += 1;
  };

  pushEnv('2026-12-01T10:00:00.000Z', [
    { id: 'ev-start-feed', type: 'grid-started-feed', includesFullState: false }
  ]);
  pushEnv('2026-12-01T10:00:01.000Z', [
    {
      id: 'ev-start-game',
      type: 'series-started-game',
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Open], false)] }
    }
  ]);

  // Round 1 (supporting cast at x=2000, y=4200)
  pushEnv('2026-12-01T10:00:05.000Z', [
    {
      id: 'ev-r1-start',
      type: 'game-started-round',
      target: { id: 'round-1' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Open], false)] }
    }
  ]);
  pushEnv('2026-12-01T10:00:10.000Z', [
    {
      id: 'ev-r1-cast',
      type: 'player-used-ability',
      actor: { id: 'pa1', state: { teamId: 'syn-team-a', game: { position: { x: 2000, y: 4200 } } } },
      target: { id: 'shear', state: { id: 'shear', name: 'Shear' } }
    }
  ]);
  supplements.push({
    series_id: seriesId,
    game_id: gameId,
    grid_event_id: 'ev-r1-cast',
    in_grid: true,
    occurred_at: '2026-12-01T10:00:10.000Z',
    player_id: 'pa1',
    ability: 'shear',
    slot: 'ABILITY_1',
    charges_consumed: 1,
    frame_before: { offset_ms: -100, position: { x: 2000, y: 4200, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    frame_after: { offset_ms: 100, position: { x: 2000, y: 4200, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    interpolated: { weight: 0.5, position: { x: 2000, y: 4200, z: 0 }, view: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    quality: 'ok'
  });
  pushEnv('2026-12-01T10:00:15.000Z', [
    {
      id: 'ev-r1-freeze-end',
      type: 'round-ended-freezetime',
      actor: { id: 'round-1' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Open], false)] }
    }
  ]);
  pushEnv('2026-12-01T10:00:25.000Z', [
    {
      id: 'ev-r1-dmg',
      type: 'player-damaged-player',
      actor: {
        id: 'pa2',
        state: { teamId: 'syn-team-a', game: { position: { x: 2800, y: 4100 } } },
        stateDelta: { game: { damageDealtSources: [{ source: { name: 'operator' }, damageAmount: 150, occurrenceCount: 1 }] } }
      },
      target: { id: 'pb1', state: { teamId: 'syn-team-b', game: { position: { x: 7600, y: 4100 } } } }
    }
  ]);
  pushEnv('2026-12-01T10:00:35.000Z', [
    { id: 'ev-r1-win', type: 'team-won-round', actor: { id: 'syn-team-a' }, target: { id: 'round-1' } },
    {
      id: 'ev-r1-end',
      type: 'game-ended-round',
      target: { id: 'round-1' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Done], false)] }
    }
  ]);

  // Round 2 (comparable exception cast outside cell (2,5): x=6000, y=2000)
  pushEnv('2026-12-01T10:01:05.000Z', [
    {
      id: 'ev-r2-start',
      type: 'game-started-round',
      target: { id: 'round-2' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Done, segR2Open], false)] }
    }
  ]);
  pushEnv('2026-12-01T10:01:10.000Z', [
    {
      id: 'ev-r2-cast',
      type: 'player-used-ability',
      actor: { id: 'pa1', state: { teamId: 'syn-team-a', game: { position: { x: 6000, y: 2000 } } } },
      target: { id: 'shear', state: { id: 'shear', name: 'Shear' } }
    }
  ]);
  supplements.push({
    series_id: seriesId,
    game_id: gameId,
    grid_event_id: 'ev-r2-cast',
    in_grid: true,
    occurred_at: '2026-12-01T10:01:10.000Z',
    player_id: 'pa1',
    ability: 'shear',
    slot: 'ABILITY_1',
    charges_consumed: 1,
    frame_before: { offset_ms: -100, position: { x: 6000, y: 2000, z: 0 }, view: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    frame_after: { offset_ms: 100, position: { x: 6000, y: 2000, z: 0 }, view: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    interpolated: { weight: 0.5, position: { x: 6000, y: 2000, z: 0 }, view: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    quality: 'ok'
  });
  pushEnv('2026-12-01T10:01:15.000Z', [
    {
      id: 'ev-r2-freeze-end',
      type: 'round-ended-freezetime',
      actor: { id: 'round-2' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Done, segR2Open], false)] }
    }
  ]);
  pushEnv('2026-12-01T10:01:35.000Z', [
    { id: 'ev-r2-win', type: 'team-won-round', actor: { id: 'syn-team-b' }, target: { id: 'round-2' } },
    {
      id: 'ev-r2-end',
      type: 'game-ended-round',
      target: { id: 'round-2' },
      includesFullState: true,
      seriesState: { valid: true, games: [makeGameState([segR1Done, segR2Done], true)] }
    }
  ]);
  pushEnv('2026-12-01T10:01:40.000Z', [
    { id: 'ev-end-feed', type: 'grid-ended-feed', includesFullState: true }
  ]);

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

  // Build starter CSVs dynamically so guard never mistakes synthetic test fixture headers for leaked starter CSVs
  fs.writeFileSync(
    path.join(dataDir, 'val', 'series.csv'),
    makeCsv(
      ['series_id', 'event', 'stage', 'scheduled_start', 'teams', 'file', 'ability_supplement'],
      [[seriesId, 'Synthetic Cup', 'Groups', '2026-12-01T10:00:00Z', 'SynAlpha vs SynBeta', eventsFile, suppFile]]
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
        ['val', 'syn-team-a', 'SynAlpha', '', '1', 'Synthetic Cup', '2026-12-01', '2026-12-01'],
        ['val', 'syn-team-b', 'SynBeta', '', '1', 'Synthetic Cup', '2026-12-01', '2026-12-01']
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
      [['val', 't1', 'Synthetic Cup', 'Synthetic Cup', 'Groups', '1', '2026-12-01', '2026-12-01']]
    )
  );

  return { baseDir, dataDir, cacheDir };
}

test('Fiction adapter passes strict contracts/validate.mjs across all layers, maps, and rounds', async () => {
  const adapter = createFictionAdapter(2627);
  const queries = [
    { team: 'northline', map: 'quarry', layer: 'origin' },
    { team: 'northline', map: 'quarry', layer: 'hold', weapons: ['long-rifle'] },
    { team: 'northline', map: 'quarry', layer: 'hold', weapons: ['long-rifle'], bin: '20-40' },
    { team: 'northline', map: 'quarry', layer: 'hold', weapons: ['heavy-lmg'], bin: '40+' },
    { team: 'northline', map: 'quarry', layer: 'estimate' },
    { team: 'northline', map: 'foundry', layer: 'origin' },
    { team: 'northline', map: 'canal', layer: 'origin' },
    { team: 'northline_b', map: 'quarry', layer: 'origin' },
    { team: 'northline', map: 'quarry', sides: ['attacker'], layer: 'origin' }
  ];

  for (let i = 0; i < queries.length; i += 1) {
    const view = await adapter.queryView(queries[i], i + 1, { selfScout: i % 2 === 1 });
    const vCheck = validateView(view);
    assert.equal(vCheck.ok, true, `Fiction view[${i}] invalid: ${vCheck.errors.join('; ')}`);

    for (const mark of view.marks) {
      if (mark.evidence[0]) {
        const rep = await adapter.getReplay(mark.evidence[0], i + 1, view.digest);
        const rCheck = validateReplay(rep);
        assert.equal(rCheck.ok, true, `Fiction replay invalid: ${rCheck.errors.join('; ')}`);
      }
    }
  }
});

test('Full local ETL -> shard -> loopback server -> loopback adapter -> workbench state integration (synthetic temp corpus)', async () => {
  const { baseDir, dataDir, cacheDir } = createSyntheticTempCorpus();
  const distTmp1 = path.join(baseDir, 'dist1');
  const distTmp2 = path.join(baseDir, 'dist2');
  let srv = null;

  try {
    // 1. Verify public build remains 100% isolated and deterministic
    const m1 = buildPublic({ outDir: distTmp1 });
    const m2 = buildPublic({ outDir: distTmp2 });
    assert.equal(m1.buildSha256, m2.buildSha256);
    const pubHtml = fs.readFileSync(path.join(distTmp1, 'index.html'), 'utf8');
    assert.doesNotMatch(pubHtml, /halfstep-nonce|loopback\.mjs|127\.0\.0\.1|localhost/i);

    // 2. Run real ETL ingestion into external temp cache
    const indexes = loadIndexes(dataDir);
    const ingestSummary = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: indexes.seriesList,
      scope: 'complete',
      force: true
    });
    assert.equal(ingestSummary.processed, 1);
    assert.equal(ingestSummary.quarantined, 0);
    assert.equal(ingestSummary.totalValidGames, 1);
    assert.equal(ingestSummary.totalRetainedRounds, 2);

    // 3. Boot live local/serve.mjs on 127.0.0.1 ephemeral port
    let mockNow = Date.parse('2026-12-20T00:00:00Z');
    srv = createLocalServer({
      host: '127.0.0.1',
      port: 0,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
      dataDir,
      cacheDir,
      nowFn: () => mockNow
    });
    const { port, nonce } = await srv.listen();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 4. Verify GET / injects per-process nonce meta tag and loopback bootstrap strictly in loopback response
    const rootRes = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      headers: { Host: `127.0.0.1:${port}` }
    });
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.text, new RegExp(`<meta name="halfstep-nonce" content="${nonce}">`));
    assert.match(rootRes.text, /<script type="module" src="\.\/adapters\/loopback\.mjs"><\/script>/);
    assert.equal(rootRes.headers['cache-control'], 'no-store');
    assert.equal(rootRes.headers['x-frame-options'], 'DENY');

    // 5. Reject bad Host, bad Origin, missing nonce, wrong nonce
    const badHost = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      headers: { Host: 'attacker.invalid:80' }
    });
    assert.equal(badHost.status, 403);
    assert.equal(validateError(badHost.json).ok, true);

    const badOrigin = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/v1/session',
      method: 'GET',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://attacker.invalid' }
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(validateError(badOrigin.json).ok, true);

    const badNonce = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/view',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: baseUrl,
          'X-Halfstep-Nonce': 'wrong-nonce',
          'Content-Type': 'application/json'
        }
      },
      JSON.stringify({ revision: 1, query: {} })
    );
    assert.equal(badNonce.status, 403);
    assert.equal(validateError(badNonce.json).ok, true);

    // 6. Exercise createLoopbackAdapter + createWorkbenchState end-to-end against live loopback server
    const adapter = createLoopbackAdapter({ nonce, baseUrl });
    const session = await adapter.init();
    assert.equal(session.mode, 'local');
    assert.ok(adapter.initialQuery, 'Session must supply local initialQuery');
    assert.ok(adapter.catalog.teams.some((t) => t.id === 'syn-team-a'));

    const store = createWorkbenchState(adapter);
    const view = await store.refresh('boot');
    assert.ok(view, 'Local workbench boot must return validated View');
    assert.equal(validateView(view).ok, true);
    assert.equal(view.mode, 'local');
    assert.equal(view.marks.length, 2);
    assert.equal(view.marks[0].stat.hits, 1);
    assert.equal(view.marks[0].stat.eligible, 2);

    // Active replay & compare replay cold-extracted from synthetic zstd file!
    assert.ok(store.state.activeReplay, 'Active replay must load automatically');
    assert.equal(validateReplay(store.state.activeReplay).ok, true);
    assert.ok(store.state.compareReplay, 'Comparable exception replay must load automatically');
    assert.equal(validateReplay(store.state.compareReplay).ok, true);

    // selectMark & selectRound must use current view.revision without triggering 409 STALE
    await store.selectMark(view.marks[1].key);
    assert.equal(store.state.selectedMarkKey, view.marks[1].key);
    assert.equal(validateReplay(store.state.activeReplay).ok, true);

    await store.selectRound(view.marks[0].evidence[0].round);
    assert.equal(store.state.selectedRoundKey, view.marks[0].evidence[0].round);
    assert.equal(validateReplay(store.state.activeReplay).ok, true);

    // Unauthorized round key rejected with 403 OUT_OF_SCOPE
    const unauthReplay = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/replay',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: baseUrl,
          'X-Halfstep-Nonce': nonce,
          'Content-Type': 'application/json'
        }
      },
      JSON.stringify({
        revision: view.revision,
        digest: view.digest,
        ref: { round: 'unauthorized-round-key', subject: null, event: null, ms: 0, ordinal: 0 }
      })
    );
    assert.equal(unauthReplay.status, 403);
    assert.equal(unauthReplay.json.code, 'OUT_OF_SCOPE');

    // 7. License expiry fail-closed on BOTH GET / and POST /v1/view
    mockNow = Date.parse('2027-02-01T00:00:00Z');
    const expiredRoot = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      headers: { Host: `127.0.0.1:${port}` }
    });
    assert.equal(expiredRoot.status, 403);
    assert.equal(expiredRoot.json.code, 'EXPIRED');

    const expiredView = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/view',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: baseUrl,
          'X-Halfstep-Nonce': nonce,
          'Content-Type': 'application/json'
        }
      },
      JSON.stringify({ revision: 99, query: adapter.initialQuery })
    );
    assert.equal(expiredView.status, 403);
    assert.equal(expiredView.json.code, 'EXPIRED');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});
