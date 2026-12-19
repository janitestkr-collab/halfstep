import { FICTION_MAPS, clipRayAgainstWorldCm } from '../fiction/avenues.mjs';

export const markers = {
  A1: 'Attacker 1', A2: 'Attacker 2', A3: 'Attacker 3', A4: 'Attacker 4', A5: 'Attacker 5',
  D1: 'Defender 1', D2: 'Defender 2', D3: 'Defender 3', D4: 'Defender 4', D5: 'Defender 5',
  U: 'Utility origin', Aim: 'Cone target', Op: 'Op origin', End: 'Sightline target',
};
const columns = ['round', 'team', 'map', 'time', 'marker', 'x', 'y', 'callout'];
export const template = [
  columns.join(','),
  '1,Blue,quarry,0,D1,24,75,Hold West',
  '1,Blue,quarry,0,D2,45,62,',
  '1,Blue,quarry,0,A1,20,24,',
  '1,Blue,quarry,0,A2,39,32,',
  '1,Blue,quarry,0,Op,21,63,',
  '1,Blue,quarry,0,End,21,32,',
  '1,Blue,quarry,4,U,39,40,"Flash West, then cross"',
  '1,Blue,quarry,4,Aim,19,51,',
  '1,Blue,quarry,6,A1,23,42,Trade on contact',
  '2,Blue,quarry,0,D1,41,62,Hold mid instead',
  '2,Blue,quarry,0,A1,42,32,',
].join('\r\n');

function csvRows(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.shift() !== columns.join(',')) throw Error('Use the header from the CSV template.');
  return lines.map((line, i) => {
    const fields = [];
    const token = /,("(?:[^"]|"")*"|[^",]*)(?=,|$)/y;
    // Prefix with a delimiter so empty fields always advance the cursor.
    const input = ',' + line;
    let at = 0;
    while (at < input.length) {
      token.lastIndex = at;
      const match = token.exec(input);
      if (!match || token.lastIndex === at) throw Error('Check quotes on line ' + (i + 2));
      fields.push(match[1].replace(/^"|"$/g, '').replaceAll('""', '"'));
      at = token.lastIndex;
    }
    if (fields.length !== columns.length) throw Error('Expected eight columns on line ' + (i + 2));
    const row = Object.fromEntries(columns.map((key, n) => [key, fields[n]]));
    for (const key of ['time', 'x', 'y']) {
      row[key] = /^\d+(?:\.\d+)?$/.test(row[key]) ? Number(row[key]) : NaN;
    }
    return row;
  });
}

export function floorPoint(map, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const { outerShell, interiorBlocks } = FICTION_MAPS[map];
  return clipRayAgainstWorldCm([100*x, 100*y], 0, 0, { outerShell, obstacles: interiorBlocks }).t > 0;
}

function validText(value, max) {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value);
}

export function parseScrim(text, format) {
  const input = text.replace(/^\uFEFF/, '');
  let rows;
  if (format === 'csv') rows = csvRows(input);
  else if (format === 'json') {
    try {
      rows = JSON.parse(input);
    } catch {
      throw Error('Check JSON syntax or use the sample CSV.');
    }
  } else throw Error('Choose a JSON or CSV file.');
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) throw Error('Supply an array of 1–5,000 marker rows.');
  const rounds = new Map();
  const seen = new Set();
  for (const [i, row] of rows.entries()) {
    const error = 'Row ' + (i + 1) + ' · ';
    const plan = row?.plan;
    if (!row || !columns.every(k => Object.hasOwn(row, k)) || Object.keys(row).length !== columns.length + (plan ? 1 : 0)) {
      throw Error(error + 'Use the eight template fields.');
    }
    const { round, team, map, time, marker, x, y, callout } = row;
    if (!validText(round, 32) || !round.trim() || !validText(team, 32) || !team.trim() || !validText(callout, 160)) {
      throw Error(error + 'Check round, team and callout.');
    }
    if (typeof map !== 'string' || !Object.hasOwn(FICTION_MAPS, map) || typeof marker !== 'string' || !Object.hasOwn(markers, marker)) {
      throw Error(error + 'Unknown map or marker.');
    }
    if (!Number.isFinite(time) || time < 0 || time > 150 || Number(time.toFixed(1)) !== time) {
      throw Error(error + 'Use 0–150 seconds in tenths.');
    }
    if (!floorPoint(map, x, y)) throw Error(error + 'Place the marker on open floor in metres.');
    if (!rounds.has(round)) rounds.set(round, { round, team, map, frames: [] });
    const current = rounds.get(round);
    if (plan) {
      if (current.frames.length || !/^\d+[AB]$/.test(round) || map !== 'quarry' ||
          ![plan.source, plan.cue, plan.abort].every(v => validText(v, 96) && v.trim())) {
        throw Error(error + 'Check the counter-drill map and cues.');
      }
      current.plan = { source: plan.source, cue: plan.cue, abort: plan.abort };
    }
    if (team !== current.team || map !== current.map) throw Error(error + 'Use one team and map per round.');
    const key = JSON.stringify([round, time, marker]);
    if (seen.has(key)) throw Error(error + 'Duplicate marker at this time.');
    seen.add(key);
    current.frames.push({ time, marker, x, y, callout });
  }
  return [...rounds.values()];
}

