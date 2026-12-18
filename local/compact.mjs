// External compact zstd shard storage, manifest journal, and bounded LRU (§9).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  CONTRACT_VERSION,
  ENGINE_VERSION,
  QUALITY_RULES_VERSION,
  REDUCER_VERSION,
  canonicalStringify,
  computeCorpusDigest
} from '../contracts/canonical.mjs';
import { checkDiskBudget } from './paths.mjs';
import { FOOTPRINT_BIN_SIZE_CM, pointToCell } from '../engine/incidence.mjs';
import { TRACKED_WEAPONS, hasWeapon, normalizeWeaponId } from '../engine/possession.mjs';

export const SHARD_FORMAT_VERSION = 2;
const MANIFEST_FILENAME = 'manifest.json';

/**
 * Compute a deterministic SHA-256 digest of all index metadata that affects ingestion
 * (series event/league, stage, scheduledStart, valid/invalid games & session_valid, teams, rosters).
 * @param {any} seriesMeta
 * @returns {string}
 */
export function computeSeriesMetadataSha256(seriesMeta) {
  const allGamesRaw = Array.isArray(seriesMeta?.games) && seriesMeta.games.length > 0
    ? seriesMeta.games
    : [...(seriesMeta?.validGames ?? []), ...(seriesMeta?.invalidGames ?? [])];

  const games = allGamesRaw
    .map((g) => ({
      gameId: String(g.gameId ?? ''),
      gameNumber: g.gameNumber ?? 0,
      session: g.session ?? 1,
      sessionValid: g.sessionValid ?? null,
      map: String(g.map ?? ''),
      patch: String(g.patch ?? ''),
      finished: g.finished ?? null,
      winnerTeamId: g.winnerTeamId ?? null,
      team1Id: String(g.team1Id ?? ''),
      team1Name: String(g.team1Name ?? ''),
      team1Side: String(g.team1Side ?? ''),
      team1Score: g.team1Score ?? 0,
      team2Id: String(g.team2Id ?? ''),
      team2Name: String(g.team2Name ?? ''),
      team2Side: String(g.team2Side ?? ''),
      team2Score: g.team2Score ?? 0
    }))
    .sort((a, b) =>
      a.session !== b.session
        ? a.session - b.session
        : a.gameNumber !== b.gameNumber
          ? a.gameNumber - b.gameNumber
          : a.gameId < b.gameId
            ? -1
            : a.gameId > b.gameId
              ? 1
              : 0
    );

  const validGameIds = (seriesMeta?.validGames ?? [])
    .map((g) => `${g.session ?? 1}:${g.gameId ?? ''}`)
    .sort();

  const teamIds = Array.from(seriesMeta?.teamIds ?? [])
    .map(String)
    .sort();

  const teams = (seriesMeta?.teamsMeta ?? [])
    .map((t) => ({
      teamId: String(t.teamId ?? ''),
      name: String(t.name ?? ''),
      events: Array.isArray(t.events) ? [...t.events].map(String).sort() : []
    }))
    .sort((a, b) => (a.teamId < b.teamId ? -1 : a.teamId > b.teamId ? 1 : 0));

  const rosters = (seriesMeta?.rosters ?? [])
    .map((r) => ({
      session: r.session ?? 1,
      gameId: String(r.gameId ?? ''),
      teamId: String(r.teamId ?? ''),
      teamName: String(r.teamName ?? ''),
      side: String(r.side ?? ''),
      playerId: String(r.playerId ?? ''),
      playerName: String(r.playerName ?? ''),
      characterId: String(r.characterId ?? ''),
      characterName: String(r.characterName ?? ''),
      participationStatus: String(r.participationStatus ?? '')
    }))
    .sort((a, b) => {
      const ka = `${a.session}:${a.gameId}:${a.teamId}:${a.playerId}`;
      const kb = `${b.session}:${b.gameId}:${b.teamId}:${b.playerId}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

  const payload = {
    seriesId: String(seriesMeta?.seriesId ?? ''),
    event: String(seriesMeta?.event ?? ''),
    stage: String(seriesMeta?.stage ?? ''),
    scheduledStart: String(seriesMeta?.scheduledStart ?? ''),
    teamsLabel: String(seriesMeta?.teamsLabel ?? ''),
    file: String(seriesMeta?.file ?? ''),
    abilitySupplement: seriesMeta?.abilitySupplement ?? null,
    teamIds,
    teams,
    validGameIds,
    games,
    rosters
  };

  return crypto.createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

function extractCompactHolderSamples(round) {
  if (round.holderSamples && (!Array.isArray(round.snapshots) || round.snapshots.length === 0)) {
    return round.holderSamples;
  }
  const trackedSet = new Set(TRACKED_WEAPONS);
  const holderIds = new Set();
  for (const a of round.actors ?? []) {
    for (const w of TRACKED_WEAPONS) {
      if (hasWeapon(a.items, w) === true) {
        holderIds.add(String(a.id));
        break;
      }
    }
  }
  for (const ev of round.weaponEvents ?? []) {
    if (!ev.reversed && ev.kind === 'pickup' && trackedSet.has(normalizeWeaponId(ev.itemId)) && ev.playerId) {
      holderIds.add(String(ev.playerId));
    }
  }
  if (holderIds.size === 0 || !Array.isArray(round.snapshots) || round.snapshots.length === 0) {
    return {};
  }

  /** @type {Record<string, Array<{ tMs: number, ordinal: number, x: number, y: number }>>} */
  const out = {};
  for (const pid of holderIds) out[pid] = [];

  for (const snap of round.snapshots) {
    if (!Array.isArray(snap.players) || snap.players.length !== 10) continue;
    if (snap.tMs < 0) continue;
    for (const p of snap.players) {
      const pid = String(p.id);
      if (!holderIds.has(pid)) continue;
      if (p.alive === false || p.x === null || p.y === null) continue;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      out[pid].push({
        tMs: snap.tMs,
        ordinal: snap.ordinal,
        x: p.x,
        y: p.y
      });
    }
  }

  return out;
}

function extractMovementBins2m(round, spatialDisabled) {
  if (spatialDisabled || !round.bounds) return [];
  if (Array.isArray(round.movementBins2m) && (!Array.isArray(round.snapshots) || round.snapshots.length === 0)) {
    return round.movementBins2m;
  }
  const seen = new Set();
  const bins = [];
  const addPoint = (x, y) => {
    const cell = pointToCell({ x, y }, round.bounds, FOOTPRINT_BIN_SIZE_CM);
    if (!cell) return;
    const key = `${cell[0]},${cell[1]}`;
    if (seen.has(key)) return;
    seen.add(key);
    bins.push(cell);
  };

  if (Array.isArray(round.snapshots) && round.snapshots.length > 0) {
    for (const snap of round.snapshots) {
      for (const p of snap.players ?? []) {
        if (p.alive === false || p.x === null || p.y === null) continue;
        addPoint(p.x, p.y);
      }
    }
  } else {
    for (const a of round.actors ?? []) {
      if (a.alive === false || !a.barrierPos) continue;
      addPoint(a.barrierPos.x, a.barrierPos.y);
    }
  }

  bins.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  return bins;
}

/**
 * Strip heavy all-player movement histories before writing a compact private shard (§9).
 * Keeps round metadata, actors, barrier positions, casts, damages, kills, weaponEvents,
 * precomputed weapon hold summaries, and beats.
 *
 * @param {any} reducedSeries
 * @param {{ holdExtractor?: (round: any) => any }} [opts]
 */
export function compactSeriesPayload(reducedSeries, opts = {}) {
  return {
    v: SHARD_FORMAT_VERSION,
    seriesId: reducedSeries.seriesId,
    eventName: reducedSeries.eventName,
    scheduledStart: reducedSeries.scheduledStart,
    exclusions: reducedSeries.exclusions,
    sessions: reducedSeries.sessions.map((sess) => ({
      session: sess.session,
      closeReason: sess.closeReason,
      valid: sess.valid,
      envelopes: sess.envelopes,
      events: sess.events,
      fullFlags: sess.fullFlags,
      timestampReversals: sess.timestampReversals,
      duplicateEnvelopes: sess.duplicateEnvelopes,
      sequenceGaps: sess.sequenceGaps,
      anomalies: sess.anomalies,
      draftActions: sess.draftActions,
      flags: sess.flags,
      games: sess.games.map((g) => ({
        gameId: g.gameId,
        sequenceNumber: g.sequenceNumber,
        map: g.map,
        patch: g.patch,
        bounds: g.bounds,
        teams: g.teams,
        sampling: g.sampling,
        boundsGate: g.boundsGate,
        flags: g.flags,
        rounds: g.rounds.map((r) => ({
          key: r.key,
          seriesId: r.seriesId,
          session: r.session,
          gameId: r.gameId,
          segmentId: r.segmentId,
          attempt: r.attempt,
          number: r.number,
          map: r.map,
          patch: r.patch,
          bounds: r.bounds,
          startMs: r.startMs,
          endMs: r.endMs,
          freezeStartUtcMs: r.freezeStartUtcMs,
          freezeEndUtcMs: r.freezeEndUtcMs,
          plantMs: r.plantMs,
          endUtcMs: r.endUtcMs,
          winnerTeamId: r.winnerTeamId,
          mismatchRoundId: r.mismatchRoundId,
          timestampReversals: r.timestampReversals,
          livePauseIntervals: r.livePauseIntervals,
          actors: r.actors,
          casts: r.casts.map((c) => ({
            eventId: c.eventId,
            actorId: c.actorId,
            teamId: c.teamId,
            ability: c.ability,
            occurredAt: c.occurredAt,
            tMs: c.tMs,
            ordinal: c.ordinal,
            phase: c.phase,
            gridPos: c.gridPos,
            quality: {
              q: c.quality.q,
              pose: c.quality.pose,
              rawPosCm: c.quality.rawPosCm,
              rawView: c.quality.rawView,
              rawVelCmS: c.quality.rawVelCmS,
              hollow: c.quality.hollow,
              outOfBounds: c.quality.outOfBounds,
              eligibleForHardHotspot: c.quality.eligibleForHardHotspot,
              eligibleForFitting: c.quality.eligibleForFitting,
              reason: c.quality.reason
            }
          })),
          damages: r.damages,
          kills: r.kills,
          weaponEvents: r.weaponEvents,
          spatialDisabled: Boolean(g.boundsGate?.spatialDisabled || r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct')),
          holderSamples: extractCompactHolderSamples(r),
          movementBins2m: extractMovementBins2m(
            r,
            Boolean(g.boundsGate?.spatialDisabled || r.spatialDisabled || (r.flags ?? []).includes('spatial_disabled_oob_gt_2pct'))
          ),
          holdSummaries: opts.holdExtractor ? opts.holdExtractor(r) : null,
          beats: r.beats,
          flags: r.flags
        }))
      }))
    }))
  };
}

/**
 * Load or initialize the external cache manifest.
 * @param {string} cacheDir
 */
export function loadManifest(cacheDir) {
  const manifestPath = path.join(cacheDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return {
      v: SHARD_FORMAT_VERSION,
      contractVersion: CONTRACT_VERSION,
      engineVersion: ENGINE_VERSION,
      reducerVersion: REDUCER_VERSION,
      qualityRulesVersion: QUALITY_RULES_VERSION,
      scope: 'partial',
      corpusDigest: null,
      quarantinedSeries: [],
      entries: {}
    };
  }
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    parsed.v !== SHARD_FORMAT_VERSION ||
    parsed.contractVersion !== CONTRACT_VERSION ||
    parsed.reducerVersion !== REDUCER_VERSION ||
    parsed.qualityRulesVersion !== QUALITY_RULES_VERSION
  ) {
    // Version mismatch invalidates stale cached shards (§9)
    return {
      v: SHARD_FORMAT_VERSION,
      contractVersion: CONTRACT_VERSION,
      engineVersion: ENGINE_VERSION,
      reducerVersion: REDUCER_VERSION,
      qualityRulesVersion: QUALITY_RULES_VERSION,
      scope: 'partial',
      corpusDigest: null,
      quarantinedSeries: [],
      entries: {}
    };
  }
  if (!Array.isArray(parsed.quarantinedSeries)) parsed.quarantinedSeries = [];
  return parsed;
}

/**
 * Remove a stale or quarantined series entry from manifest and delete its cached shard file.
 * @param {string} cacheDir
 * @param {ReturnType<typeof loadManifest>} manifest
 * @param {string} seriesId
 */
export function removeManifestEntry(cacheDir, manifest, seriesId) {
  if (manifest?.entries && Object.prototype.hasOwnProperty.call(manifest.entries, seriesId)) {
    delete manifest.entries[seriesId];
  }
  const shardPath = path.join(cacheDir, 'shards', `${seriesId}.hstep.zst`);
  try {
    if (fs.existsSync(shardPath)) {
      fs.unlinkSync(shardPath);
    }
  } catch {
    // ignore unlink error
  }
}

/**
 * Atomically persist the cache manifest (write temp -> rename).
 * @param {string} cacheDir
 * @param {ReturnType<typeof loadManifest>} manifest
 */
export function saveManifest(cacheDir, manifest) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const orderedIds = Object.keys(manifest.entries).sort();
  manifest.corpusDigest = computeCorpusDigest({
    v: SHARD_FORMAT_VERSION,
    contractVersion: CONTRACT_VERSION,
    reducerVersion: REDUCER_VERSION,
    qualityRulesVersion: QUALITY_RULES_VERSION,
    inputs: orderedIds.map((id) => ({
      seriesId: id,
      inputSha256: manifest.entries[id].inputSha256,
      supplementSha256: manifest.entries[id].supplementSha256,
      metadataSha256: manifest.entries[id].metadataSha256 ?? null
    }))
  });
  const manifestPath = path.join(cacheDir, MANIFEST_FILENAME);
  const tmpPath = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmpPath, manifestPath);
  return manifest;
}

/**
 * Check whether an existing cached shard matches the input hashes and checksum.
 * @param {string} cacheDir
 * @param {ReturnType<typeof loadManifest>} manifest
 * @param {string} seriesId
 * @param {string} inputSha256
 * @param {string | null} supplementSha256
 * @param {string | null} [metadataSha256]
 */
export function isShardFresh(cacheDir, manifest, seriesId, inputSha256, supplementSha256, metadataSha256 = null) {
  const entry = manifest.entries[seriesId];
  if (!entry) return false;
  if (entry.inputSha256 !== inputSha256) return false;
  if ((entry.supplementSha256 ?? null) !== (supplementSha256 ?? null)) return false;
  if (metadataSha256 !== null && (entry.metadataSha256 ?? null) !== metadataSha256) return false;
  const shardPath = path.join(cacheDir, 'shards', `${seriesId}.hstep.zst`);
  return fs.existsSync(shardPath);
}

/**
 * Compress and atomically write a compact series shard to the external cache.
 * Enforces the disk budget floor and cache cap before writing (§9).
 *
 * @param {string} cacheDir
 * @param {ReturnType<typeof loadManifest>} manifest
 * @param {string} seriesId
 * @param {any} compactPayload
 * @param {{ inputSha256: string, supplementSha256: string | null }} meta
 */
export function writeCompactShard(cacheDir, manifest, seriesId, compactPayload, meta) {
  const budget = checkDiskBudget(cacheDir);
  if (!budget.ok) {
    const err = new Error(`Disk budget exceeded (free ${budget.freeMiB} MiB, cache ${budget.usedCacheMiB} MiB)`);
    err.code = 'BUDGET';
    throw err;
  }

  const shardsDir = path.join(cacheDir, 'shards');
  fs.mkdirSync(shardsDir, { recursive: true });

  const jsonBuf = Buffer.from(JSON.stringify(compactPayload), 'utf8');
  const compressed = zlib.zstdCompressSync(jsonBuf);
  const shardSha256 = crypto.createHash('sha256').update(compressed).digest('hex');

  const shardPath = path.join(shardsDir, `${seriesId}.hstep.zst`);
  const tmpPath = `${shardPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, compressed);
  fs.renameSync(tmpPath, shardPath);

  const validGames = compactPayload.sessions.reduce(
    (acc, s) => acc + (s.valid ? s.games.length : 0),
    0
  );
  const retainedRounds = compactPayload.sessions.reduce(
    (acc, s) => acc + (s.valid ? s.games.reduce((ga, g) => ga + g.rounds.length, 0) : 0),
    0
  );

  manifest.entries[seriesId] = {
    seriesId,
    inputSha256: meta.inputSha256,
    supplementSha256: meta.supplementSha256 ?? null,
    metadataSha256: meta.metadataSha256 ?? null,
    shardSha256,
    compressedBytes: compressed.length,
    validGames,
    retainedRounds,
    updatedAt: new Date().toISOString()
  };

  return manifest.entries[seriesId];
}

/**
 * Read and verify a compact zstd shard from external cache.
 * @param {string} cacheDir
 * @param {ReturnType<typeof loadManifest>} manifest
 * @param {string} seriesId
 */
export function readCompactShard(cacheDir, manifest, seriesId) {
  const entry = manifest.entries[seriesId];
  if (!entry) return null;
  const shardPath = path.join(cacheDir, 'shards', `${seriesId}.hstep.zst`);
  if (!fs.existsSync(shardPath)) return null;
  const compressed = fs.readFileSync(shardPath);
  const actualSha = crypto.createHash('sha256').update(compressed).digest('hex');
  if (entry.shardSha256 && actualSha !== entry.shardSha256) {
    const err = new Error('Shard checksum mismatch');
    err.code = 'CORRUPT';
    throw err;
  }
  const raw = zlib.zstdDecompressSync(compressed);
  return JSON.parse(raw.toString('utf8'));
}

/**
 * Bounded in-memory LRU cache for replay payloads (default max 16 rounds / ~16 MiB).
 */
export class BoundedLru {
  constructor(maxEntries = 16) {
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  clear() {
    this.map.clear();
  }

  get size() {
    return this.map.size;
  }
}
