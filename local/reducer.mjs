// Session-scoped streaming GRID event reducer (§2.3, §3.1, §3.2, §12.2).

import crypto from 'node:crypto';
import { encodeRoundKey } from '../contracts/canonical.mjs';
import { UndoJournal, parseInverseEvent } from './undo.mjs';
import { evaluateCastQuality, evaluateGameBoundsGate, inferGameSampling } from './quality.mjs';

/**
 * Deep clone plain JSON data safely.
 * @param {any} v
 */
function cloneJson(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(cloneJson);
  const out = {};
  for (const k of Object.keys(v)) out[k] = cloneJson(v[k]);
  return out;
}

/**
 * Project raw GRID seriesState onto the compact authoritative fields (§3.1).
 * Strips megabytes of cumulative per-round damage/assist/statePath bloat while
 * preserving exact present keys, explicit nulls, games (including empty []), validity,
 * map bounds, player inventories/positions, and segment outcomes.
 * @param {any} raw
 */
export function projectSeriesState(raw) {
  if (raw === null || typeof raw !== 'object') return raw;
  const out = {};
  if ('id' in raw) out.id = raw.id;
  if ('valid' in raw) out.valid = raw.valid;
  if ('started' in raw) out.started = raw.started;
  if ('finished' in raw) out.finished = raw.finished;
  if (Array.isArray(raw.games)) {
    out.games = raw.games.map(projectGameState);
  }
  return out;
}

function projectGameState(g) {
  if (!g || typeof g !== 'object') return g;
  const out = {};
  if ('id' in g) out.id = g.id;
  if ('sequenceNumber' in g) out.sequenceNumber = g.sequenceNumber;
  if ('started' in g) out.started = g.started;
  if ('finished' in g) out.finished = g.finished;
  if ('paused' in g) out.paused = g.paused;
  if ('titleVersion' in g) {
    if (g.titleVersion && typeof g.titleVersion === 'object') {
      const tv = {};
      if ('name' in g.titleVersion) tv.name = g.titleVersion.name;
      out.titleVersion = tv;
    } else {
      out.titleVersion = g.titleVersion;
    }
  }
  if ('clock' in g) {
    if (g.clock && typeof g.clock === 'object') {
      const ck = {};
      if ('currentSeconds' in g.clock) ck.currentSeconds = g.clock.currentSeconds;
      out.clock = ck;
    } else {
      out.clock = g.clock;
    }
  }
  if ('map' in g) {
    if (g.map && typeof g.map === 'object') {
      const mo = {};
      if ('id' in g.map) mo.id = g.map.id;
      if ('name' in g.map) mo.name = g.map.name;
      if ('bounds' in g.map) {
        if (g.map.bounds && typeof g.map.bounds === 'object') {
          const bo = {};
          if ('min' in g.map.bounds) {
            bo.min =
              g.map.bounds.min && typeof g.map.bounds.min === 'object'
                ? {
                    ...('x' in g.map.bounds.min ? { x: g.map.bounds.min.x } : {}),
                    ...('y' in g.map.bounds.min ? { y: g.map.bounds.min.y } : {})
                  }
                : g.map.bounds.min;
          }
          if ('max' in g.map.bounds) {
            bo.max =
              g.map.bounds.max && typeof g.map.bounds.max === 'object'
                ? {
                    ...('x' in g.map.bounds.max ? { x: g.map.bounds.max.x } : {}),
                    ...('y' in g.map.bounds.max ? { y: g.map.bounds.max.y } : {})
                  }
                : g.map.bounds.max;
          }
          mo.bounds = bo;
        } else {
          mo.bounds = g.map.bounds;
        }
      }
      out.map = mo;
    } else {
      out.map = g.map;
    }
  }
  if (Array.isArray(g.teams)) {
    out.teams = g.teams.map((t) => {
      const to = {};
      if ('id' in t) to.id = t.id;
      if ('name' in t) to.name = t.name;
      if ('side' in t) to.side = t.side;
      if ('score' in t) to.score = t.score;
      if ('won' in t) to.won = t.won;
      if (Array.isArray(t.players)) {
        to.players = t.players.map((p) => {
          const po = {};
          if ('id' in p) po.id = p.id;
          if ('character' in p) {
            if (p.character && typeof p.character === 'object') {
              const ch = {};
              if ('id' in p.character) ch.id = p.character.id;
              if ('name' in p.character) ch.name = p.character.name;
              po.character = ch;
            } else {
              po.character = p.character;
            }
          }
          if ('money' in p) po.money = p.money;
          if ('loadoutValue' in p) po.loadoutValue = p.loadoutValue;
          if ('alive' in p) po.alive = p.alive;
          if ('position' in p) {
            if (p.position && typeof p.position === 'object') {
              const pos = {};
              if ('x' in p.position) pos.x = p.position.x;
              if ('y' in p.position) pos.y = p.position.y;
              po.position = pos;
            } else {
              po.position = p.position;
            }
          }
          if ('inventory' in p) {
            if (p.inventory && typeof p.inventory === 'object') {
              const inv = {};
              if ('items' in p.inventory) {
                inv.items = Array.isArray(p.inventory.items)
                  ? p.inventory.items.map((it) => {
                      const io = {};
                      if ('id' in it) io.id = it.id;
                      if ('name' in it) io.name = it.name;
                      if ('quantity' in it) io.quantity = it.quantity;
                      return io;
                    })
                  : p.inventory.items;
              }
              po.inventory = inv;
            } else {
              po.inventory = p.inventory;
            }
          }
          return po;
        });
      }
      return to;
    });
  }
  if (Array.isArray(g.segments)) {
    out.segments = g.segments.map((sg) => {
      const so = {};
      if ('id' in sg) so.id = sg.id;
      if ('type' in sg) so.type = sg.type;
      if ('sequenceNumber' in sg) so.sequenceNumber = sg.sequenceNumber;
      if ('started' in sg) so.started = sg.started;
      if ('finished' in sg) so.finished = sg.finished;
      if (Array.isArray(sg.teams)) {
        so.teams = sg.teams.map((st) => {
          const sto = {};
          if ('id' in st) sto.id = st.id;
          if ('side' in st) sto.side = st.side;
          if ('won' in st) sto.won = st.won;
          if ('winType' in st) sto.winType = st.winType;
          return sto;
        });
      }
      return so;
    });
  }
  return out;
}

/**
 * Recursive partial state merge (§3.1):
 * - Preserves absent keys and siblings
 * - Keeps explicit `null` distinct from missing
 * - Merges arrays of objects carrying scoped `id` by matching `id`, preserving siblings!
 * - Never deletes untouched inventory items when a partial update omits them!
 *
 * @param {any} base
 * @param {any} patch
 * @returns {any}
 */
