// RFC-4180 UTF-8 CSV parser and scoped metadata indexer (§3.1, §3.2).

import fs from 'node:fs';
import { ALLOWED_STARTER_PATTERNS, resolveStarterChild } from './paths.mjs';

/**
 * Parse UTF-8 CSV supporting BOM, quoted commas, doubled quotes (""), CRLF, and quoted newlines.
 * @param {string} text
 * @returns {Record<string, string>[]}
 */
export function parseCsv(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < clean.length && clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (i + 1 < clean.length && clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unterminated quoted field');
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) return [];
  const header = rows[0];
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    if (cols.length === 1 && cols[0] === '') continue;
    const rec = {};
    for (let c = 0; c < header.length; c++) {
      rec[header[c]] = c < cols.length ? cols[c] : '';
    }
    out.push(rec);
  }
  return out;
}

/**
 * Parse explicit True/False strings without JS truthiness (§3.1).
 * @param {string} raw
 * @returns {boolean | null}
 */
export function parseExplicitBool(raw) {
  if (raw === 'True' || raw === 'true') return true;
  if (raw === 'False' || raw === 'false') return false;
  if (raw === '' || raw == null) return null;
  throw new Error(`Invalid explicit boolean token: ${raw}`);
}

/**
 * Parse strict base-10 integer or return null for empty string.
 * @param {string} raw
 * @returns {number | null}
 */
