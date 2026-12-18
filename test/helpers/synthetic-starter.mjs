// Shared synthetic starter corpus and loopback test helpers (zero real GRID data).

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { ingestSeriesBatch } from '../../local/cli.mjs';
import { loadIndexes } from '../../local/indexes.mjs';
import { createLocalServer } from '../../local/serve.mjs';
import { createLoopbackAdapter } from '../../web/adapters/loopback.mjs';

export function makeCsv(cols, rows) {
  return [cols.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
}

export function httpRequest(opts, bodyStr = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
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

export function initSyntheticStarterDirs(prefix, licenseText) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(baseDir, 'starter');
  const cacheDir = path.join(baseDir, 'cache');

  fs.mkdirSync(path.join(dataDir, 'val'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'val-ability-supplements'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'LICENSE.md'), licenseText, 'utf8');

  return { baseDir, dataDir, cacheDir };
}

export function writeSyntheticStarterFiles({
  dataDir,
  seriesId,
  gameId,
  mapName,
  patchStr,
  eventName,
  envelopes,
  supplements
}) {
  const eventsFile = `val/events_${seriesId}_grid.jsonl.zst`;
  const suppFile = `val-ability-supplements/${seriesId}.jsonl.zst`;
  const eventsPath = path.join(dataDir, ...eventsFile.split('/'));
  fs.writeFileSync(
    eventsPath,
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

  return { eventsPath };
}

export async function startSyntheticLoopback({
  dataDir,
  cacheDir,
  ingest = true,
  init = true,
  env = { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
  nowFn = () => Date.parse('2026-12-20T00:00:00Z')
}) {
  if (ingest) {
    const indexes = loadIndexes(dataDir);
    await ingestSeriesBatch({ dataDir, cacheDir, seriesEntries: indexes.seriesList, scope: 'complete', force: true });
  }
  const srv = createLocalServer({
    host: '127.0.0.1',
    port: 0,
    env,
    dataDir,
    cacheDir,
    nowFn
  });
  const { port, nonce } = await srv.listen();
  const adapter = createLoopbackAdapter({ nonce, baseUrl: `http://127.0.0.1:${port}` });
  const session = init ? await adapter.init() : null;
  return { srv, port, nonce, adapter, session };
}