export function mergeSeriesState(base, patch) {
  if (patch === undefined) return base;
  if (patch === null || typeof patch !== 'object') return patch;
  if (Array.isArray(patch)) {
    if (!Array.isArray(base)) return cloneJson(patch);
    const hasScopedIds = patch.every((el) => el && typeof el === 'object' && typeof el.id === 'string');
    const baseHasIds = base.every((el) => el && typeof el === 'object' && typeof el.id === 'string');
    if (hasScopedIds && baseHasIds) {
      const merged = base.slice();
      const indexById = new Map();
      for (let i = 0; i < merged.length; i++) indexById.set(merged[i].id, i);
      for (const item of patch) {
        const idx = indexById.get(item.id);
        if (idx !== undefined) {
          merged[idx] = mergeSeriesState(merged[idx], item);
        } else {
          indexById.set(item.id, merged.length);
          merged.push(cloneJson(item));
        }
      }
      return merged;
    }
    return cloneJson(patch);
  }
  const out = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
  for (const k of Object.keys(patch)) {
    const val = patch[k];
    if (val === undefined) continue;
    if (val === null) {
      out[k] = null; // keep explicit null distinct from missing
    } else if (typeof val === 'object') {
      out[k] = mergeSeriesState(out[k], val);
    } else {
      out[k] = val;
    }
  }
  return out;
}

/**
 * Extract active weapon/item IDs (quantity > 0) from a GRID player inventory object.
 * Returns null if inventory is missing/unknown.
 * @param {any} player
 * @returns {string[] | null}
 */
export function extractInventoryItemIds(player) {
  const items = player?.inventory?.items;
  if (!Array.isArray(items)) return null;
  const ids = [];
  for (const it of items) {
    if (!it || typeof it.id !== 'string') continue;
    const qty = typeof it.quantity === 'number' ? it.quantity : 1;
    if (qty > 0) ids.push(it.id);
  }
  return ids;
}

/**
 * Resolve a player's current inventory map (itemId -> qty) from authoritative state.
 * @param {any} gameState
 * @param {string} playerId
 */
function findGamePlayer(gameState, playerId) {
  if (!gameState || !Array.isArray(gameState.teams)) return null;
  for (const team of gameState.teams) {
    if (!Array.isArray(team.players)) continue;
    for (const p of team.players) {
      if (String(p.id) === String(playerId)) return { team, player: p };
    }
  }
  return null;
}

/**
 * Apply delta tombstone drop or pickup reconciliation against authoritative player inventory (§3.1).
 * Recognizes `player-dropped-item` with empty `statePath` and absent `quantity` as a tombstone
 * without deleting untouched sibling items.
 * @param {any} gameState
 * @param {string} playerId
 * @param {string} itemId
 * @param {'drop' | 'pickup'} kind
 * @param {any} [restoreItem]
 */
function applyInventoryTransition(gameState, playerId, itemId, kind, restoreItem = null) {
  const found = findGamePlayer(gameState, playerId);
  if (!found) return { applied: false, prevItem: null };
  const p = found.player;
  if (!p.inventory || !Array.isArray(p.inventory.items)) {
    p.inventory = { items: [] };
  }
  const items = p.inventory.items;
  const idx = items.findIndex((it) => it && String(it.id) === String(itemId));
  if (kind === 'drop') {
    if (idx >= 0) {
      const prevItem = cloneJson(items[idx]);
      const curQty = typeof items[idx].quantity === 'number' ? items[idx].quantity : 1;
      if (curQty <= 1) {
        items.splice(idx, 1);
      } else {
        items[idx] = { ...items[idx], quantity: curQty - 1 };
      }
      return { applied: true, prevItem };
    }
    return { applied: false, prevItem: null };
  }
  // pickup
  if (idx >= 0) {
    const prevItem = cloneJson(items[idx]);
    const curQty = typeof items[idx].quantity === 'number' ? items[idx].quantity : 0;
    items[idx] = { ...items[idx], quantity: curQty + 1 };
    return { applied: true, prevItem };
  }
  const inserted = restoreItem
    ? { ...cloneJson(restoreItem), id: String(itemId), quantity: 1 }
    : { id: String(itemId), name: String(itemId), quantity: 1, equipped: 1, stashed: 0 };
  items.push(inserted);
  return { applied: true, prevItem: null };
}

/**
 * Extract a snapshot of all 10 players' XY positions and alive status if complete.
 * @param {any} gameState
 */
function extractTenPlayerSnapshot(gameState) {
  if (!gameState || !Array.isArray(gameState.teams)) return null;
  const players = [];
  for (const team of gameState.teams) {
    if (!Array.isArray(team.players)) continue;
    for (const p of team.players) {
      players.push({
        id: String(p.id),
        teamId: String(team.id),
        side: team.side ? String(team.side).toLowerCase() : null,
        agent: p.character?.id ? String(p.character.id) : p.character?.name ? String(p.character.name).toLowerCase() : null,
        x: typeof p.position?.x === 'number' && Number.isFinite(p.position.x) ? p.position.x : null,
        y: typeof p.position?.y === 'number' && Number.isFinite(p.position.y) ? p.position.y : null,
        alive: typeof p.alive === 'boolean' ? p.alive : null,
        money: typeof p.money === 'number' && Number.isFinite(p.money) ? p.money : null,
        loadoutValue: typeof p.loadoutValue === 'number' && Number.isFinite(p.loadoutValue) ? p.loadoutValue : null,
        items: extractInventoryItemIds(p)
      });
    }
  }
  return players.length === 10 ? players : null;
}

/**
 * Resolve the active game ID from an event or authoritative series state.
 * @param {any} ev
 * @param {any} seriesState
 * @param {string | null} activeGameId
 */
function resolveEventGameId(ev, seriesState, activeGameId) {
  const fromEvSeries = ev?.seriesState?.games?.[0]?.id;
  if (ev?.seriesState?.games?.length === 1 && fromEvSeries) return String(fromEvSeries);
  if (ev?.actor?.type === 'game' && ev?.actor?.id) return String(ev.actor.id);
  if (ev?.target?.type === 'game' && ev?.target?.id) return String(ev.target.id);
  if (ev?.actor?.state?.game?.id) return String(ev.actor.state.game.id);
  if (activeGameId) return activeGameId;
  const games = seriesState?.games;
  if (Array.isArray(games) && games.length > 0) {
    const active = games.find((g) => g.started && !g.finished) ?? games[games.length - 1];
    if (active?.id) return String(active.id);
  }
  return null;
}

