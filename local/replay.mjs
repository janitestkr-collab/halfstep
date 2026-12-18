// Cold/cached replay extractor producing validated JSON v1 Replay payloads (§7.3, §8.2, §9).

import {
  CONTRACT_VERSION,
  cmToMm,
  compareCodeUnits,
  decodeRoundKey
} from '../contracts/canonical.mjs';
import { validateReplay } from '../contracts/validate.mjs';
import { ALLOWED_STARTER_PATTERNS, resolveStarterChild } from './paths.mjs';
import { loadSeriesSupplement, streamZstdJsonl } from './stream.mjs';
import { SeriesReducer } from './reducer.mjs';
import { buildPossessionIntervals } from '../engine/possession.mjs';

/**
 * Convert an internal reduced round into a canonical JSON v1 Round object (§8.2).
 * Sorts samples by (ms, ordinal, player) and converts cm -> mm after geometric decisions.
 *
 * @param {any} r
 * @param {{ zoneLookup?: (cast: any) => any }} [opts]
 */
export function toCanonicalRound(r, opts = {}) {
  const bMin = r.bounds?.min ?? { x: 0, y: 0 };
  const bMax = r.bounds?.max ?? { x: 10000, y: 10000 };
  const bounds = [
    [cmToMm(bMin.x), cmToMm(bMin.y)],
    [cmToMm(bMax.x), cmToMm(bMax.y)]
  ];

  const actorAgentById = new Map();
  const actors = (r.actors ?? []).map((a) => {
    actorAgentById.set(a.id, a.agent);
    return {
      id: String(a.id),
      team: String(a.team),
      agent: String(a.agent),
      side: a.side === 'attacker' ? 'attacker' : 'defender',
      prepCredits: a.prepCredits ?? null,
      barrierCredits: a.barrierCredits ?? null,
      loadout: a.loadout ?? null,
      items: Array.isArray(a.items) ? a.items.slice() : null
    };
  });

  const casts = (r.casts ?? []).map((c) => {
    const zone = opts.zoneLookup
      ? opts.zoneLookup(c)
      : {
          model: null,
          center: null,
          r95Mm: null,
          rmseMm: null,
          nFit: 0,
          nCal: 0,
          nTest: 0,
          level: 'origin',
          reason: null
        };
    return {
      ref: {
        round: r.key,
        subject: c.actorId || null,
        event: c.eventId || null,
        ms: Math.trunc(c.tMs),
        ordinal: c.ordinal
      },
      agent: actorAgentById.get(c.actorId) ?? 'unknown',
      ability: c.ability ?? null,
      slot: null,
      phase: c.phase === 'prep' || c.phase === 'live' || c.phase === 'postplant' || c.phase === 'ended' ? c.phase : 'live',
      pose: c.quality?.pose ?? {
        xy: null,
        zMm: null,
        viewPpm: null,
        velocityMmS: null,
        hz: null,
        q: 'unmatched'
      },
      zone
    };
  });

  // Build possession spans for tracked weapons
  const trackedWeapons = ['operator', 'odin', 'outlaw', 'marshal'];
  const spans = [];
  for (const w of trackedWeapons) {
    const built = buildPossessionIntervals(r, w);
    for (const iv of built.intervals) {
      spans.push({
        player: iv.playerId,
        agent: actorAgentById.get(iv.playerId) ?? 'unknown',
        weapon: w,
        start: Math.trunc(iv.startMs),
        end: Math.trunc(iv.endMs),
        basis: iv.basis,
        from: iv.from ?? null
      });
    }
  }

  // Samples sorted by (ms, ordinal, player), flagging gaps > 2000 ms per player (§7.3)
  const rawSamples = [];
  for (const snap of r.snapshots ?? []) {
    const ms = Math.trunc(snap.tMs);
    for (const p of snap.players ?? []) {
      rawSamples.push({
        ms,
        ordinal: snap.ordinal,
        player: String(p.id),
        xy: p.x !== null && p.y !== null ? [cmToMm(p.x), cmToMm(p.y)] : null,
        alive: typeof p.alive === 'boolean' ? p.alive : null,
        gap: false
      });
    }
  }
  rawSamples.sort((a, b) => {
    if (a.ms !== b.ms) return a.ms - b.ms;
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    return compareCodeUnits(a.player, b.player);
  });

  const lastMsByPlayer = new Map();
  for (const s of rawSamples) {
    const prev = lastMsByPlayer.get(s.player);
    if (prev !== undefined && s.ms - prev > 2000) {
      s.gap = true;
    }
    lastMsByPlayer.set(s.player, s.ms);
  }

  // Beats: combine structural beats, damages, kills
  const beats = [];
  for (const b of r.beats ?? []) {
    beats.push({
      ref: {
        round: r.key,
        subject: b.subject ?? null,
        event: b.eventId ?? null,
        ms: Math.trunc(b.tMs),
        ordinal: b.ordinal
      },
      type: b.type,
      target: b.target ?? null,
      source: b.source ?? null,
      xy: b.xy ? [cmToMm(b.xy.x), cmToMm(b.xy.y)] : null,
      victim: b.victim ? [cmToMm(b.victim.x), cmToMm(b.victim.y)] : null,
      phase: b.phase
    });
  }
  for (const d of r.damages ?? []) {
    beats.push({
      ref: {
        round: r.key,
        subject: d.actorId || null,
        event: d.eventId || null,
        ms: Math.trunc(d.tMs),
        ordinal: d.ordinal
      },
      type: 'damage',
      target: d.targetId || null,
      source: d.source ?? null,
      xy: d.actorPos ? [cmToMm(d.actorPos.x), cmToMm(d.actorPos.y)] : null,
      victim: d.targetPos ? [cmToMm(d.targetPos.x), cmToMm(d.targetPos.y)] : null,
      phase: d.phase
    });
  }
  for (const k of r.kills ?? []) {
    beats.push({
      ref: {
        round: r.key,
        subject: k.actorId || null,
        event: k.eventId || null,
        ms: Math.trunc(k.tMs),
        ordinal: k.ordinal
      },
      type: 'kill',
      target: k.targetId || null,
      source: k.weapons?.[0] ?? null,
      xy: k.actorPos ? [cmToMm(k.actorPos.x), cmToMm(k.actorPos.y)] : null,
      victim: k.targetPos ? [cmToMm(k.targetPos.x), cmToMm(k.targetPos.y)] : null,
      phase: k.phase
    });
  }
  beats.sort((a, b) => (a.ref.ms !== b.ref.ms ? a.ref.ms - b.ref.ms : a.ref.ordinal - b.ref.ordinal));

  return {
    key: r.key,
    series: String(r.seriesId),
    session: r.session,
    game: String(r.gameId),
    segment: String(r.segmentId),
    attempt: r.attempt,
    number: r.number,
    map: String(r.map || 'unknown'),
    patch: String(r.patch || 'unknown'),
    bounds,
    start: Math.trunc(r.startMs),
    end: Math.trunc(r.endMs),
    winner: r.winnerTeamId ? String(r.winnerTeamId) : null,
    actors,
    casts,
    spans,
    samples: rawSamples,
    beats,
    flags: Array.isArray(r.flags) ? r.flags.slice() : []
  };
}