export function exportBook(rounds) {
  const rows = rounds.flatMap(({ round, team, map, frames, plan }) =>
    frames.map((frame, index) => index === 0 && plan
      ? { round, team, map, ...frame, plan }
      : { round, team, map, ...frame }));
  if (rounds.some(r => !r.frames.length)) throw Error('Place a marker in each round before export.');
  const json = JSON.stringify(rows);
  parseScrim(json, 'json');
  return json;
}

export function place(frames, point) {
  return [...frames.filter(f => f.time !== point.time || f.marker !== point.marker), point];
}

export function snapshot(frames, time) {
  const visible = new Map();
  for (const frame of frames) {
    if (frame.time <= time && (visible.get(frame.marker)?.time ?? -1) < frame.time) {
      visible.set(frame.marker, frame);
    }
  }
  return visible;
}

export function counterDrill(number, team, source, cue, abort) {
  function point(marker, time, x, y, callout = '') {
    return { marker, time, x, y, callout };
  }
  return ['A', 'B'].map(branch => {
    const spotted = branch === 'A';
    return {
      round: number + branch, team, map: 'quarry', plan: { source, cue, abort },
      frames: [
        point('D1', 0, 31, 72, 'Defender · play behind West cover'),
        point('A1', 0, 20, 33, 'Scout · check West'),
        point('A2', 0, 40, 29, 'Entry · hold the corner'),
        point('A3', 0, 44, 44, 'Support · wait for scout'),
        point('A1', 2, 19, 46, spotted ? 'Scout · confirmed' : 'Scout · clear'),
        ...(spotted ? [
          point('U', 4, 22, 56, 'Support · displacement lands'),
          point('Aim', 4, 24, 72),
          point('D1', 5, 43, 76, 'Defender · fall back'),
        ] : [
          point('A3', 2, 40, 49, 'Support · keep utility, cover entry'),
          point('D1', 4, 24, 68, 'Defender · peek with rifle'),
        ]),
        point('A2', spotted ? 5 : 4, 27, 45, spotted ? 'Entry · cross West' : 'Entry · clear with scout'),
      ],
    };
  });
}

export function entryCheck(round) {
  const first = marker => round.frames.filter(f => f.marker === marker && (marker !== 'A2' || f.time > 0))
    .sort((a, b) => a.time - b.time)[0];
  const entry = first('A2');
  const utility = first('U');
  const save = round.round.endsWith('B');
  if (!entry) return { message: 'Place A2 after 0 s to set entry.' };
  if (!utility && !save) return { entry, message: 'Missing support landing · place U.', risk: true };
  const landing = utility?.time ?? 2;
  const risk = entry.time < landing;
  const event = utility ? 'support' : 'scout call';
  const message = risk
    ? 'Exposed · ' + (landing - entry.time).toFixed(1) + ' s before ' + event
    : (utility ? 'Support lands at ' + landing + ' s' : 'Save utility · scout at 2 s');
  return { entry, risk, message };
}
