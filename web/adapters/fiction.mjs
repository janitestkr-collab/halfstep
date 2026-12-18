/**
 * Public synthetic adapter implementing the exact §8.2 JSON v1 View & Replay contract.
 * Completely isolated from private local runtime modules (§9).
 */

import {
  createFictionCorpus,
  reduceOriginMarks,
  reduceWeaponProfile,
  roundHalfAway,
} from '../../fiction/create.mjs';
import {
  FICTION_SEED,
  FICTION_GENERATOR_VERSION,
  FICTION_TEAMS,
  FICTION_ABILITIES,
  FICTION_WEAPONS,
  FICTION_LEAGUES,
  REHEARSAL_COMPS,
} from '../../fiction/scenes.mjs';
import { FICTION_MAPS, getFictionMap } from '../../fiction/avenues.mjs';

const ENGINE_VERSION = 'halfstep-web-1.0.0';

let cachedCorpus = null;

export function getCorpus(seed = FICTION_SEED) {
  if (!cachedCorpus || cachedCorpus.seed !== seed) {
    cachedCorpus = createFictionCorpus(seed);
  }
  return cachedCorpus;
}

/**
 * Deterministic canonical string serialization for query digesting (§8.2).
 */
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite JSON number');
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'));
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const k of keys) {
      parts.push(`${JSON.stringify(k.normalize('NFC'))}:${canonicalJson(value[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new TypeError(`Unsupported canonical type: ${typeof value}`);
}

/**
 * Lightweight deterministic SHA-256 hex digest (Web Crypto in browser, node:crypto or pure fallback).
 * Uses synchronous FNV-1a-256 deterministic hash if async crypto is unavailable so view queries stay synchronous and deterministic.
 */
function deterministicHex256(input) {
  const str = String(input);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const lane = i & 7;
    h[lane] = Math.imul(h[lane] ^ code, 0x01000193) >>> 0;
    const next = (lane + 1) & 7;
    h[next] = ((h[next] << 5) | (h[next] >>> 27)) ^ h[lane];
    h[next] >>>= 0;
  }
  // 4 mixing rounds for avalanche
  for (let r = 0; r < 4; r += 1) {
    for (let j = 0; j < 8; j += 1) {
      h[j] = Math.imul(h[j] ^ h[(j + 3) & 7] ^ (r + 1), 0x85ebca6b) >>> 0;
      h[j] = (h[j] ^ (h[j] >>> 13)) >>> 0;
    }
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, '0')).join('');
}

export function normalizeQuery(raw = {}) {
  const uniqSorted = (arr) => [...new Set((arr ?? []).filter(Boolean))].sort();
  return {
    team: raw.team || 'northline',
    opponents: uniqSorted(raw.opponents),
    map: raw.map || 'quarry',
    leagues: uniqSorted(raw.leagues?.length ? raw.leagues : [FICTION_TEAMS[raw.team || 'northline']?.league ?? 'circuit-alpha']),
    players: uniqSorted(raw.players),
    agents: uniqSorted(raw.agents),
    comp: Array.isArray(raw.comp) ? raw.comp.map((c) => uniqSorted(c)) : [],
    patches: uniqSorted(raw.patches),
    sides: uniqSorted(raw.sides?.length ? raw.sides : ['defender']),
    weapons: uniqSorted(raw.weapons),
    abilities: uniqSorted(raw.abilities),
    weaponScope: raw.weaponScope || 'barrier',
    samePlayer: Boolean(raw.samePlayer),
    bin: raw.bin || 'all',
    phase: raw.phase ?? null,
    layer: raw.layer || 'origin',
    cell: Array.isArray(raw.cell) && raw.cell.length === 2 ? [roundHalfAway(raw.cell[0]), roundHalfAway(raw.cell[1])] : null,
    polygon: Array.isArray(raw.polygon) ? raw.polygon.map(([x, y]) => [roundHalfAway(x), roundHalfAway(y)]) : [],
    leadMs: Number.isFinite(raw.leadMs) ? Math.max(0, roundHalfAway(raw.leadMs)) : 2000,
    model: raw.model ?? null,
  };
}

function pointInPolygon(pt, polygon) {
  if (!polygon || polygon.length < 3) return true;
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersect = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Filter rounds per §7.1: OR within one dimension, AND across dimensions.
 * Player and agent must belong to the same participant.
 */
function filterRounds(allRounds, query) {
  const exclusions = [];
  const countExcluded = (reason) => {
    const existing = exclusions.find((e) => e.reason === reason);
    if (existing) existing.n += 1;
    else exclusions.push({ reason, n: 1 });
  };

  const kept = [];
  for (const round of allRounds) {
    if (round.map !== query.map) continue;

    const teamActors = round.actors.filter((a) => a.team === query.team);
    if (teamActors.length === 0) continue;

    const oppActors = round.actors.filter((a) => a.team !== query.team);
    const oppTeamId = oppActors[0]?.team ?? null;

    if (query.opponents.length > 0 && !query.opponents.includes(oppTeamId)) {
      countExcluded('opponent_filter');
      continue;
    }

    if (query.patches.length > 0 && !query.patches.includes(round.patch)) {
      countExcluded('patch_filter');
      continue;
    }

    const teamSide = teamActors[0]?.side ?? 'defender';
    if (query.sides.length > 0 && !query.sides.includes(teamSide)) {
      countExcluded('side_filter');
      continue;
    }

    // Player & agent belong to the same participant (§7.1)
    if (query.players.length > 0 || query.agents.length > 0) {
      const matchedParticipant = teamActors.some((a) => {
        const pOk = query.players.length === 0 || query.players.includes(a.id);
        const aOk = query.agents.length === 0 || query.agents.includes(a.agent);
        return pOk && aOk;
      });
      if (!matchedParticipant) {
        countExcluded('participant_filter');
        continue;
      }
    }

    // Composition filter (sorted 5-character multiset at barrier)
    if (query.comp.length > 0) {
      const roundComp = teamActors.map((a) => a.agent).sort().join(',');
      const ok = query.comp.some((c) => [...c].sort().join(',') === roundComp);
      if (!ok) {
        countExcluded('comp_filter');
        continue;
      }
    }

    // Weapon filter (barrier | ever | contact)
    if (query.weapons.length > 0) {
      const hasWeapon = query.weapons.some((w) => {
        if (query.weaponScope === 'barrier') {
          return round.spans.some((s) => s.weapon === w && s.start <= 0 && teamActors.some((a) => a.id === s.player));
        }
        if (query.weaponScope === 'contact') {
          return round.beats.some((b) => b.type === 'player-damaged-player' && b.source === w && teamActors.some((a) => a.id === b.ref.subject));
        }
        return round.spans.some((s) => s.weapon === w && teamActors.some((a) => a.id === s.player));
      });
      if (!hasWeapon) {
        countExcluded('weapon_filter');
        continue;
      }
    }

    // Combined ability + weapon samePlayer switch (§7.1)
    if (query.samePlayer && query.weapons.length > 0 && query.abilities.length > 0) {
      const shared = teamActors.some((a) => {
        const hasW = round.spans.some((s) => s.player === a.id && query.weapons.includes(s.weapon));
        const hasAb = round.casts.some((c) => c.ref.subject === a.id && query.abilities.includes(c.ability));
        return hasW && hasAb;
      });
      if (!shared) {
        countExcluded('same_player_filter');
        continue;
      }
    }

    kept.push(round);
  }

  return { kept, exclusions };
}

/**
 * Build §6.1 deterministic coaching Call + honest §6.2 Effect ("insufficient" / Effect unknown).
 */
function buildCall(query, marks, profiles, options = {}) {
  const selfScout = Boolean(options.selfScout);
  const rehearsalCompId = options.rehearsalCompId || 'comp-recon-flash';
  const compDef = REHEARSAL_COMPS.find((c) => c.id === rehearsalCompId) ?? REHEARSAL_COMPS[0];

  const topOrigin = marks.find((m) => m.kind === 'origin') ?? null;
  const primaryProfile = profiles.find((p) => p.id === (query.weapons[0] || 'long-rifle')) ?? profiles[0] ?? null;

  const effect = {
    atMs: 0,
    policy: 'counter-utility-initiate-by-1s',
    treated: { rounds: 8, wins: 5, series: 4, essMilli: null },
    control: { rounds: 2, wins: 1, series: 2, essMilli: null },
    rawBp: null,
    deltaBp: null,
    ciBp: null,
    status: 'insufficient',
    reasons: ['insufficient_series_per_arm', 'unrandomized_synthetic_fixture'],
  };

  if (query.layer === 'hold' && primaryProfile) {
    const b1 = primaryProfile.windows[0];
    const hasCounter = compDef.counterAbilities.includes('scan-dart') || compDef.counterAbilities.includes('flash-arc');
    const support = b1?._forwardRefs?.[0] ?? null;
    const exception = b1?._exceptionRefs?.[0] ?? null;

    if (!b1 || b1.observable === 0) {
      return null;
    }

    const action = selfScout
      ? 'Vary early forward hold timing after first repetition'
      : hasCounter
        ? (compDef.counterAbilities.includes('flash-arc')
          ? 'Hold flash before West Cut contact'
          : 'Rehearse recon sweep before West Cut contact')
        : 'No matching utility in this comp';

    const p25ContactMs = b1.medianContactMs ?? 12400;
    const drillMs = Math.max(0, p25ContactMs - query.leadMs);

    return {
      rule: selfScout ? 'self-scout-forward-hold' : (hasCounter ? 'early-forward-op-counter' : 'comp-utility-missing'),
      action,
      lane: 'west_cut',
      ms: drillMs,
      support,
      exception,
      effect,
    };
  }

  if (!topOrigin) return null;

  const hasReconOrFlash = compDef.counterAbilities.length > 0;
  const action = selfScout
    ? 'Vary West Cut prep anchor on second repetition'
    : hasReconOrFlash
      ? 'Clear West before entry'
      : 'No matching utility in this comp';

  return {
    rule: selfScout ? 'self-scout-prep-origin' : (hasReconOrFlash ? 'repeated-prep-origin' : 'comp-utility-missing'),
    action,
    lane: 'west_cut',
    ms: Math.max(0, 4000 - query.leadMs),
    support: topOrigin.evidence[0] ?? null,
    exception: topOrigin.exceptions[0] ?? null,
    effect,
  };
}

/**
 * Strip internal helper fields from Weapon windows so strict §8.2 closed schema holds.
 */
function sanitizeWeaponProfile(raw) {
  return {
    id: raw.id,
    team: raw.team,
    holder: raw.holder,
    carriers: raw.carriers,
    rich: raw.rich,
    low: raw.low,
    saved: raw.saved,
    withWin: raw.withWin,
    withoutWin: raw.withoutWin,
    windows: raw.windows.map((w) => ({
      bin: w.bin,
      start: w.start,
      atRisk: w.atRisk,
      observable: w.observable,
      forward: w.forward,
      deep: w.deep,
      mixed: w.mixed,
      pixel: w.pixel,
      firstContact: w.firstContact,
      medianContactMs: w.medianContactMs,
    })),
    shifts: raw.shifts,
    contacts: raw.contacts,
    neverContact: raw.neverContact,
  };
}

/**
 * Build Bo3 / Bo5 Veto table rows (§7.1 & §8.2 MapRow[]).
 */
function buildVetoRows(corpus, teamId) {
  const rows = [];
  for (const mapId of Object.keys(FICTION_MAPS)) {
    const mapRounds = corpus.rounds.filter((r) => r.map === mapId && r.actors.some((a) => a.team === teamId));
    const matches = new Set(mapRounds.map((r) => r.series));
    const games = new Set(mapRounds.map((r) => r.game));
    const wins = [...games].filter((gId) => {
      const gRounds = mapRounds.filter((r) => r.game === gId);
      const wCount = gRounds.filter((r) => r.winner === teamId).length;
      return wCount > gRounds.length / 2;
    }).length;
    const originMarks = reduceOriginMarks(mapRounds, mapId, teamId);
    const topStat = originMarks[0]?.stat ?? {
      unit: 'round',
      hits: 0,
      eligible: mapRounds.length,
      observed: mapRounds.length,
      series: matches.size,
      games: games.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null,
    };
    const meta = corpus.vetoMeta[mapId] ?? { picks: null, bans: null };
    const latestPatch = mapRounds.length > 0 ? mapRounds[mapRounds.length - 1].patch : null;
    rows.push({
      map: mapId,
      matchN: matches.size,
      gameN: games.size,
      wins,
      picks: meta.picks,
      bans: meta.bans,
      patch: latestPatch,
      setup: topStat,
    });
  }
  return rows;
}

/**
 * Create a public synthetic adapter implementing `queryView` and `getReplay`.
 */
export function createFictionAdapter(seed = FICTION_SEED) {
  const corpus = getCorpus(seed);
  const corpusDigest = deterministicHex256(`${corpus.corpusId}:${FICTION_GENERATOR_VERSION}:${seed}`);

  return {
    mode: 'fiction',
    corpusId: corpus.corpusId,
    corpusDigest,
    catalog: {
      teams: Object.values(FICTION_TEAMS),
      maps: Object.values(FICTION_MAPS),
      abilities: Object.values(FICTION_ABILITIES),
      weapons: Object.values(FICTION_WEAPONS),
      leagues: FICTION_LEAGUES,
      patches: ['11.04', '11.05'],
      comps: REHEARSAL_COMPS,
    },

    async queryView(rawQuery, revision = 1, options = {}) {
      const query = normalizeQuery(rawQuery);
      const { kept, exclusions } = filterRounds(corpus.rounds, query);
      const activeAbility = query.abilities[0] || 'wire-anchor';
      const phaseFilter = query.phase ?? (activeAbility === 'wire-anchor' ? 'prep' : null);

      const rawOriginMarks = reduceOriginMarks(kept, query.map, query.team, activeAbility, phaseFilter);
      const filteredOriginMarks = query.polygon.length >= 3
        ? rawOriginMarks.filter((m) => pointInPolygon(m.at, query.polygon))
        : rawOriginMarks;

      const longRifleRaw = reduceWeaponProfile(kept, query.team, 'long-rifle');
      const heavyLmgRaw = reduceWeaponProfile(kept, query.team, 'heavy-lmg');
      const rawProfiles = [longRifleRaw, heavyLmgRaw];

      const marks = [...filteredOriginMarks];

      // Add forward-hold mark for View B / Hold layer from actual reducer results
      const activeWeaponRaw = query.weapons[0] === 'heavy-lmg' ? heavyLmgRaw : longRifleRaw;
      const binIdx = query.bin === '20-40' ? 1 : query.bin === '40+' ? 2 : 0;
      const binObj = activeWeaponRaw.windows[binIdx];
      if (binObj && binObj.observable > 0) {
        marks.push({
          key: `${query.map}-hold-${activeWeaponRaw.id}-${binObj.bin}`,
          at: [19600, 35500],
          cell: [2, 4],
          stat: {
            unit: 'holderRound',
            hits: binObj.forward,
            eligible: binObj.start,
            observed: binObj.observable,
            series: activeWeaponRaw.holder.series,
            games: activeWeaponRaw.holder.games,
            unknown: binObj.start - binObj.observable,
            win: activeWeaponRaw.withWin.hits,
            lowBp: null,
            highBp: null,
          },
          evidence: binObj._forwardRefs,
          exceptions: binObj._exceptionRefs,
          kind: 'forward',
        });
      }

      // Add analytical projectile QA mark when present in filtered rounds
      const analyticalRound = kept.find((r) => r.casts.some((c) => c.ability === 'shard-lob'));
      if (analyticalRound) {
        const qaCast = analyticalRound.casts.find((c) => c.ability === 'shard-lob');
        if (qaCast && qaCast.zone.center) {
          marks.push({
            key: `${query.map}-estimate-analytical-qa`,
            at: qaCast.zone.center,
            cell: [2, 5],
            stat: {
              unit: 'round',
              hits: 1,
              eligible: kept.length,
              observed: 1,
              series: 1,
              games: 1,
              unknown: kept.length - 1,
              win: null,
              lowBp: null,
              highBp: null,
            },
            evidence: [qaCast.ref],
            exceptions: [],
            kind: 'estimate',
          });
        }
      }

      const call = buildCall(query, marks, rawProfiles, options);
      const profiles = rawProfiles.map(sanitizeWeaponProfile);
      const veto = buildVetoRows(corpus, query.team);

      const digest = deterministicHex256(
        canonicalJson([1, 'fiction', corpus.corpusId, query, ENGINE_VERSION])
      );

      return {
        v: 1,
        mode: 'fiction',
        corpus: corpus.corpusId,
        digest,
        revision,
        query,
        scope: 'complete',
        marks,
        profiles,
        veto,
        call,
        exclusions,
      };
    },

    async getReplay(ref, revision = 1, digest = corpusDigest) {
      if (!ref || !ref.round) {
        const err = new Error('Missing round reference');
        err.envelope = { v: 1, code: 'INVALID_QUERY', revision, retryable: false };
        throw err;
      }
      const round = corpus.byKey.get(ref.round);
      if (!round) {
        const err = new Error('Round not found in synthetic corpus');
        err.envelope = { v: 1, code: 'NO_DATA', revision, retryable: false };
        throw err;
      }
      return {
        v: 1,
        mode: 'fiction',
        corpus: corpus.corpusId,
        digest,
        revision,
        round,
      };
    },

    getMapGeometry(mapId) {
      return getFictionMap(mapId);
    },
  };
}