/**
 * Cold-stream the compressed series file for one authorized round key and return
 * a validated JSON v1 `Replay` envelope (§7.3, §8.2, §9).
 *
 * @param {{
 *   dataDir: string,
 *   indexes: any,
 *   roundKey: string,
 *   corpus: string,
 *   digest: string,
 *   revision: number,
 *   lru?: { get: (k: string) => any, set: (k: string, v: any) => void } | null,
 *   signal?: AbortSignal
 * }} opts
 */
export async function extractLocalReplay(opts) {
  const { dataDir, indexes, roundKey, corpus, digest, revision, lru, signal } = opts;
  const cacheKey = `${corpus}:${roundKey}`;
  const cachedRound = lru?.get(cacheKey);
  if (cachedRound) {
    const payload = {
      v: CONTRACT_VERSION,
      mode: 'local',
      corpus,
      digest,
      revision,
      round: cachedRound
    };
    const check = validateReplay(payload);
    if (!check.ok) {
      const err = new Error(`Replay validation failed: ${check.errors.join('; ')}`);
      err.code = 'CORRUPT';
      throw err;
    }
    return payload;
  }

  const [title, seriesId, session, gameId, segmentId, attempt] = decodeRoundKey(roundKey);
  if (title !== 'val') {
    const err = new Error('Unsupported title in round key');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }

  const seriesMeta = indexes.seriesById.get(seriesId);
  if (!seriesMeta) {
    const err = new Error('Requested series not found');
    err.code = 'NO_DATA';
    throw err;
  }

  const eventsPath = resolveStarterChild(dataDir, seriesMeta.file, ALLOWED_STARTER_PATTERNS.valEvents);
  const suppPath = seriesMeta.abilitySupplement
    ? resolveStarterChild(dataDir, seriesMeta.abilitySupplement, ALLOWED_STARTER_PATTERNS.valSupplement, {
        mustExist: false
      })
    : null;
  const supplement = await loadSeriesSupplement(suppPath, { signal });
  const whitelist = new Set(seriesMeta.validGames.map((g) => g.gameId));
  const reducer = new SeriesReducer({
    seriesId,
    eventName: seriesMeta.event,
    scheduledStart: seriesMeta.scheduledStart,
    supplement,
    validGameWhitelist: whitelist
  });

  await streamZstdJsonl(
    eventsPath,
    (env, meta) => {
      reducer.processEnvelope(env, meta.rawLine);
    },
    { signal, computeHash: false }
  );

  const reduced = reducer.finish();
  let targetRound = null;
  let targetGameSpatialDisabled = false;
  for (const sess of reduced.sessions) {
    if (sess.session !== session || !sess.valid) continue;
    for (const g of sess.games) {
      if (g.gameId !== gameId) continue;
      for (const r of g.rounds) {
        if (r.key === roundKey && r.segmentId === segmentId && r.attempt === attempt) {
          targetRound = r;
          targetGameSpatialDisabled = Boolean(g.boundsGate?.spatialDisabled || r.spatialDisabled);
          break;
        }
      }
    }
  }

  if (!targetRound) {
    const err = new Error('Requested round not found in valid committed session');
    err.code = 'NO_DATA';
    throw err;
  }
  if (targetGameSpatialDisabled) {
    const err = new Error('Spatial replay disabled for game exceeding 2% out-of-bounds threshold');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }

  const canonicalRound = toCanonicalRound(targetRound);
  lru?.set(cacheKey, canonicalRound);

  const payload = {
    v: CONTRACT_VERSION,
    mode: 'local',
    corpus,
    digest,
    revision,
    round: canonicalRound
  };
  const check = validateReplay(payload);
  if (!check.ok) {
    const err = new Error(`Replay validation failed: ${check.errors.join('; ')}`);
    err.code = 'CORRUPT';
    throw err;
  }
  return payload;
}