/**
 * Session-scoped reducer for a single series stream (may contain 1 or more feed sessions).
 */
export class SeriesReducer {
  /**
   * @param {{
   *   seriesId: string,
   *   title?: string,
   *   eventName?: string,
   *   scheduledStart?: string | null,
   *   supplement?: any | null,
   *   validGameWhitelist?: Set<string> | null,
   *   strictSpanCap?: boolean
   * }} opts
   */
  constructor(opts) {
    this.seriesId = String(opts.seriesId);
    this.title = String(opts.title ?? 'val');
    this.eventName = String(opts.eventName ?? '');
    this.scheduledStart = opts.scheduledStart ?? null;
    this.supplement = opts.supplement ?? null;
    this.validGameWhitelist = opts.validGameWhitelist ?? null;
    this.strictSpanCap = opts.strictSpanCap ?? false;

    this.sessionCount = 0;
    /** @type {any[]} */
    this.completedSessions = [];
    this.current = null;
    this.exclusions = Object.create(null);
  }

  addExclusion(reason, count = 1) {
    this.exclusions[reason] = (this.exclusions[reason] ?? 0) + count;
  }

  startNewSession(startSeq) {
    if (this.current && !this.current.closed) {
      this.finalizeSession('implicit_eof_before_next_start');
    }
    this.sessionCount++;
    const sessionNum = this.sessionCount;
    this.current = {
      session: sessionNum,
      closed: false,
      startSeq,
      lastSeq: 0,
      lastUtcMs: null,
      ordinal: 0,
      envelopes: 0,
      events: 0,
      fullFlags: 0,
      timestampReversals: 0,
      duplicateEnvelopes: 0,
      sequenceGaps: 0,
      seenEnvelopeDigests: new Map(), // seq -> raw string or id
      seriesState: null,
      lastFullSeriesState: null, // preserved across state-less feed markers!
      activeGameId: null,
      games: new Map(), // gameId -> game record
      attemptCounters: new Map(), // `${gameId}:${segmentId}` -> next attempt int
      activeRound: null,
      draftActions: [],
      journal: new UndoJournal(),
      flags: new Set()
    };
    if (startSeq !== 1) {
      this.current.flags.add('session_start_seq_not_1');
      this.addExclusion('session_start_seq_not_1');
    }
  }

  ensureGame(gameId, gameObj = null) {
    const s = this.current;
    let g = s.games.get(gameId);
    if (!g) {
      g = {
        gameId,
        sequenceNumber: gameObj?.sequenceNumber ?? s.games.size + 1,
        map: gameObj?.map?.name ? String(gameObj.map.name).toLowerCase() : null,
        bounds: gameObj?.map?.bounds ? cloneJson(gameObj.map.bounds) : null,
        patch: gameObj?.titleVersion?.name ? String(gameObj.titleVersion.name) : null,
        started: Boolean(gameObj?.started ?? true),
        finished: Boolean(gameObj?.finished ?? false),
        tombstoned: false,
        teams: [],
        rounds: [],
        sampling: inferGameSampling(this.supplement?.spansByGame?.get(gameId) ?? [], {
          eventName: this.eventName
        }),
        flags: new Set()
      };
      s.games.set(gameId, g);
    }
    if (gameObj) {
      if (gameObj.map?.name) g.map = String(gameObj.map.name).toLowerCase();
      if (gameObj.map?.bounds) g.bounds = cloneJson(gameObj.map.bounds);
      if (gameObj.titleVersion?.name) g.patch = String(gameObj.titleVersion.name);
      if (typeof gameObj.sequenceNumber === 'number') g.sequenceNumber = gameObj.sequenceNumber;
      if (typeof gameObj.finished === 'boolean') g.finished = gameObj.finished;
      if (Array.isArray(gameObj.teams) && gameObj.teams.length > 0) {
        g.teams = gameObj.teams.map((t) => ({
          id: String(t.id),
          name: t.name ?? null,
          side: t.side ? String(t.side).toLowerCase() : null,
          score: typeof t.score === 'number' ? t.score : null,
          won: typeof t.won === 'boolean' ? t.won : null
        }));
      }
    }
    return g;
  }

