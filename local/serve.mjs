// Loopback-only local server with Host/Origin/Nonce/CSP/no-store/expiry guards (§8.2, §9).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  CONTRACT_VERSION,
  canonicalStringify
} from '../contracts/canonical.mjs';
import {
  makeErrorEnvelope,
  validateQuery,
  validateReplay
} from '../contracts/validate.mjs';
import { executeViewQuery } from '../engine/query.mjs';
import { FOOTPRINT_BIN_SIZE_CM, FOOTPRINT_MIN_ROUNDS, pointToCell } from '../engine/incidence.mjs';
import { checkLicense } from './expiry.mjs';
import { BoundedLru, loadManifest, readCompactShard } from './compact.mjs';
import { loadIndexes, resolveSquadPresets } from './indexes.mjs';
import { REPO_ROOT, isPathInside, resolveCacheDir, resolveDataDir } from './paths.mjs';
import { extractLocalReplay } from './replay.mjs';

const MAX_BODY_BYTES = 256 * 1024; // 256 KiB request cap

const STATIC_MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml']
]);

// Allowlisted top-level source directories served to same-origin local browser
const ALLOWLIST_DIRS = new Set(['web', 'contracts', 'engine', 'fiction']);

const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
});

function sendJson(res, statusCode, payload) {
  const body = Buffer.from(canonicalStringify(payload), 'utf8');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length)
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Body too large');
        err.code = 'BUDGET';
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.length > 0 ? JSON.parse(text) : {});
      } catch {
        const err = new Error('Malformed JSON');
        err.code = 'INVALID_QUERY';
        reject(err);
      }
    });
    req.on('error', () => {
      const err = new Error('Stream read error');
      err.code = 'CORRUPT';
      reject(err);
    });
  });
}

const LOCAL_INDEX_PATHS = new Set(['/', '/index.html', '/web/index.html']);

function injectLoopbackHtml(html, nonce) {
  const safeNonce = String(nonce).replace(/[^A-Za-z0-9_-]/g, '');
  let out = html.replace(
    '</head>',
    `  <meta name="halfstep-nonce" content="${safeNonce}">\n</head>`
  );
  out = out.replace(
    '<script type="module" src="./main.mjs"></script>',
    '<script type="module" src="./adapters/loopback.mjs"></script>\n  <script type="module" src="./main.mjs"></script>'
  );
  return out;
}

const LOCAL_REHEARSAL_COMPS = [
  {
    id: 'comp-recon-flash',
    label: 'Recon + Flash',
    agents: ['sova', 'breach', 'omen', 'jett', 'vyse'],
    counterAbilities: ['recon-bolt', 'flashpoint']
  },
  {
    id: 'comp-no-counter',
    label: 'No counter utility',
    agents: ['reyna', 'chamber', 'sage', 'deadlock', 'iso'],
    counterAbilities: []
  }
];