export function parseExplicitInt(raw) {
  if (raw === '' || raw == null) return null;
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Invalid explicit integer token: ${raw}`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`Integer out of safe range: ${raw}`);
  }
  return n;
}

/**
 * Read a starter CSV via canonical descendant check.
 * @param {string} dataDir
 * @param {string} relPath
 * @param {RegExp} pattern
 */
function readStarterCsv(dataDir, relPath, pattern) {
  const absPath = resolveStarterChild(dataDir, relPath, pattern, { mustExist: true });
  return parseCsv(fs.readFileSync(absPath, 'utf8'));
}

/**
 * Load all VALORANT-scoped metadata indexes joined on `(title, id)`.
 * @param {string} dataDir
 */
export function loadIndexes(dataDir) {
  const seriesRows = readStarterCsv(dataDir, 'val/series.csv', ALLOWED_STARTER_PATTERNS.seriesCsv);
  const gamesRows = readStarterCsv(dataDir, 'meta/games.csv', ALLOWED_STARTER_PATTERNS.metaCsv);
  const rostersRows = readStarterCsv(dataDir, 'meta/rosters.csv', ALLOWED_STARTER_PATTERNS.metaCsv);
  const teamsRows = readStarterCsv(dataDir, 'meta/teams.csv', ALLOWED_STARTER_PATTERNS.metaCsv);
  const playersRows = readStarterCsv(dataDir, 'meta/players.csv', ALLOWED_STARTER_PATTERNS.metaCsv);
  const charactersRows = readStarterCsv(dataDir, 'meta/characters.csv', ALLOWED_STARTER_PATTERNS.metaCsv);
  const tournamentsRows = readStarterCsv(dataDir, 'meta/tournaments.csv', ALLOWED_STARTER_PATTERNS.metaCsv);

  // Scoped maps keyed by (title, id) -> for VAL queries we also expose direct val maps
  const teamsByKey = new Map();
  const valTeams = new Map();
  for (const r of teamsRows) {
    const entry = {
      title: r.title,
      teamId: r.team_id,
      name: r.name,
      otherNames: r.other_names ? r.other_names.split(';').map((s) => s.trim()).filter(Boolean) : [],
      seriesCount: parseExplicitInt(r.series_count) ?? 0,
      events: r.events ? r.events.split(';').map((s) => s.trim()).filter(Boolean) : [],
      firstSeen: r.first_seen || null,
      lastSeen: r.last_seen || null
    };
    teamsByKey.set(`${r.title}:${r.team_id}`, entry);
    if (r.title === 'val') {
      valTeams.set(r.team_id, entry);
    }
  }

  const playersByKey = new Map();
  const valPlayers = new Map();
  for (const r of playersRows) {
    const entry = {
      title: r.title,
      playerId: r.player_id,
      name: r.name,
      otherNames: r.other_names ? r.other_names.split(';').map((s) => s.trim()).filter(Boolean) : [],
      latestTeamId: r.latest_team_id || null,
      latestTeamName: r.latest_team_name || null,
      seriesCount: parseExplicitInt(r.series_count) ?? 0
    };
    playersByKey.set(`${r.title}:${r.player_id}`, entry);
    if (r.title === 'val') {
      valPlayers.set(r.player_id, entry);
    }
  }

  const charactersByKey = new Map();
  const valCharacters = new Map();
  for (const r of charactersRows) {
    const entry = {
      title: r.title,
      characterId: r.character_id,
      name: r.name,
      gamesPlayed: parseExplicitInt(r.games_played) ?? 0
    };
    charactersByKey.set(`${r.title}:${r.character_id}`, entry);
    if (r.title === 'val') {
      valCharacters.set(r.character_id, entry);
    }
  }

  const valTournaments = [];
  for (const r of tournamentsRows) {
    if (r.title !== 'val') continue;
    valTournaments.push({
      title: r.title,
      tournamentId: r.tournament_id,
      tournamentName: r.tournament_name,
      event: r.event,
      stage: r.stage,
      seriesCount: parseExplicitInt(r.series_count) ?? 0,
      firstScheduled: r.first_scheduled || null,
      lastScheduled: r.last_scheduled || null
    });
  }

  // Index val/series.csv
  const seriesById = new Map();
  const seriesList = [];
  for (const r of seriesRows) {
    const entry = {
      title: 'val',
      seriesId: r.series_id,
      event: r.event,
      stage: r.stage,
      scheduledStart: r.scheduled_start,
      teamsLabel: r.teams,
      file: r.file,
      abilitySupplement: r.ability_supplement || null,
      games: [],
      validGames: [],
      invalidGames: [],
      teamIds: new Set(),
      rosters: [],
      teamsMeta: []
    };
    seriesById.set(entry.seriesId, entry);
    seriesList.push(entry);
  }

  // Join meta/games.csv scoped to title=val
  const valGames = [];
  const gamesById = new Map();
  for (const r of gamesRows) {
    if (r.title !== 'val') continue;
    const game = {
      title: 'val',
      seriesId: r.series_id,
      gameId: r.game_id,
      gameNumber: parseExplicitInt(r.game_number) ?? 0,
      map: r.map,
      patch: r.patch,
      startedAt: r.started_at || null,
      finished: parseExplicitBool(r.finished),
      winnerTeamId: r.winner_team_id || null,
      team1Id: r.team1_id,
      team1Name: r.team1_name,
      team1Side: r.team1_side,
      team1Score: parseExplicitInt(r.team1_score) ?? 0,
      team2Id: r.team2_id,
      team2Name: r.team2_name,
      team2Side: r.team2_side,
      team2Score: parseExplicitInt(r.team2_score) ?? 0,
      session: parseExplicitInt(r.session) ?? 1,
      sessionValid: parseExplicitBool(r.session_valid)
    };
    valGames.push(game);
    gamesById.set(`${game.seriesId}:${game.session}:${game.gameId}`, game);

    const s = seriesById.get(game.seriesId);
    if (s) {
      s.games.push(game);
      if (game.sessionValid === true) {
        s.validGames.push(game);
      } else {
        s.invalidGames.push(game);
      }
      if (game.team1Id) s.teamIds.add(game.team1Id);
      if (game.team2Id) s.teamIds.add(game.team2Id);
    }
  }

  // Join meta/rosters.csv scoped to title=val
  const rostersByGameSession = new Map();
  for (const r of rostersRows) {
    if (r.title !== 'val') continue;
    const session = parseExplicitInt(r.session) ?? 1;
    const key = `${r.series_id}:${session}:${r.game_id}`;
    let list = rostersByGameSession.get(key);
    if (!list) {
      list = [];
      rostersByGameSession.set(key, list);
    }
    const rosterEntry = {
      title: 'val',
      seriesId: r.series_id,
      session,
      gameId: r.game_id,
      gameNumber: parseExplicitInt(r.game_number) ?? 0,
      teamId: r.team_id,
      teamName: r.team_name,
      side: r.side,
      playerId: r.player_id,
      playerName: r.player_name,
      characterId: r.character_id,
      characterName: r.character_name,
      participationStatus: r.participation_status
    };
    list.push(rosterEntry);
    const sMeta = seriesById.get(r.series_id);
    if (sMeta) {
      sMeta.rosters.push(rosterEntry);
    }
  }

  for (const s of seriesList) {
    s.teamsMeta = Array.from(s.teamIds)
      .sort()
      .map((tid) => valTeams.get(tid))
      .filter(Boolean);
  }

  // Metadata summary counts (computed dynamically, never hardcoded)
  let seriesWithInvalidGames = 0;
  let zeroGameSeries = 0;
  let validSeriesCount = 0;
  let validGameRows = 0;
  let invalidGameRows = 0;
  let supplementPathCount = 0;

  for (const s of seriesList) {
    if (s.abilitySupplement) supplementPathCount++;
    if (s.games.length === 0) {
      zeroGameSeries++;
    } else if (s.invalidGames.length > 0 && s.validGames.length === 0) {
      seriesWithInvalidGames++;
    } else if (s.validGames.length > 0) {
      validSeriesCount++;
      if (s.invalidGames.length > 0) seriesWithInvalidGames++;
    }
    validGameRows += s.validGames.length;
    invalidGameRows += s.invalidGames.length;
  }

  return {
    dataDir,
    seriesList,
    seriesById,
    valGames,
    gamesById,
    rostersByGameSession,
    teamsByKey,
    valTeams,
    playersByKey,
    valPlayers,
    charactersByKey,
    valCharacters,
    valTournaments,
    summary: {
      indexedSeries: seriesList.length,
      supplementPaths: supplementPathCount,
      totalGameRows: valGames.length,
      validGameRows,
      invalidGameRows,
      seriesWithInvalidGames,
      zeroGameSeries,
      validSeriesCount
    }
  };
}

/**
 * Dynamically resolve the primary VCT and Game Changers rosters for a focal org
 * from verified `title=val` team and event metadata, with an ambiguity stop (§8.1).
 *
 * @param {ReturnType<typeof loadIndexes>} indexes
 * @param {{ orgPrefix?: string }} [opts]
 */
export function resolveSquadPresets(indexes, opts = {}) {
  const prefix = (opts.orgPrefix ?? 'Cloud9').toLowerCase();
  const vctMatches = [];
  const gcMatches = [];

  for (const team of indexes.valTeams.values()) {
    const nameLower = team.name.toLowerCase();
    if (!nameLower.startsWith(prefix)) continue;
    const isGc =
      nameLower.includes('white') ||
      nameLower.includes('gc') ||
      team.events.some((e) => e.toLowerCase().includes('game changers'));
    const isVct = team.events.some((e) => e.toLowerCase().includes('vct'));
    if (isGc) {
      gcMatches.push(team);
    } else if (isVct) {
      vctMatches.push(team);
    }
  }

  if (vctMatches.length !== 1) {
    const err = new Error(`Ambiguous or missing VCT roster resolution (${vctMatches.length} matches)`);
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  if (gcMatches.length !== 1) {
    const err = new Error(`Ambiguous or missing GC roster resolution (${gcMatches.length} matches)`);
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }

  const vctTeam = vctMatches[0];
  const gcTeam = gcMatches[0];

  const getOrderedSeries = (teamId) =>
    indexes.seriesList
      .filter((s) => s.teamIds.has(teamId))
      .sort((a, b) => {
        if (a.scheduledStart !== b.scheduledStart) {
          return a.scheduledStart < b.scheduledStart ? -1 : 1;
        }
        return a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0;
      });

  const vctSeries = getOrderedSeries(vctTeam.teamId);
  const gcSeries = getOrderedSeries(gcTeam.teamId);
  const uniqueEvents = (seriesArr, fallbackEvents) => {
    const set = new Set();
    for (const s of seriesArr) {
      const ev = String(s.event ?? '').trim();
      if (ev) set.add(ev);
    }
    if (set.size === 0) {
      for (const ev of fallbackEvents ?? []) {
        const trimmed = String(ev ?? '').trim();
        if (trimmed) set.add(trimmed);
      }
    }
    return Array.from(set).sort();
  };

  const vctLeagues = uniqueEvents(vctSeries, vctTeam.events);
  const gcLeagues = uniqueEvents(gcSeries, gcTeam.events);

  return {
    vct: {
      league: vctLeagues[0] ?? 'Local',
      leagues: vctLeagues,
      teamId: vctTeam.teamId,
      teamName: vctTeam.name,
      series: vctSeries
    },
    gc: {
      league: gcLeagues[0] ?? 'Local',
      leagues: gcLeagues,
      teamId: gcTeam.teamId,
      teamName: gcTeam.name,
      series: gcSeries
    }
  };
}