  /**
   * Consume one GRID envelope object.
   * @param {any} env
   * @param {string} [rawLine]
   */
  processEnvelope(env, rawLine = '') {
    if (!env || typeof env !== 'object') return;
    const events = Array.isArray(env.events) ? env.events : [];
    const seq = typeof env.sequenceNumber === 'number' ? env.sequenceNumber : 0;
    const utcStr = String(env.occurredAt ?? '');
    const utcMs = Date.parse(utcStr);

    // Check if envelope begins a new feed session
    const startsFeed = events.some((ev) => ev?.type === 'grid-started-feed');
    if (startsFeed || !this.current) {
      this.startNewSession(seq || 1);
    }

    const s = this.current;

    // Duplicate suppression within session (§3.1)
    if (seq > 0) {
      const sig = rawLine
        ? `${rawLine.length}:${crypto.createHash('sha256').update(rawLine).digest('base64')}`
        : `${env.id ?? ''}:${utcStr}:${events.length}`;
      if (s.seenEnvelopeDigests.has(seq)) {
        const prev = s.seenEnvelopeDigests.get(seq);
        if (prev === sig) {
          s.duplicateEnvelopes++;
          return; // byte-identical duplicate suppressed
        }
        s.flags.add('conflicting_duplicate_sequence');
        this.addExclusion('conflicting_duplicate_sequence');
        if (s.activeRound) s.activeRound.flags.add('conflicting_duplicate_sequence');
        return;
      }
      s.seenEnvelopeDigests.set(seq, sig);
      if (s.lastSeq > 0 && seq > s.lastSeq + 1) {
        s.sequenceGaps += seq - s.lastSeq - 1;
        s.flags.add('sequence_gap');
        if (s.activeRound) s.activeRound.flags.add('sequence_gap');
      }
      s.lastSeq = Math.max(s.lastSeq, seq);
    }

    s.envelopes++;

    // Detect timestamp reversal in feed order without sorting (§3.1)
    let reversedClock = false;
    if (Number.isFinite(utcMs) && s.lastUtcMs !== null && utcMs < s.lastUtcMs) {
      s.timestampReversals++;
      reversedClock = true;
      if (s.activeRound) {
        s.activeRound.flags.add('timestamp_reversal');
        s.activeRound.timestampReversals++;
      }
    }
    if (Number.isFinite(utcMs)) {
      s.lastUtcMs = utcMs;
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || typeof ev !== 'object') continue;
      s.events++;
      s.ordinal++;
      this.processEvent(ev, env, utcStr, utcMs, s.ordinal, reversedClock);
    }
  }

  processEvent(ev, env, utcStr, utcMs, ordinal, reversedClock) {
    const s = this.current;
    const evType = String(ev.type ?? '');
    const correlationId = String(env.correlationId ?? ev.correlationId ?? '');

    if (ev.includesFullState === true) {
      s.fullFlags++;
    }

    // 1. Authoritative seriesState update (§3.1)
    // Feed markers without seriesState must NEVER erase lastFullSeriesState.
    if (ev.includesFullState === true && ev.seriesState != null) {
      const snap = projectSeriesState(ev.seriesState);
      s.seriesState = snap;
      s.lastFullSeriesState = snap;
      s.journal.recordCheckpoint(ordinal, {
        valid: snap.valid,
        gameCount: Array.isArray(snap.games) ? snap.games.length : 0
      });
    } else if (ev.seriesState != null) {
      s.seriesState = mergeSeriesState(s.seriesState, projectSeriesState(ev.seriesState));
    }

    // Extract explicit map pick/ban draft actions when present
    if (evType === 'team-picked-map' || evType === 'team-banned-map') {
      const mapName = ev.target?.state?.name ?? ev.target?.id ?? null;
      const teamId = ev.actor?.id ?? null;
      if (mapName && teamId) {
        s.draftActions.push({
          type: evType === 'team-picked-map' ? 'pick' : 'ban',
          teamId: String(teamId),
          map: String(mapName).toLowerCase(),
          utcMs,
          ordinal
        });
      }
    }

    // Keep game metadata updated from seriesState
    if (Array.isArray(s.seriesState?.games)) {
      for (const gs of s.seriesState.games) {
        if (gs?.id) this.ensureGame(String(gs.id), gs);
      }
    }

    // 2. Feed end marker closes the session independently (§3.1)
    if (evType === 'grid-ended-feed') {
      this.finalizeSession('grid-ended-feed');
      return;
    }

    // 3. Handle inverse (`!`) events via UndoJournal (§3.1)
    const invInfo = parseInverseEvent(ev);
    if (invInfo.isInverse) {
      this.handleInverseEvent(ev, invInfo, correlationId, ordinal);
      return;
    }

    // 4. Resolve active game
    const gameId = resolveEventGameId(ev, s.seriesState, s.activeGameId);
    const gameState =
      gameId && Array.isArray(s.seriesState?.games)
        ? s.seriesState.games.find((g) => String(g.id) === gameId) ?? null
        : null;
    if (gameId) {
      this.ensureGame(gameId, gameState);
    }

    // 5. Structural lifecycle events
    if (evType === 'series-started-game') {
      const gid = String(ev.target?.id ?? gameId ?? '');
      if (gid) {
        s.activeGameId = gid;
        const g = this.ensureGame(gid, gameState ?? ev.target?.state ?? null);
        g.tombstoned = false;
        s.journal.recordForward({
          scopeKey: `series:${this.seriesId}:s${s.session}`,
          correlationId,
          baseType: 'series-started-game',
          actorId: String(ev.actor?.id ?? this.seriesId),
          targetId: gid,
          ordinal,
          factId: gid
        });
      }
      return;
    }

    if (evType === 'series-ended-game') {
      const gid = String(ev.target?.id ?? gameId ?? '');
      if (gid && s.games.has(gid)) {
        const g = s.games.get(gid);
        g.finished = true;
        if (gameState) this.ensureGame(gid, gameState);
      }
      if (s.activeRound && (!gid || s.activeRound.gameId === gid)) {
        s.activeRound = null;
      }
      return;
    }

    if (evType === 'game-started-round') {
      const gid = String(ev.actor?.id ?? gameId ?? s.activeGameId ?? '');
      const segId = String(ev.target?.id ?? '');
      if (!gid || !segId) return;
      s.activeGameId = gid;
      const g = this.ensureGame(gid, gameState);
      const counterKey = `${gid}:${segId}`;
      const attempt = (s.attemptCounters.get(counterKey) ?? 0) + 1;
      s.attemptCounters.set(counterKey, attempt);

      const roundNum =
        typeof ev.target?.state?.sequenceNumber === 'number'
          ? ev.target.state.sequenceNumber
          : g.rounds.length + 1;

      const roundKey = encodeRoundKey(this.title, this.seriesId, s.session, gid, segId, attempt);
      const roundRec = {
        key: roundKey,
        seriesId: this.seriesId,
        session: s.session,
        gameId: gid,
        segmentId: segId,
        attempt,
        number: roundNum,
        map: g.map,
        patch: g.patch,
        bounds: g.bounds ? cloneJson(g.bounds) : null,
        startUtcMs: utcMs,
        freezeStartUtcMs: null,
        freezeEndUtcMs: null,
        plantUtcMs: null,
        endUtcMs: null,
        phase: 'prep',
        winnerTeamId: null,
        winType: null,
        segmentFinished: false,
        ended: false,
        tombstoned: false,
        quarantined: false,
        mismatchRoundId: false,
        timestampReversals: reversedClock ? 1 : 0,
        livePausedAtMs: null,
        livePauseIntervals: [], // [{startUtcMs, endUtcMs}]
        freezeClockSeconds: null,
        prepActors: new Map(), // playerId -> { prepCredits, carriedItems }
        barrierActors: null, // array of 10 actor objects at freeze end
        casts: [],
        damages: [],
        kills: [],
        weaponEvents: [], // pickup / drop / death / revive
        snapshots: [], // 10-player snapshots
        beats: [],
        flags: new Set()
      };

      g.rounds.push(roundRec);
      s.activeRound = roundRec;
      s.journal.recordForward({
        scopeKey: `game:${gid}`,
        correlationId,
        baseType: 'game-started-round',
        actorId: gid,
        targetId: segId,
        ordinal,
        factId: roundKey,
        payload: { roundRec }
      });
      return;
    }

    const r = s.activeRound;
    if (!r || r.tombstoned) return;

    // Live pause tracking (§5.2: subtract verified live pause intervals only, never freezetime timeouts)
    if (r.freezeEndUtcMs !== null && !r.ended && gameState) {
      if (gameState.paused === true && r.livePausedAtMs === null && Number.isFinite(utcMs)) {
        r.livePausedAtMs = utcMs;
      } else if (gameState.paused === false && r.livePausedAtMs !== null && Number.isFinite(utcMs)) {
        if (utcMs > r.livePausedAtMs) {
          r.livePauseIntervals.push({ startUtcMs: r.livePausedAtMs, endUtcMs: utcMs });
        }
        r.livePausedAtMs = null;
      }
    }

    // Record 10-player position snapshots ONLY when this event's own seriesState carries
    // all 10 player entries (never synthesize fresh timestamps from stale merged positions, §5.2)
    const evGameState =
      gameId && Array.isArray(ev.seriesState?.games)
        ? ev.seriesState.games.find((g) => String(g.id) === gameId) ?? null
        : null;
    if (evGameState) {
      const snap10 = extractTenPlayerSnapshot(evGameState);
      if (snap10) {
        r.snapshots.push({ utcMs, ordinal, phase: r.phase, players: snap10 });
      }
    }

    if (evType === 'round-started-freezetime') {
      const actorRoundId = String(ev.actor?.id ?? '');
      if (actorRoundId && actorRoundId !== r.segmentId) {
        r.mismatchRoundId = true;
        r.flags.add('mismatched_round_id');
      }
      r.freezeStartUtcMs = utcMs;
      if (gameState && Array.isArray(gameState.teams)) {
        for (const team of gameState.teams) {
          for (const p of team.players ?? []) {
            r.prepActors.set(String(p.id), {
              prepCredits: typeof p.money === 'number' ? p.money : null,
              carriedItems: extractInventoryItemIds(p)
            });
          }
        }
      }
      return;
    }

    if (evType === 'round-ended-freezetime') {
      const actorRoundId = String(ev.actor?.id ?? '');
      if (actorRoundId && actorRoundId !== r.segmentId) {
        r.mismatchRoundId = true;
        r.flags.add('mismatched_round_id');
      }
      r.freezeEndUtcMs = utcMs;
      r.phase = 'live';
      if (typeof gameState?.clock?.currentSeconds === 'number') {
        r.freezeClockSeconds = gameState.clock.currentSeconds;
      }
      if (gameState && Array.isArray(gameState.teams)) {
        const segTeams = new Map();
        const seg = (gameState.segments ?? []).find((sg) => String(sg.id) === r.segmentId);
        for (const st of seg?.teams ?? []) {
          segTeams.set(String(st.id), st);
        }
        const actors = [];
        for (const team of gameState.teams) {
          const teamId = String(team.id);
          const segTeam = segTeams.get(teamId);
          const side = String(segTeam?.side ?? team.side ?? 'defender').toLowerCase();
          for (const p of team.players ?? []) {
            const pid = String(p.id);
            const prep = r.prepActors.get(pid);
            const charId = p.character?.id
              ? String(p.character.id)
              : p.character?.name
                ? String(p.character.name).toLowerCase()
                : 'unknown';
            actors.push({
              id: pid,
              team: teamId,
              agent: charId,
              side: side === 'attacker' ? 'attacker' : 'defender',
              prepCredits: prep?.prepCredits ?? null,
              prepItems: prep?.carriedItems ?? null,
              barrierCredits: typeof p.money === 'number' ? p.money : null,
              loadout: typeof p.loadoutValue === 'number' ? p.loadoutValue : null,
              items: extractInventoryItemIds(p),
              barrierPos:
                p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y)
                  ? { x: p.position.x, y: p.position.y }
                  : null,
              alive: typeof p.alive === 'boolean' ? p.alive : true
            });
          }
        }
        r.barrierActors = actors;
      }
      r.beats.push({
        eventId: ev.id ?? null,
        subject: null,
        type: 'round-ended-freezetime',
        target: null,
        source: null,
        xy: null,
        victim: null,
        utcMs,
        ordinal,
        phase: 'live'
      });
      return;
    }

    if (evType === 'player-used-ability') {
      const actorId = String(ev.actor?.id ?? '');
      const teamId = String(ev.actor?.state?.teamId ?? '');
      const abilityId = ev.target?.id ? String(ev.target.id) : null;
      const gridPos = ev.actor?.state?.game?.position;
      const castObj = {
        eventId: String(ev.id ?? ''),
        correlationId,
        actorId,
        teamId,
        ability: abilityId,
        occurredAt: utcStr,
        utcMs,
        ordinal,
        phase: r.phase,
        gridPos:
          gridPos && Number.isFinite(gridPos.x) && Number.isFinite(gridPos.y)
            ? { x: gridPos.x, y: gridPos.y }
            : null,
        reversed: false,
        suppressed: s.journal.suppressedUntilSnapshot
      };
      r.casts.push(castObj);
      s.journal.recordForward({
        scopeKey: r.key,
        correlationId,
        baseType: 'player-used-ability',
        actorId,
        targetId: abilityId ?? '',
        ordinal,
        factId: castObj.eventId,
        payload: { castObj }
      });
      return;
    }

    if (evType === 'player-damaged-player') {
      const actorId = String(ev.actor?.id ?? '');
      const targetId = String(ev.target?.id ?? '');
      const actorTeam = String(ev.actor?.state?.teamId ?? '');
      const targetTeam = String(ev.target?.state?.teamId ?? '');
      // Exclude self and team damage (§2.3)
      if (!actorId || !targetId || actorId === targetId || (actorTeam && targetTeam && actorTeam === targetTeam)) {
        return;
      }
      const sources =
        ev.actor?.stateDelta?.game?.damageDealtSources ??
        ev.actor?.stateDelta?.round?.damageDealtSources ??
        [];
      const positiveSources = [];
      for (const src of sources) {
        if (src && typeof src.damageAmount === 'number' && src.damageAmount > 0) {
          const sName = src.source?.name ?? src.source?.id ?? src.id ?? null;
          if (sName) positiveSources.push({ name: String(sName), amount: src.damageAmount });
        }
      }
      const uniqueNames = Array.from(new Set(positiveSources.map((x) => x.name)));
      const singleSource = uniqueNames.length === 1 ? uniqueNames[0] : null;
      const totalDamage = positiveSources.reduce((acc, x) => acc + x.amount, 0);
      const actorPos = ev.actor?.state?.game?.position;
      const targetPos = ev.target?.state?.game?.position;

      if (totalDamage > 0) {
        const dmgObj = {
          eventId: String(ev.id ?? ''),
          actorId,
          actorTeam,
          targetId,
          targetTeam,
          source: singleSource,
          ambiguousSource: uniqueNames.length > 1,
          damageAmount: totalDamage,
          actorPos:
            actorPos && Number.isFinite(actorPos.x) && Number.isFinite(actorPos.y)
              ? { x: actorPos.x, y: actorPos.y }
              : null,
          targetPos:
            targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)
              ? { x: targetPos.x, y: targetPos.y }
              : null,
          utcMs,
          ordinal,
          phase: r.phase,
          reversed: false
        };
        r.damages.push(dmgObj);
        s.journal.recordForward({
          scopeKey: r.key,
          correlationId,
          baseType: 'player-damaged-player',
          actorId,
          targetId,
          ordinal,
          factId: dmgObj.eventId,
          payload: { dmgObj }
        });
      }
      return;
    }

    if (evType === 'player-killed-player') {
      const actorId = String(ev.actor?.id ?? '');
      const targetId = String(ev.target?.id ?? '');
      const actorTeam = String(ev.actor?.state?.teamId ?? '');
      const targetTeam = String(ev.target?.state?.teamId ?? '');
      const wkDelta =
        ev.actor?.stateDelta?.game?.weaponKills ?? ev.actor?.stateDelta?.round?.weaponKills ?? {};
      const weapons = [];
      if (wkDelta && typeof wkDelta === 'object') {
        for (const [wName, inc] of Object.entries(wkDelta)) {
          if (typeof inc === 'number' && inc > 0) weapons.push(wName);
        }
      }
      const actorPos = ev.actor?.state?.game?.position;
      const targetPos = ev.target?.state?.game?.position;

      const killObj = {
        eventId: String(ev.id ?? ''),
        actorId,
        actorTeam,
        targetId,
        targetTeam,
        weapons,
        actorPos:
          actorPos && Number.isFinite(actorPos.x) && Number.isFinite(actorPos.y)
            ? { x: actorPos.x, y: actorPos.y }
            : null,
        targetPos:
          targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)
            ? { x: targetPos.x, y: targetPos.y }
            : null,
        utcMs,
        ordinal,
        phase: r.phase,
        reversed: false
      };
      r.kills.push(killObj);
      const deathEv = {
        kind: 'death',
        playerId: targetId,
        teamId: targetTeam,
        itemId: null,
        pos: killObj.targetPos,
        utcMs,
        ordinal,
        reversed: false
      };
      r.weaponEvents.push(deathEv);
      s.journal.recordForward({
        scopeKey: r.key,
        correlationId,
        baseType: 'player-killed-player',
        actorId,
        targetId,
        ordinal,
        factId: killObj.eventId,
        payload: { killObj, deathEv }
      });
      return;
    }

    if (evType === 'player-dropped-item' || evType === 'player-pickedUp-item') {
      const actorId = String(ev.actor?.id ?? '');
      const teamId = String(ev.actor?.state?.teamId ?? '');
      const itemId = String(ev.target?.id ?? '');
      const kind = evType === 'player-dropped-item' ? 'drop' : 'pickup';
      const pos = ev.actor?.state?.game?.position;
      let invTransition = { applied: false, prevItem: null };
      if (gameState && actorId && itemId) {
        invTransition = applyInventoryTransition(gameState, actorId, itemId, kind);
      }
      const wEv = {
        kind,
        eventId: String(ev.id ?? ''),
        playerId: actorId,
        teamId,
        itemId,
        pos: pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: pos.x, y: pos.y } : null,
        utcMs,
        ordinal,
        reversed: false,
        uncertain: s.journal.suppressedUntilSnapshot
      };
      r.weaponEvents.push(wEv);
      s.journal.recordForward({
        scopeKey: r.key,
        correlationId,
        baseType: evType,
        actorId,
        targetId: itemId,
        ordinal,
        factId: wEv.eventId,
        payload: {
          wEv,
          invUndo: {
            gameId: gameId ?? r.gameId,
            playerId: actorId,
            itemId,
            kind,
            applied: invTransition.applied,
            prevItem: invTransition.prevItem
          }
        }
      });
      return;
    }

    if (evType === 'player-revived-player') {
      const targetId = String(ev.target?.id ?? '');
      const teamId = String(ev.target?.state?.teamId ?? '');
      const invItems = extractInventoryItemIds(ev.target?.state?.game ?? findGamePlayer(gameState, targetId)?.player);
      r.weaponEvents.push({
        kind: 'revive',
        eventId: String(ev.id ?? ''),
        playerId: targetId,
        teamId,
        itemId: null,
        confirmedItems: invItems,
        pos: ev.target?.state?.game?.position ?? null,
        utcMs,
        ordinal,
        reversed: false
      });
      return;
    }

    if (evType === 'player-completed-plantBomb') {
      if (r.plantUtcMs === null) {
        r.plantUtcMs = utcMs;
        r.phase = 'postplant';
      }
      const pos = ev.actor?.state?.game?.position;
      r.beats.push({
        eventId: ev.id ?? null,
        subject: ev.actor?.id ? String(ev.actor.id) : null,
        type: 'plant',
        target: null,
        source: null,
        xy: pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: pos.x, y: pos.y } : null,
        victim: null,
        utcMs,
        ordinal,
        phase: 'postplant'
      });
      return;
    }

    if (evType === 'team-won-round') {
      const winTeamId = String(ev.actor?.id ?? '');
      const targetRoundId = String(ev.target?.id ?? '');
      if (targetRoundId && targetRoundId !== r.segmentId) {
        r.mismatchRoundId = true;
        r.flags.add('mismatched_round_id');
      } else if (winTeamId) {
        r.winnerTeamId = winTeamId;
      }
      s.journal.recordForward({
        scopeKey: r.key,
        correlationId,
        baseType: 'team-won-round',
        actorId: winTeamId,
        targetId: targetRoundId,
        ordinal,
        factId: ev.id ?? null,
        payload: { roundRec: r }
      });
      return;
    }

    if (evType === 'game-ended-round') {
      const targetRoundId = String(ev.target?.id ?? '');
      if (targetRoundId && targetRoundId !== r.segmentId) {
        r.mismatchRoundId = true;
        r.flags.add('mismatched_round_id');
      }
      if (r.livePausedAtMs !== null && Number.isFinite(utcMs) && utcMs > r.livePausedAtMs) {
        r.livePauseIntervals.push({ startUtcMs: r.livePausedAtMs, endUtcMs: utcMs });
        r.livePausedAtMs = null;
      }
      r.endUtcMs = utcMs;
      r.ended = true;
      r.phase = 'ended';
      if (ev.target?.state?.finished === true) r.segmentFinished = true;
      // Reconcile winner from segment state if present
      const segTeams = ev.target?.state?.teams;
      if (Array.isArray(segTeams)) {
        const winT = segTeams.find((t) => t.won === true);
        if (winT?.id) {
          if (r.winnerTeamId && r.winnerTeamId !== String(winT.id)) {
            r.flags.add('winner_conflict');
          } else {
            r.winnerTeamId = String(winT.id);
          }
          if (winT.winType) r.winType = String(winT.winType);
        }
      }
      s.activeRound = null;
    }
  }

  handleInverseEvent(ev, invInfo, correlationId, ordinal) {
    const s = this.current;
    const baseType = invInfo.baseType;
    let scopeKey = s.activeRound ? s.activeRound.key : `series:${this.seriesId}:s${s.session}`;
    if (baseType === 'series-started-game') {
      scopeKey = `series:${this.seriesId}:s${s.session}`;
    } else if (baseType === 'game-started-round') {
      const gid = String(ev.actor?.id ?? s.activeGameId ?? '');
      scopeKey = `game:${gid}`;
    }

    const res = s.journal.applyInverse({
      scopeKey,
      correlationId,
      baseType,
      actorId: String(ev.actor?.id ?? ''),
      targetId: String(ev.target?.id ?? ''),
      ordinal
    });

    if (res.status === 'ambiguous') {
      this.addExclusion('ambiguous_inverse');
      if (s.activeRound && s.activeRound.key === scopeKey) {
        s.activeRound.quarantined = true;
        s.activeRound.flags.add('ambiguous_inverse_quarantined');
      }
      return;
    }

    if (res.status !== 'reversed' || !res.entry) {
      if (
        res.status === 'orphan' &&
        (baseType === 'player-dropped-item' || baseType === 'player-pickedUp-item' || baseType === 'player-damaged-player') &&
        s.activeRound &&
        s.activeRound.key === scopeKey
      ) {
        s.activeRound.quarantined = true;
        s.activeRound.flags.add('unrecoverable_inverse_quarantined');
        this.addExclusion('unrecoverable_inverse_quarantined');
      }
      return;
    }

    const entry = res.entry;
    if (baseType === 'series-started-game') {
      const gid = entry.targetId;
      const g = s.games.get(gid);
      if (g) {
        g.tombstoned = true;
        for (const r of g.rounds) r.tombstoned = true;
      }
      if (s.activeGameId === gid) s.activeGameId = null;
      if (s.activeRound && s.activeRound.gameId === gid) s.activeRound = null;
    } else if (baseType === 'game-started-round') {
      const r = entry.payload?.roundRec;
      if (r) {
        r.tombstoned = true;
        if (s.activeRound === r) s.activeRound = null;
      }
    } else if (baseType === 'player-used-ability') {
      const castObj = entry.payload?.castObj;
      if (castObj) castObj.reversed = true;
    } else if (baseType === 'player-damaged-player') {
      const dmgObj = entry.payload?.dmgObj;
      if (dmgObj) dmgObj.reversed = true;
    } else if (baseType === 'player-dropped-item' || baseType === 'player-pickedUp-item') {
      const wEv = entry.payload?.wEv;
      if (wEv) wEv.reversed = true;
      const invUndo = entry.payload?.invUndo;
      if (invUndo && invUndo.applied) {
        const curGameState =
          Array.isArray(s.seriesState?.games)
            ? s.seriesState.games.find((g) => String(g.id) === String(invUndo.gameId)) ?? null
            : null;
        const reverseKind = invUndo.kind === 'drop' ? 'pickup' : 'drop';
        const reverted = curGameState
          ? applyInventoryTransition(curGameState, invUndo.playerId, invUndo.itemId, reverseKind, invUndo.prevItem)
          : { applied: false };
        if (!reverted.applied && s.activeRound && s.activeRound.key === scopeKey) {
          s.activeRound.quarantined = true;
          s.activeRound.flags.add('unrecoverable_inventory_inverse');
          this.addExclusion('unrecoverable_inventory_inverse');
        }
      }
    } else if (baseType === 'player-killed-player') {
      if (entry.payload?.killObj) entry.payload.killObj.reversed = true;
      if (entry.payload?.deathEv) entry.payload.deathEv.reversed = true;
    } else if (baseType === 'team-won-round') {
      const r = entry.payload?.roundRec;
      if (r) r.winnerTeamId = null;
    }
  }

  /**
   * Close and reconcile the current session against final authoritative state and optional whitelist (§3.1).
   * @param {string} closeReason
   */
  finalizeSession(closeReason) {
    const s = this.current;
    if (!s || s.closed) return;
    s.closed = true;

    // Require an authoritative full seriesState snapshot; partial updates alone never finalize valid=true (§3.1)
    const finalState = s.lastFullSeriesState;
    const sessionValid = finalState !== null && finalState.valid === true;
    if (finalState === null) {
      s.flags.add('missing_full_series_state');
      this.addExclusion('missing_full_series_state');
    }
    const finalGamesById = new Map();
    if (Array.isArray(finalState?.games)) {
      for (const fg of finalState.games) {
        if (fg?.id) finalGamesById.set(String(fg.id), fg);
      }
    }

    const committedGames = [];
    for (const [gameId, g] of s.games.entries()) {
      if (g.tombstoned) {
        this.addExclusion('tombstoned_game');
        continue;
      }
      if (!sessionValid) {
        this.addExclusion('invalid_session');
        continue;
      }
      if (this.validGameWhitelist && !this.validGameWhitelist.has(gameId)) {
        this.addExclusion('not_in_valid_game_whitelist');
        continue;
      }
      const fg = finalGamesById.get(gameId);
      if (!fg) {
        this.addExclusion('absent_from_final_series_state');
        continue;
      }

      // Build finished segment map from final authoritative game state
      const finalSegmentsById = new Map();
      for (const seg of fg.segments ?? []) {
        if (seg?.id) finalSegmentsById.set(String(seg.id), seg);
      }

      // Reconcile rounds and attach supplement pose quality
      let okOriginsTotal = 0;
      let okOriginsOob = 0;
      const retainedRounds = [];

      for (const r of g.rounds) {
        if (r.tombstoned) {
          this.addExclusion('tombstoned_round');
          continue;
        }
        if (r.quarantined || s.journal.isScopeQuarantined(r.key)) {
          this.addExclusion('ambiguous_inverse_quarantined');
          continue;
        }
        const finalSeg = finalSegmentsById.get(r.segmentId);
        if (!finalSeg || finalSeg.finished !== true) {
          this.addExclusion('unfinished_or_missing_final_segment');
          continue;
        }
        if (r.freezeEndUtcMs === null || r.endUtcMs === null) {
          this.addExclusion('missing_freeze_or_round_end');
          continue;
        }

        // Cross-check winner with final segment
        const finalWinTeam = (finalSeg.teams ?? []).find((t) => t.won === true);
        const finalWinnerId = finalWinTeam?.id ? String(finalWinTeam.id) : null;
        if (!finalWinnerId) {
          this.addExclusion('missing_round_winner');
          continue;
        }
        if (r.winnerTeamId && r.winnerTeamId !== finalWinnerId) {
          this.addExclusion('winner_conflict');
          continue;
        }
        r.winnerTeamId = finalWinnerId;

        // Reconcile team sides from final segment if available
        const finalSideByTeam = new Map();
        for (const st of finalSeg.teams ?? []) {
          if (st?.id && st?.side) finalSideByTeam.set(String(st.id), String(st.side).toLowerCase());
        }
        if (Array.isArray(r.barrierActors)) {
          for (const a of r.barrierActors) {
            const fs = finalSideByTeam.get(a.team);
            if (fs === 'attacker' || fs === 'defender') a.side = fs;
          }
        }

        const tStart = r.startUtcMs - r.freezeEndUtcMs;
        const tEnd = r.endUtcMs - r.freezeEndUtcMs;
        const activeCasts = [];
        for (const c of r.casts) {
          if (c.reversed) continue;
          const tMs = c.utcMs - r.freezeEndUtcMs;
          const suppRow = this.supplement?.byEventId?.get(c.eventId) ?? null;
          const dupJoin = this.supplement?.duplicateEventIds?.has(c.eventId) ?? false;
          const qEval = evaluateCastQuality({
            cast: {
              seriesId: this.seriesId,
              gameId,
              eventId: c.eventId,
              playerId: c.actorId,
              ability: c.ability,
              occurredAt: c.occurredAt,
              tMs,
              roundStartMs: tStart,
              roundEndMs: tEnd
            },
            supplementRow: suppRow,
            duplicateJoin: dupJoin,
            sampling: g.sampling,
            bounds: r.bounds ?? g.bounds,
            strictSpanCap: this.strictSpanCap
          });
          if (suppRow && suppRow.quality === 'ok' && !dupJoin) {
            okOriginsTotal++;
            if (qEval.outOfBounds) okOriginsOob++;
          }
          activeCasts.push({
            ...c,
            tMs,
            quality: qEval
          });
        }

        const activeDamages = r.damages
          .filter((d) => !d.reversed)
          .map((d) => ({ ...d, tMs: d.utcMs - r.freezeEndUtcMs }));
        const activeKills = r.kills
          .filter((k) => !k.reversed)
          .map((k) => ({ ...k, tMs: k.utcMs - r.freezeEndUtcMs }));
        const activeWeaponEvents = r.weaponEvents
          .filter((w) => !w.reversed)
          .map((w) => ({ ...w, tMs: w.utcMs - r.freezeEndUtcMs }));
        const relSnapshots = r.snapshots.map((sn) => ({
          ...sn,
          tMs: sn.utcMs - r.freezeEndUtcMs
        }));

        retainedRounds.push({
          key: r.key,
          seriesId: this.seriesId,
          session: s.session,
          gameId,
          segmentId: r.segmentId,
          attempt: r.attempt,
          number: r.number,
          map: r.map ?? g.map ?? 'unknown',
          patch: r.patch ?? g.patch ?? 'unknown',
          bounds: r.bounds ?? g.bounds,
          startMs: tStart,
          endMs: tEnd,
          freezeStartUtcMs: r.freezeStartUtcMs,
          freezeEndUtcMs: r.freezeEndUtcMs,
          plantMs: r.plantUtcMs !== null ? r.plantUtcMs - r.freezeEndUtcMs : null,
          endUtcMs: r.endUtcMs,
          winnerTeamId: r.winnerTeamId,
          mismatchRoundId: r.mismatchRoundId,
          timestampReversals: r.timestampReversals,
          livePauseIntervals: r.livePauseIntervals.map((iv) => ({
            startMs: iv.startUtcMs - r.freezeEndUtcMs,
            endMs: iv.endUtcMs - r.freezeEndUtcMs
          })),
          actors: r.barrierActors ?? [],
          casts: activeCasts,
          damages: activeDamages,
          kills: activeKills,
          weaponEvents: activeWeaponEvents,
          snapshots: relSnapshots,
          beats: r.beats.map((b) => ({ ...b, tMs: b.utcMs - r.freezeEndUtcMs })),
          flags: Array.from(r.flags).sort()
        });
      }

      const boundsGate = evaluateGameBoundsGate(okOriginsTotal, okOriginsOob);
      if (boundsGate.spatialDisabled) {
        g.flags.add('spatial_disabled_oob_gt_2pct');
        this.addExclusion('spatial_disabled_oob_gt_2pct');
        for (const r of retainedRounds) {
          r.spatialDisabled = true;
          if (!r.flags.includes('spatial_disabled_oob_gt_2pct')) {
            r.flags.push('spatial_disabled_oob_gt_2pct');
            r.flags.sort();
          }
        }
      }

      committedGames.push({
        gameId,
        sequenceNumber: g.sequenceNumber,
        map: g.map ?? fg.map?.name?.toLowerCase() ?? 'unknown',
        patch: g.patch ?? fg.titleVersion?.name ?? 'unknown',
        bounds: g.bounds ?? fg.map?.bounds ?? null,
        teams: g.teams,
        sampling: g.sampling,
        boundsGate,
        rounds: retainedRounds,
        flags: Array.from(g.flags).sort()
      });
    }

    this.completedSessions.push({
      session: s.session,
      closeReason,
      valid: sessionValid,
      envelopes: s.envelopes,
      events: s.events,
      fullFlags: s.fullFlags,
      timestampReversals: s.timestampReversals,
      duplicateEnvelopes: s.duplicateEnvelopes,
      sequenceGaps: s.sequenceGaps,
      anomalies: s.journal.anomalies.slice(),
      draftActions: s.draftActions.slice(),
      games: committedGames,
      flags: Array.from(s.flags).sort()
    });
  }

  /**
   * Finish stream and return complete session receipts and committed games.
   */
  finish() {
    if (this.current && !this.current.closed) {
      this.finalizeSession('eof');
    }
    return {
      seriesId: this.seriesId,
      eventName: this.eventName,
      scheduledStart: this.scheduledStart,
      sessions: this.completedSessions,
      exclusions: Object.entries(this.exclusions)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([reason, n]) => ({ reason, n }))
    };
  }
}