function computeLocalFootprints(rounds) {
  /** @type {Map<string, { bounds: any, counts: Map<string, { bx: number, by: number, count: number }> }>} */
  const byMap = new Map();
  for (const r of rounds ?? []) {
    const isDisabled = Boolean(r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct'));
    if (isDisabled || !r.bounds?.min || !r.bounds?.max) continue;
    const mapId = String(r.map ?? '').toLowerCase();
    if (!mapId) continue;

    let entry = byMap.get(mapId);
    if (!entry) {
      entry = { bounds: r.bounds, counts: new Map() };
      byMap.set(mapId, entry);
    }

    const seenInRound = new Set();
    const recordBin = (bx, by) => {
      const k = `${bx},${by}`;
      if (seenInRound.has(k)) return;
      seenInRound.add(k);
      let bin = entry.counts.get(k);
      if (!bin) {
        bin = { bx, by, count: 0 };
        entry.counts.set(k, bin);
      }
      bin.count++;
    };

    if (Array.isArray(r.movementBins2m) && r.movementBins2m.length > 0) {
      for (const [bx, by] of r.movementBins2m) {
        recordBin(bx, by);
      }
    } else if (Array.isArray(r.snapshots) && r.snapshots.length > 0) {
      for (const snap of r.snapshots) {
        for (const p of snap.players ?? []) {
          if (p.alive === false || p.x === null || p.y === null) continue;
          const cell = pointToCell({ x: p.x, y: p.y }, entry.bounds, FOOTPRINT_BIN_SIZE_CM);
          if (cell) recordBin(cell[0], cell[1]);
        }
      }
    }
  }

  /** @type {Record<string, Array<{ xCm: number, yCm: number, rounds: number }>>} */
  const out = {};
  for (const [mapId, { bounds, counts }] of byMap.entries()) {
    const bins = [];
    for (const c of counts.values()) {
      if (c.count >= FOOTPRINT_MIN_ROUNDS) {
        bins.push({
          xCm: bounds.min.x + c.bx * FOOTPRINT_BIN_SIZE_CM,
          yCm: bounds.min.y + c.by * FOOTPRINT_BIN_SIZE_CM,
          rounds: c.count
        });
      }
    }
    bins.sort((a, b) => (a.xCm !== b.xCm ? a.xCm - b.xCm : a.yCm - b.yCm));
    out[mapId] = bins;
  }
  return out;
}

function buildLocalSessionCatalog(rounds, indexes, presets) {
  const teamMap = new Map();
  const mapSet = new Set();
  const leagueSet = new Set();
  const patchSet = new Set();
  const abilitySet = new Set();

  for (const r of rounds ?? []) {
    if (r.map) mapSet.add(String(r.map));
    if (r.league) leagueSet.add(String(r.league));
    if (r.patch) patchSet.add(String(r.patch));
    for (const a of r.actors ?? []) {
      const tid = String(a.team);
      let entry = teamMap.get(tid);
      if (!entry) {
        const metaTeam = indexes?.valTeams?.get(tid);
        entry = { id: tid, name: metaTeam?.name ?? tid, rosterMap: new Map(), leagueSet: new Set() };
        teamMap.set(tid, entry);
      }
      if (r.league) entry.leagueSet.add(String(r.league));
      if (!entry.rosterMap.has(a.id)) {
        const metaPlayer = indexes?.valPlayers?.get(a.id);
        entry.rosterMap.set(a.id, {
          id: String(a.id),
          name: metaPlayer?.name ?? String(a.id),
          agent: String(a.agent)
        });
      }
    }
    for (const c of r.casts ?? []) {
      if (c.ability) abilitySet.add(String(c.ability));
    }
  }

  const teams = Array.from(teamMap.values())
    .map((t) => {
      const leagues = Array.from(t.leagueSet).sort();
      return {
        id: t.id,
        name: t.name,
        league: leagues[0] ?? null,
        leagues,
        roster: Array.from(t.rosterMap.values()).sort((a, b) => a.name.localeCompare(b.name))
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const maps = Array.from(mapSet)
    .sort()
    .map((id) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) }));
  const leagues = Array.from(leagueSet)
    .sort()
    .map((id) => ({ id, label: id }));
  const patches = Array.from(patchSet).sort();
  const abilities = Array.from(abilitySet)
    .sort()
    .map((id) => ({ id, label: id }));
  const weapons = [
    { id: 'operator', label: 'Operator' },
    { id: 'odin', label: 'Odin' },
    { id: 'outlaw', label: 'Outlaw' },
    { id: 'marshal', label: 'Marshal' }
  ];
  const comps = LOCAL_REHEARSAL_COMPS.map(({ id, label, counterAbilities }) => ({
    id,
    label,
    counterAbilities
  }));

  // Build sensible local quickstart initialQuery (§7.1: Lotus example when VCT preset present)
  let initialQuery = null;
  const vctPreset = presets.find((p) => p.id === 'self-vct');
  if (vctPreset) {
    const lotusVyseRounds = (rounds ?? []).filter(
      (r) =>
        String(r.map).toLowerCase() === 'lotus' &&
        (r.actors ?? []).some(
          (a) => a.team === vctPreset.teamId && a.side === 'defender' && String(a.agent).toLowerCase() === 'vyse'
        )
    );
    if (lotusVyseRounds.length > 0) {
      const matchedLeagues = Array.from(
        new Set(lotusVyseRounds.map((r) => String(r.league ?? '')).filter(Boolean))
      ).sort();
      initialQuery = {
        team: vctPreset.teamId,
        opponents: [],
        map: 'lotus',
        leagues: matchedLeagues.length > 0 ? matchedLeagues : (vctPreset.leagues ?? (vctPreset.league ? [vctPreset.league] : [])),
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
    }
  }
  if (!initialQuery && rounds && rounds.length > 0) {
    const first = rounds[0];
    const defActor = (first.actors ?? []).find((a) => a.side === 'defender') ?? first.actors?.[0];
    const prepCast = (first.casts ?? []).find((c) => c.teamId === defActor?.team && c.phase === 'prep');
    initialQuery = {
      team: defActor?.team ?? (teams[0]?.id ?? 'team-1'),
      opponents: [],
      map: String(first.map ?? (maps[0]?.id ?? 'unknown')),
      leagues: first.league ? [String(first.league)] : [],
      players: [],
      agents: [],
      comp: [],
      patches: [],
      sides: [defActor?.side === 'attacker' ? 'attacker' : 'defender'],
      weapons: [],
      abilities: prepCast?.ability ? [String(prepCast.ability)] : [],
      weaponScope: 'barrier',
      samePlayer: false,
      bin: prepCast ? 'prep' : 'all',
      phase: prepCast ? 'prep' : null,
      layer: 'origin',
      cell: null,
      polygon: [],
      leadMs: 2000,
      model: null
    };
  }

  return {
    catalog: { teams, maps, leagues, patches, abilities, weapons, comps },
    initialQuery
  };
}

/**
 * Resolve an allowlisted static file path safely inside REPO_ROOT (never serving local/ or outside files).
 * @param {string} urlPath
 * @param {string} staticRoot
 */
function resolveStaticAsset(urlPath, staticRoot) {
  let clean = urlPath.split('?')[0];
  if (clean === '/' || clean === '') clean = '/web/index.html';
  if (clean.includes('\0') || clean.includes('\\') || clean.includes('..')) return null;

  const trimmed = clean.replace(/^\/+/, '');
  const parts = trimmed.split('/');
  if (!ALLOWLIST_DIRS.has(parts[0])) {
    // Also allow root-relative web assets like /screen.css -> /web/screen.css
    const webCandidate = path.resolve(staticRoot, 'web', trimmed);
    if (fs.existsSync(webCandidate) && fs.statSync(webCandidate).isFile()) {
      const realWeb = fs.realpathSync(webCandidate);
      const realRoot = fs.realpathSync(path.join(staticRoot, 'web'));
      const ext = path.extname(realWeb).toLowerCase();
      if (isPathInside(realRoot, realWeb) && STATIC_MIME.has(ext)) {
        return { filePath: realWeb, mime: STATIC_MIME.get(ext) };
      }
    }
    return null;
  }

  const candidate = path.resolve(staticRoot, ...parts);
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  const realCandidate = fs.realpathSync(candidate);
  const realAllowedRoot = fs.realpathSync(path.join(staticRoot, parts[0]));
  const ext = path.extname(realCandidate).toLowerCase();
  if (!isPathInside(realAllowedRoot, realCandidate) || !STATIC_MIME.has(ext)) return null;
  return { filePath: realCandidate, mime: STATIC_MIME.get(ext) };
}

/**
 * Create the local Halfstep HTTP loopback server (§8.2, §9).
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   env?: Record<string, string | undefined>,
 *   dataDir?: string,
 *   cacheDir?: string,
 *   staticRoot?: string,
 *   nowFn?: () => number,
 *   preloadedRounds?: any[],
 *   preloadedGames?: any[],
 *   preloadedDraftActions?: any[],
 *   corpusDigest?: string,
 *   scope?: 'partial' | 'complete'
 * }} [opts]
 */
export function createLocalServer(opts = {}) {
  const host = opts.host ?? '127.0.0.1';
  if (host !== '127.0.0.1') {
    const err = new Error('Local server must bind exclusively to 127.0.0.1');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }

  const env = opts.env ?? process.env;
  const nowFn = opts.nowFn ?? (() => Date.now());
  const staticRoot = opts.staticRoot ?? REPO_ROOT;
  const nonce = crypto.randomBytes(24).toString('base64url');
  const replayLru = new BoundedLru(16);

  // Volatile state cleared immediately on license expiry
  let cachedRounds = opts.preloadedRounds ?? null;
  let cachedGames = opts.preloadedGames ?? null;
  let cachedDraftActions = opts.preloadedDraftActions ?? null;
  let cachedExclusions = [];
  let cachedIndexes = null;
  let cachedFootprints = opts.preloadedRounds ? computeLocalFootprints(opts.preloadedRounds) : {};
  let cachedCorpusDigest = opts.corpusDigest ?? null;
  let cachedScope = opts.scope ?? 'partial';
  let latestRevision = 0;
  let latestDigest = null;
  let authorizedRoundKeys = new Set();

  function clearVolatileState() {
    replayLru.clear();
    cachedRounds = null;
    cachedGames = null;
    cachedDraftActions = null;
    cachedExclusions = [];
    cachedIndexes = null;
    cachedFootprints = {};
    cachedCorpusDigest = null;
    cachedScope = 'partial';
    latestDigest = null;
    authorizedRoundKeys.clear();
  }

  function ensureLoaded() {
    if (cachedRounds !== null) return;
    const dataDir = opts.dataDir ?? resolveDataDir({ env });
    const cacheDir = opts.cacheDir ?? resolveCacheDir({ env });
    const manifest = loadManifest(cacheDir);
    cachedIndexes = loadIndexes(dataDir);
    cachedCorpusDigest = manifest.corpusDigest ?? 'local-unindexed';
    cachedScope = manifest.scope ?? 'partial';

    const rounds = [];
    const games = [];
    const draftActions = [];
    const exMap = new Map();

    if (Array.isArray(manifest.quarantinedSeries) && manifest.quarantinedSeries.length > 0) {
      cachedScope = 'partial';
      exMap.set('quarantined_series', manifest.quarantinedSeries.length);
    }

    for (const sid of Object.keys(manifest.entries).sort()) {
      let shard = null;
      try {
        shard = readCompactShard(cacheDir, manifest, sid);
      } catch {
        cachedScope = 'partial';
        exMap.set('corrupt_shard_quarantined', (exMap.get('corrupt_shard_quarantined') ?? 0) + 1);
        continue;
      }
      if (!shard) {
        cachedScope = 'partial';
        exMap.set('missing_shard_quarantined', (exMap.get('missing_shard_quarantined') ?? 0) + 1);
        continue;
      }
      for (const ex of shard.exclusions ?? []) {
        exMap.set(ex.reason, (exMap.get(ex.reason) ?? 0) + ex.n);
      }
      const league = String(shard.eventName ?? '').trim() || 'Local';
      for (const sess of shard.sessions ?? []) {
        if (!sess.valid) continue;
        for (const da of sess.draftActions ?? []) draftActions.push(da);
        for (const g of sess.games ?? []) {
          const gameSpatialDisabled = Boolean(
            g.boundsGate?.spatialDisabled || (g.flags ?? []).includes('spatial_disabled_oob_gt_2pct')
          );
          games.push({
            seriesId: shard.seriesId,
            gameId: g.gameId,
            map: g.map,
            patch: g.patch,
            winnerTeamId: g.teams?.find((t) => t.won)?.id ?? null,
            teams: g.teams ?? []
          });
          for (const r of g.rounds ?? []) {
            const spatialDisabled = Boolean(
              gameSpatialDisabled || r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct')
            );
            rounds.push({
              ...r,
              league,
              spatialDisabled,
              scheduledStart: shard.scheduledStart
            });
          }
        }
      }
    }

    cachedRounds = rounds;
    cachedGames = games;
    cachedDraftActions = draftActions;
    cachedExclusions = Array.from(exMap.entries()).map(([reason, n]) => ({ reason, n }));
    cachedFootprints = computeLocalFootprints(rounds);
  }

  const server = http.createServer(async (req, res) => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : opts.port ?? 0;
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

    // 1. Validate Host header (§9)
    const reqHost = String(req.headers.host ?? '');
    if (!allowedHosts.has(reqHost)) {
      sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
      return;
    }

    // 2. Validate Origin header when present (same-origin only, no CORS, §9)
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(String(origin))) {
      sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
      return;
    }

    // 3. Reject CORS preflight
    if (req.method === 'OPTIONS') {
      sendJson(res, 405, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
      return;
    }

    const urlPath = String(req.url ?? '/').split('?')[0];

    // 4. Static allowlisted GET routes
    if (req.method === 'GET' && !urlPath.startsWith('/v1/')) {
      const isEntryHtml = LOCAL_INDEX_PATHS.has(urlPath);
      if (isEntryHtml) {
        const entryLic = checkLicense({
          now: nowFn(),
          env,
          dataDir: opts.dataDir ?? null,
          cacheDir: opts.cacheDir ?? null
        });
        if (!entryLic.ok) {
          clearVolatileState();
          sendJson(res, 403, makeErrorEnvelope(entryLic.code ?? 'EXPIRED', latestRevision, false));
          return;
        }
      }
      const asset = resolveStaticAsset(urlPath, staticRoot);
      if (!asset) {
        sendJson(res, 404, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
        return;
      }
      const data = isEntryHtml
        ? Buffer.from(injectLoopbackHtml(fs.readFileSync(asset.filePath, 'utf8'), nonce), 'utf8')
        : fs.readFileSync(asset.filePath);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': asset.mime,
        'Content-Length': String(data.length)
      });
      res.end(data);
      return;
    }

    // 5. Recheck license expiry on every API request (§9: fail closed & clear volatile views)
    const lic = checkLicense({
      now: nowFn(),
      env,
      dataDir: opts.dataDir ?? null,
      cacheDir: opts.cacheDir ?? null
    });
    if (!lic.ok) {
      clearVolatileState();
      sendJson(res, 403, makeErrorEnvelope(lic.code ?? 'EXPIRED', latestRevision, false));
      return;
    }

    // 6. Session bootstrap endpoint (same-origin GET /v1/session supplies per-process nonce & catalog)
    if (req.method === 'GET' && urlPath === '/v1/session') {
      let presets = [];
      let catalog = null;
      let initialQuery = null;
      try {
        ensureLoaded();
        if (cachedIndexes) {
          try {
            const sq = resolveSquadPresets(cachedIndexes);
            presets = [
              { id: 'self-vct', league: sq.vct.league, leagues: sq.vct.leagues, teamId: sq.vct.teamId, teamName: sq.vct.teamName },
              { id: 'self-gc', league: sq.gc.league, leagues: sq.gc.leagues, teamId: sq.gc.teamId, teamName: sq.gc.teamName }
            ];
          } catch {
            presets = [];
          }
        }
        const meta = buildLocalSessionCatalog(cachedRounds ?? [], cachedIndexes, presets);
        catalog = meta.catalog;
        initialQuery = meta.initialQuery;
      } catch {
        presets = [];
      }
      sendJson(res, 200, {
        v: CONTRACT_VERSION,
        mode: 'local',
        corpus: cachedCorpusDigest ?? 'local',
        nonce,
        scope: cachedScope,
        expiresAt: lic.expiresAt,
        presets,
        catalog,
        initialQuery,
        footprints: cachedFootprints
      });
      return;
    }

    // 7. Mutating / query API endpoints require exact per-process nonce (§9)
    const providedNonce = String(req.headers['x-halfstep-nonce'] ?? '');
    if (
      providedNonce.length !== nonce.length ||
      !crypto.timingSafeEqual(Buffer.from(providedNonce, 'utf8'), Buffer.from(nonce, 'utf8'))
    ) {
      sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
      return;
    }

    if (req.method === 'POST' && urlPath === '/v1/view') {
      try {
        const body = await readJsonBody(req);
        const revision = Number.isSafeInteger(body.revision) && body.revision >= 0 ? body.revision : latestRevision + 1;
        const qCheck = validateQuery(body.query);
        if (!qCheck.ok) {
          sendJson(res, 400, makeErrorEnvelope('INVALID_QUERY', revision, false));
          return;
        }
        ensureLoaded();
        const compEntry =
          typeof body.rehearsalCompId === 'string' && body.rehearsalCompId
            ? LOCAL_REHEARSAL_COMPS.find((c) => c.id === body.rehearsalCompId) ?? null
            : null;
        const view = executeViewQuery({
          mode: 'local',
          corpus: cachedCorpusDigest ?? 'local',
          revision,
          scope: cachedScope,
          query: body.query,
          rounds: cachedRounds ?? [],
          games: cachedGames ?? [],
          draftActions: cachedDraftActions ?? [],
          exclusions: cachedExclusions,
          selfScout: Boolean(body.selfScout),
          rehearsalComp: compEntry ? compEntry.agents : null
        });

        const spatialDisabledKeys = new Set(
          (cachedRounds ?? [])
            .filter((r) => Boolean(r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct')))
            .map((r) => r.key)
        );
        latestRevision = revision;
        latestDigest = view.digest;
        authorizedRoundKeys = new Set();
        const authorizeKey = (k) => {
          if (k && !spatialDisabledKeys.has(k)) authorizedRoundKeys.add(k);
        };
        for (const m of view.marks) {
          for (const r of m.evidence) authorizeKey(r.round);
          for (const r of m.exceptions) authorizeKey(r.round);
        }
        for (const p of view.profiles) {
          for (const c of p.contacts) authorizeKey(c.round);
          for (const s of p.shifts) {
            for (const r of s.refs) authorizeKey(r.round);
          }
        }

        sendJson(res, 200, view);
      } catch (err) {
        const code =
          err?.code && ['INVALID_QUERY', 'NO_DATA', 'INCOMPLETE', 'OUT_OF_SCOPE', 'EXPIRED', 'STALE', 'BUDGET', 'CORRUPT'].includes(err.code)
            ? err.code
            : 'CORRUPT';
        const status = code === 'INVALID_QUERY' ? 400 : code === 'BUDGET' ? 413 : code === 'NO_DATA' ? 404 : 500;
        sendJson(res, status, makeErrorEnvelope(code, latestRevision, code === 'BUDGET'));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/v1/replay') {
      try {
        const body = await readJsonBody(req);
        const revision = Number.isSafeInteger(body.revision) ? body.revision : -1;
        const digest = typeof body.digest === 'string' ? body.digest : '';
        const roundKey = typeof body.ref?.round === 'string' ? body.ref.round : '';

        if (revision !== latestRevision || !latestDigest || digest !== latestDigest) {
          sendJson(res, 409, makeErrorEnvelope('STALE', latestRevision, true));
          return;
        }
        if (!roundKey || !authorizedRoundKeys.has(roundKey)) {
          sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
          return;
        }

        ensureLoaded();
        const cachedMatch = (cachedRounds ?? []).find((r) => r.key === roundKey);
        if (cachedMatch && (cachedMatch.spatialDisabled || (cachedMatch.flags ?? []).includes('spatial_disabled_oob_gt_2pct'))) {
          sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
          return;
        }
        if (opts.preloadedRounds) {
          const found = opts.preloadedRounds.find((r) => r.key === roundKey);
          if (!found) {
            sendJson(res, 404, makeErrorEnvelope('NO_DATA', latestRevision, false));
            return;
          }
          if (found.spatialDisabled || (found.flags ?? []).includes('spatial_disabled_oob_gt_2pct')) {
            sendJson(res, 403, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
            return;
          }
          const { toCanonicalRound } = await import('./replay.mjs');
          const replayPayload = {
            v: CONTRACT_VERSION,
            mode: 'local',
            corpus: cachedCorpusDigest ?? 'local',
            digest: latestDigest,
            revision: latestRevision,
            round: toCanonicalRound(found)
          };
          const rCheck = validateReplay(replayPayload);
          if (!rCheck.ok) {
            sendJson(res, 500, makeErrorEnvelope('CORRUPT', latestRevision, false));
            return;
          }
          sendJson(res, 200, replayPayload);
          return;
        }

        const dataDir = opts.dataDir ?? resolveDataDir({ env });
        const replay = await extractLocalReplay({
          dataDir,
          indexes: cachedIndexes,
          roundKey,
          corpus: cachedCorpusDigest ?? 'local',
          digest: latestDigest,
          revision: latestRevision,
          lru: replayLru
        });
        sendJson(res, 200, replay);
      } catch (err) {
        const code =
          err?.code && ['INVALID_QUERY', 'NO_DATA', 'INCOMPLETE', 'OUT_OF_SCOPE', 'EXPIRED', 'STALE', 'BUDGET', 'CORRUPT'].includes(err.code)
            ? err.code
            : 'CORRUPT';
        sendJson(res, code === 'NO_DATA' ? 404 : 500, makeErrorEnvelope(code, latestRevision, false));
      }
      return;
    }

    sendJson(res, 404, makeErrorEnvelope('OUT_OF_SCOPE', latestRevision, false));
  });

  return {
    server,
    nonce,
    clearVolatileState,
    async listen() {
      const lic = checkLicense({
        now: nowFn(),
        env,
        dataDir: opts.dataDir ?? null,
        cacheDir: opts.cacheDir ?? null
      });
      if (!lic.ok) {
        const err = new Error(`License guard refused startup (${lic.reason})`);
        err.code = lic.code ?? 'EXPIRED';
        throw err;
      }
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port ?? 4173, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const address = server.address();
      return {
        host,
        port: typeof address === 'object' && address ? address.port : opts.port ?? 4173,
        nonce
      };
    },
    async close() {
      clearVolatileState();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
