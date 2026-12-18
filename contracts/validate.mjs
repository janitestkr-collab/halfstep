// Closed-schema and invariant validator for Halfstep Deterministic JSON v1 (§8.2).
// Pure ESM (zero Node-specific imports) for identical client/server validation.

const MODES = new Set(['fiction', 'local']);
const SIDES = new Set(['attacker', 'defender']);
const PHASES = new Set(['prep', 'live', 'postplant', 'ended']);
const BINS = new Set(['prep', '0-20', '20-40', '40+', 'all']);
const QUALITIES = new Set([
  'ok',
  'gap_exceeded',
  'missing_after',
  'missing_before',
  'missing_both',
  'unmatched',
  'invalid'
]);
const WEAPON_SCOPES = new Set(['barrier', 'ever', 'contact']);
const LAYERS = new Set(['origin', 'estimate', 'contact', 'hold']);
const UNITS = new Set(['round', 'holderRound', 'playerRound']);
const MARK_KINDS = new Set([
  'origin',
  'fan',
  'estimate',
  'impact',
  'forward',
  'deep',
  'mixed',
  'pixel',
  'contact'
]);
const ZONE_LEVELS = new Set(['origin', 'heuristic', 'diagnostic', 'promoted', 'abstain']);
const SPAN_BASES = new Set(['barrier', 'pickup', 'carry', 'uncertain']);
const EFFECT_STATUSES = new Set(['insufficient', 'observed', 'adjusted', 'randomized']);
const SHIFT_KINDS = new Set(['ally', 'enemy', 'ambiguous', 'between']);
const SCOPES = new Set(['partial', 'complete']);
const ERROR_CODES = new Set([
  'INVALID_QUERY',
  'NO_DATA',
  'INCOMPLETE',
  'OUT_OF_SCOPE',
  'EXPIRED',
  'STALE',
  'BUDGET',
  'CORRUPT'
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isId(v) {
  return typeof v === 'string' && v.length > 0;
}

function isNullableId(v) {
  return v === null || isId(v);
}

function isInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

function isNonNegInt(v) {
  return isInt(v) && v >= 0;
}

function isNullableInt(v) {
  return v === null || isInt(v);
}

function isNullableNonNegInt(v) {
  return v === null || isNonNegInt(v);
}

function isXY(v) {
  return Array.isArray(v) && v.length === 2 && isInt(v[0]) && isInt(v[1]);
}

function isVec3(v) {
  return Array.isArray(v) && v.length === 3 && isInt(v[0]) && isInt(v[1]) && isInt(v[2]);
}

function checkExactKeys(obj, expectedKeys, path, errors) {
  if (!isPlainObject(obj)) {
    errors.push(`${path}: expected object`);
    return false;
  }
  const expectedSet = new Set(expectedKeys);
  for (const k of Object.keys(obj)) {
    if (!expectedSet.has(k)) {
      errors.push(`${path}.${k}: unexpected key`);
    }
  }
  for (const k of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      errors.push(`${path}.${k}: missing required key`);
    }
  }
  return true;
}

/**
 * Check whether two closed segments AB and CD properly intersect or overlap collinearly.
 * Shared endpoints of adjacent polygon edges are excluded by caller.
 */
function segmentsIntersect(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSegment = (p, q, r) =>
    q[0] >= Math.min(p[0], r[0]) &&
    q[0] <= Math.max(p[0], r[0]) &&
    q[1] >= Math.min(p[1], r[1]) &&
    q[1] <= Math.max(p[1], r[1]);

  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (d1 === 0 && onSegment(c, a, d)) return true;
  if (d2 === 0 && onSegment(c, b, d)) return true;
  if (d3 === 0 && onSegment(a, c, b)) return true;
  if (d4 === 0 && onSegment(a, d, b)) return true;
  return false;
}

/**
 * Validate a polygon: either empty OR 3..64 finite integer vertices with no self-intersections
 * and non-zero area.
 * @param {unknown} poly
 * @param {string} path
 * @param {string[]} errors
 */
export function checkPolygon(poly, path, errors) {
  if (!Array.isArray(poly)) {
    errors.push(`${path}: expected array`);
    return;
  }
  if (poly.length === 0) return;
  if (poly.length < 3 || poly.length > 64) {
    errors.push(`${path}: nonempty polygon must have 3..64 vertices`);
    return;
  }
  for (let i = 0; i < poly.length; i++) {
    if (!isXY(poly[i])) {
      errors.push(`${path}[${i}]: expected [int, int]`);
      return;
    }
  }
  // Reject duplicate consecutive vertices and zero-area degenerate polygons
  let area2 = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) {
      errors.push(`${path}[${i}]: duplicate consecutive vertex`);
      return;
    }
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 === 0) {
    errors.push(`${path}: degenerate zero-area polygon`);
    return;
  }
  // Check non-adjacent edge pairs for self-intersection
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      if (segmentsIntersect(a, b, c, d)) {
        errors.push(`${path}: self-intersecting edges (${i}, ${j})`);
        return;
      }
    }
  }
}

function checkRef(ref, path, errors) {
  if (!checkExactKeys(ref, ['round', 'subject', 'event', 'ms', 'ordinal'], path, errors)) return;
  if (!isId(ref.round)) errors.push(`${path}.round: expected nonempty string`);
  if (!isNullableId(ref.subject)) errors.push(`${path}.subject: expected string|null`);
  if (!isNullableId(ref.event)) errors.push(`${path}.event: expected string|null`);
  if (!isInt(ref.ms)) errors.push(`${path}.ms: expected int`);
  if (!isNonNegInt(ref.ordinal)) errors.push(`${path}.ordinal: expected nonneg int`);
}

function checkSupport(stat, path, errors) {
  const keys = [
    'unit',
    'hits',
    'eligible',
    'observed',
    'series',
    'games',
    'unknown',
    'win',
    'lowBp',
    'highBp'
  ];
  if (!checkExactKeys(stat, keys, path, errors)) return;
  if (!UNITS.has(stat.unit)) errors.push(`${path}.unit: invalid enum`);
  if (!isNonNegInt(stat.hits)) errors.push(`${path}.hits: expected nonneg int`);
  if (!isNonNegInt(stat.eligible)) errors.push(`${path}.eligible: expected nonneg int`);
  if (!isNonNegInt(stat.observed)) errors.push(`${path}.observed: expected nonneg int`);
  if (!isNonNegInt(stat.series)) errors.push(`${path}.series: expected nonneg int`);
  if (!isNonNegInt(stat.games)) errors.push(`${path}.games: expected nonneg int`);
  if (!isNonNegInt(stat.unknown)) errors.push(`${path}.unknown: expected nonneg int`);
  if (!isNullableNonNegInt(stat.win)) errors.push(`${path}.win: expected nonneg int|null`);
  if (!isNullableInt(stat.lowBp)) errors.push(`${path}.lowBp: expected int|null`);
  if (!isNullableInt(stat.highBp)) errors.push(`${path}.highBp: expected int|null`);

  // Support invariants (§8.2)
  if (isNonNegInt(stat.hits) && isNonNegInt(stat.observed) && isNonNegInt(stat.eligible)) {
    if (stat.hits > stat.observed) {
      errors.push(`${path}: invariant violated hits (${stat.hits}) > observed (${stat.observed})`);
    }
    if (stat.observed > stat.eligible) {
      errors.push(`${path}: invariant violated observed (${stat.observed}) > eligible (${stat.eligible})`);
    }
    if (isNonNegInt(stat.unknown) && stat.unknown !== stat.eligible - stat.observed) {
      errors.push(`${path}: invariant violated unknown (${stat.unknown}) !== eligible - observed`);
    }
  }
  if (stat.lowBp !== null && stat.highBp !== null && stat.lowBp > stat.highBp) {
    errors.push(`${path}: lowBp > highBp`);
  }
}

function checkQueryInternal(q, path, errors) {
  const keys = [
    'team',
    'opponents',
    'map',
    'leagues',
    'players',
    'agents',
    'comp',
    'patches',
    'sides',
    'weapons',
    'abilities',
    'weaponScope',
    'samePlayer',
    'bin',
    'phase',
    'layer',
    'cell',
    'polygon',
    'leadMs',
    'model'
  ];
  if (!checkExactKeys(q, keys, path, errors)) return;
  if (!isId(q.team)) errors.push(`${path}.team: expected nonempty string`);
  if (!isId(q.map)) errors.push(`${path}.map: expected nonempty string`);

  const strArrayFields = ['opponents', 'leagues', 'players', 'agents', 'patches', 'weapons', 'abilities'];
  for (const field of strArrayFields) {
    if (!Array.isArray(q[field]) || !q[field].every(isId)) {
      errors.push(`${path}.${field}: expected string[]`);
    }
  }
  if (!Array.isArray(q.comp) || !q.comp.every((c) => Array.isArray(c) && c.every(isId))) {
    errors.push(`${path}.comp: expected string[][]`);
  }
  if (!Array.isArray(q.sides) || !q.sides.every((s) => SIDES.has(s))) {
    errors.push(`${path}.sides: expected Side[]`);
  }
  if (!WEAPON_SCOPES.has(q.weaponScope)) errors.push(`${path}.weaponScope: invalid enum`);
  if (typeof q.samePlayer !== 'boolean') errors.push(`${path}.samePlayer: expected boolean`);
  if (!BINS.has(q.bin)) errors.push(`${path}.bin: invalid enum`);
  if (q.phase !== null && !PHASES.has(q.phase)) errors.push(`${path}.phase: invalid Phase|null`);
  if (!LAYERS.has(q.layer)) errors.push(`${path}.layer: invalid enum`);
  if (q.cell !== null && !isXY(q.cell)) errors.push(`${path}.cell: expected [int,int]|null`);
  checkPolygon(q.polygon, `${path}.polygon`, errors);
  if (!isNonNegInt(q.leadMs)) errors.push(`${path}.leadMs: expected nonneg int`);
  if (!isNullableId(q.model)) errors.push(`${path}.model: expected string|null`);
}

function checkMark(m, path, errors) {
  if (!checkExactKeys(m, ['key', 'at', 'cell', 'stat', 'evidence', 'exceptions', 'kind'], path, errors)) {
    return;
  }
  if (!isId(m.key)) errors.push(`${path}.key: expected nonempty string`);
  if (!isXY(m.at)) errors.push(`${path}.at: expected XY`);
  if (!isXY(m.cell)) errors.push(`${path}.cell: expected XY`);
  checkSupport(m.stat, `${path}.stat`, errors);
  if (!Array.isArray(m.evidence)) {
    errors.push(`${path}.evidence: expected Ref[]`);
  } else {
    const seenUnits = new Set();
    for (let i = 0; i < m.evidence.length; i++) {
      checkRef(m.evidence[i], `${path}.evidence[${i}]`, errors);
      if (isPlainObject(m.evidence[i]) && isId(m.evidence[i].round)) {
        const unitKey =
          m.stat?.unit === 'round'
            ? m.evidence[i].round
            : `${m.evidence[i].round}\u0000${m.evidence[i].subject ?? ''}`;
        if (seenUnits.has(unitKey)) {
          errors.push(`${path}.evidence[${i}]: duplicate positive unit ${unitKey}`);
        }
        seenUnits.add(unitKey);
      }
    }
    if (isPlainObject(m.stat) && isNonNegInt(m.stat.hits) && m.evidence.length !== m.stat.hits) {
      errors.push(`${path}.evidence: length (${m.evidence.length}) must equal stat.hits (${m.stat.hits})`);
    }
  }
  if (!Array.isArray(m.exceptions)) {
    errors.push(`${path}.exceptions: expected Ref[]`);
  } else {
    for (let i = 0; i < m.exceptions.length; i++) {
      checkRef(m.exceptions[i], `${path}.exceptions[${i}]`, errors);
    }
  }
  if (!MARK_KINDS.has(m.kind)) errors.push(`${path}.kind: invalid enum`);
}

function checkPose(p, path, errors) {
  if (!checkExactKeys(p, ['xy', 'zMm', 'viewPpm', 'velocityMmS', 'hz', 'q'], path, errors)) return;
  if (p.xy !== null && !isXY(p.xy)) errors.push(`${path}.xy: expected XY|null`);
  if (!isNullableInt(p.zMm)) errors.push(`${path}.zMm: expected int|null`);
  if (p.viewPpm !== null && !isVec3(p.viewPpm)) errors.push(`${path}.viewPpm: expected Vec3|null`);
  if (p.velocityMmS !== null && !isVec3(p.velocityMmS)) {
    errors.push(`${path}.velocityMmS: expected Vec3|null`);
  }
  if (p.hz !== 1 && p.hz !== 5 && p.hz !== null) errors.push(`${path}.hz: expected 1|5|null`);
  if (!QUALITIES.has(p.q)) errors.push(`${path}.q: invalid enum`);
}

function checkZone(z, path, errors) {
  const keys = ['model', 'center', 'r95Mm', 'rmseMm', 'nFit', 'nCal', 'nTest', 'level', 'reason'];
  if (!checkExactKeys(z, keys, path, errors)) return;
  if (!isNullableId(z.model)) errors.push(`${path}.model: expected string|null`);
  if (z.center !== null && !isXY(z.center)) errors.push(`${path}.center: expected XY|null`);
  if (!isNullableNonNegInt(z.r95Mm)) errors.push(`${path}.r95Mm: expected nonneg int|null`);
  if (!isNullableNonNegInt(z.rmseMm)) errors.push(`${path}.rmseMm: expected nonneg int|null`);
  if (!isNonNegInt(z.nFit)) errors.push(`${path}.nFit: expected nonneg int`);
  if (!isNonNegInt(z.nCal)) errors.push(`${path}.nCal: expected nonneg int`);
  if (!isNonNegInt(z.nTest)) errors.push(`${path}.nTest: expected nonneg int`);
  if (!ZONE_LEVELS.has(z.level)) errors.push(`${path}.level: invalid enum`);
  if (!isNullableId(z.reason)) errors.push(`${path}.reason: expected string|null`);
  if (z.nCal === 0 && z.r95Mm !== null) {
    errors.push(`${path}: no radius permitted on missing calibration support`);
  }
}

function checkCast(c, path, errors) {
  if (!checkExactKeys(c, ['ref', 'agent', 'ability', 'slot', 'phase', 'pose', 'zone'], path, errors)) {
    return;
  }
  checkRef(c.ref, `${path}.ref`, errors);
  if (!isId(c.agent)) errors.push(`${path}.agent: expected nonempty string`);
  if (!isNullableId(c.ability)) errors.push(`${path}.ability: expected string|null`);
  if (!isNullableId(c.slot)) errors.push(`${path}.slot: expected string|null`);
  if (!PHASES.has(c.phase)) errors.push(`${path}.phase: invalid enum`);
  checkPose(c.pose, `${path}.pose`, errors);
  checkZone(c.zone, `${path}.zone`, errors);
}

function checkSpan(s, path, errors) {
  if (!checkExactKeys(s, ['player', 'agent', 'weapon', 'start', 'end', 'basis', 'from'], path, errors)) {
    return;
  }
  if (!isId(s.player)) errors.push(`${path}.player: expected nonempty string`);
  if (!isId(s.agent)) errors.push(`${path}.agent: expected nonempty string`);
  if (!isId(s.weapon)) errors.push(`${path}.weapon: expected nonempty string`);
  if (!isInt(s.start)) errors.push(`${path}.start: expected int`);
  if (!isInt(s.end)) errors.push(`${path}.end: expected int`);
  if (isInt(s.start) && isInt(s.end) && s.end < s.start) {
    errors.push(`${path}: end < start`);
  }
  if (!SPAN_BASES.has(s.basis)) errors.push(`${path}.basis: invalid enum`);
  if (!isNullableId(s.from)) errors.push(`${path}.from: expected string|null`);
}

function checkActor(a, path, errors) {
  const keys = ['id', 'team', 'agent', 'side', 'prepCredits', 'barrierCredits', 'loadout', 'items'];
  if (!checkExactKeys(a, keys, path, errors)) return;
  if (!isId(a.id)) errors.push(`${path}.id: expected nonempty string`);
  if (!isId(a.team)) errors.push(`${path}.team: expected nonempty string`);
  if (!isId(a.agent)) errors.push(`${path}.agent: expected nonempty string`);
  if (!SIDES.has(a.side)) errors.push(`${path}.side: invalid enum`);
  if (!isNullableNonNegInt(a.prepCredits)) errors.push(`${path}.prepCredits: expected nonneg int|null`);
  if (!isNullableNonNegInt(a.barrierCredits)) {
    errors.push(`${path}.barrierCredits: expected nonneg int|null`);
  }
  if (!isNullableNonNegInt(a.loadout)) errors.push(`${path}.loadout: expected nonneg int|null`);
  if (a.items !== null && (!Array.isArray(a.items) || !a.items.every(isId))) {
    errors.push(`${path}.items: expected string[]|null`);
  }
}

function checkSample(s, path, errors) {
  if (!checkExactKeys(s, ['ms', 'ordinal', 'player', 'xy', 'alive', 'gap'], path, errors)) return;
  if (!isInt(s.ms)) errors.push(`${path}.ms: expected int`);
  if (!isNonNegInt(s.ordinal)) errors.push(`${path}.ordinal: expected nonneg int`);
  if (!isId(s.player)) errors.push(`${path}.player: expected nonempty string`);
  if (s.xy !== null && !isXY(s.xy)) errors.push(`${path}.xy: expected XY|null`);
  if (s.alive !== null && typeof s.alive !== 'boolean') errors.push(`${path}.alive: expected boolean|null`);
  if (typeof s.gap !== 'boolean') errors.push(`${path}.gap: expected boolean`);
}

function checkBeat(b, path, errors) {
  if (!checkExactKeys(b, ['ref', 'type', 'target', 'source', 'xy', 'victim', 'phase'], path, errors)) {
    return;
  }
  checkRef(b.ref, `${path}.ref`, errors);
  if (!isId(b.type)) errors.push(`${path}.type: expected nonempty string`);
  if (!isNullableId(b.target)) errors.push(`${path}.target: expected string|null`);
  if (!isNullableId(b.source)) errors.push(`${path}.source: expected string|null`);
  if (b.xy !== null && !isXY(b.xy)) errors.push(`${path}.xy: expected XY|null`);
  if (b.victim !== null && !isXY(b.victim)) errors.push(`${path}.victim: expected XY|null`);
  if (!PHASES.has(b.phase)) errors.push(`${path}.phase: invalid enum`);
}

function checkRoundInternal(r, path, errors) {
  const keys = [
    'key',
    'series',
    'session',
    'game',
    'segment',
    'attempt',
    'number',
    'map',
    'patch',
    'bounds',
    'start',
    'end',
    'winner',
    'actors',
    'casts',
    'spans',
    'samples',
    'beats',
    'flags'
  ];
  if (!checkExactKeys(r, keys, path, errors)) return;
  if (!isId(r.key)) errors.push(`${path}.key: expected nonempty string`);
  if (!isId(r.series)) errors.push(`${path}.series: expected nonempty string`);
  if (!isNonNegInt(r.session)) errors.push(`${path}.session: expected nonneg int`);
  if (!isId(r.game)) errors.push(`${path}.game: expected nonempty string`);
  if (!isId(r.segment)) errors.push(`${path}.segment: expected nonempty string`);
  if (!isNonNegInt(r.attempt)) errors.push(`${path}.attempt: expected nonneg int`);
  if (!isNonNegInt(r.number)) errors.push(`${path}.number: expected nonneg int`);
  if (!isId(r.map)) errors.push(`${path}.map: expected nonempty string`);
  if (!isId(r.patch)) errors.push(`${path}.patch: expected nonempty string`);
  if (!Array.isArray(r.bounds) || r.bounds.length !== 2 || !isXY(r.bounds[0]) || !isXY(r.bounds[1])) {
    errors.push(`${path}.bounds: expected [XY, XY]`);
  }
  if (!isInt(r.start)) errors.push(`${path}.start: expected int`);
  if (!isInt(r.end)) errors.push(`${path}.end: expected int`);
  if (!isNullableId(r.winner)) errors.push(`${path}.winner: expected string|null`);
  if (!Array.isArray(r.actors)) errors.push(`${path}.actors: expected Actor[]`);
  else r.actors.forEach((x, i) => checkActor(x, `${path}.actors[${i}]`, errors));
  if (!Array.isArray(r.casts)) errors.push(`${path}.casts: expected Cast[]`);
  else r.casts.forEach((x, i) => checkCast(x, `${path}.casts[${i}]`, errors));
  if (!Array.isArray(r.spans)) errors.push(`${path}.spans: expected Span[]`);
  else r.spans.forEach((x, i) => checkSpan(x, `${path}.spans[${i}]`, errors));
  if (!Array.isArray(r.samples)) errors.push(`${path}.samples: expected Sample[]`);
  else r.samples.forEach((x, i) => checkSample(x, `${path}.samples[${i}]`, errors));
  if (!Array.isArray(r.beats)) errors.push(`${path}.beats: expected Beat[]`);
  else r.beats.forEach((x, i) => checkBeat(x, `${path}.beats[${i}]`, errors));
  if (!Array.isArray(r.flags) || !r.flags.every(isId)) errors.push(`${path}.flags: expected string[]`);
}

function checkArm(arm, path, errors) {
  if (!checkExactKeys(arm, ['rounds', 'wins', 'series', 'essMilli'], path, errors)) return;
  if (!isNonNegInt(arm.rounds)) errors.push(`${path}.rounds: expected nonneg int`);
  if (!isNonNegInt(arm.wins)) errors.push(`${path}.wins: expected nonneg int`);
  if (isNonNegInt(arm.wins) && isNonNegInt(arm.rounds) && arm.wins > arm.rounds) {
    errors.push(`${path}: wins > rounds`);
  }
  if (!isNonNegInt(arm.series)) errors.push(`${path}.series: expected nonneg int`);
  if (!isNullableNonNegInt(arm.essMilli)) errors.push(`${path}.essMilli: expected nonneg int|null`);
}

function checkEffect(e, path, errors) {
  const keys = [
    'atMs',
    'policy',
    'treated',
    'control',
    'rawBp',
    'deltaBp',
    'ciBp',
    'status',
    'reasons'
  ];
  if (!checkExactKeys(e, keys, path, errors)) return;
  if (!isInt(e.atMs)) errors.push(`${path}.atMs: expected int`);
  if (!isId(e.policy)) errors.push(`${path}.policy: expected nonempty string`);
  checkArm(e.treated, `${path}.treated`, errors);
  checkArm(e.control, `${path}.control`, errors);
  if (!isNullableInt(e.rawBp)) errors.push(`${path}.rawBp: expected int|null`);
  if (!isNullableInt(e.deltaBp)) errors.push(`${path}.deltaBp: expected int|null`);
  if (e.ciBp !== null && !isXY(e.ciBp)) errors.push(`${path}.ciBp: expected [int,int]|null`);
  if (e.ciBp !== null && isXY(e.ciBp) && e.ciBp[0] > e.ciBp[1]) {
    errors.push(`${path}.ciBp: lower > upper`);
  }
  if (!EFFECT_STATUSES.has(e.status)) errors.push(`${path}.status: invalid enum`);
  if (!Array.isArray(e.reasons) || !e.reasons.every(isId)) {
    errors.push(`${path}.reasons: expected string[]`);
  }
  if (e.status === 'insufficient' && e.deltaBp !== null) {
    errors.push(`${path}: insufficient effect must not carry deltaBp`);
  }
}

function checkCall(c, path, errors) {
  if (!checkExactKeys(c, ['rule', 'action', 'lane', 'ms', 'support', 'exception', 'effect'], path, errors)) {
    return;
  }
  if (!isId(c.rule)) errors.push(`${path}.rule: expected nonempty string`);
  if (!isId(c.action)) errors.push(`${path}.action: expected nonempty string`);
  if (!isNullableId(c.lane)) errors.push(`${path}.lane: expected string|null`);
  if (!isNullableInt(c.ms)) errors.push(`${path}.ms: expected int|null`);
  if (c.support !== null) checkRef(c.support, `${path}.support`, errors);
  if (c.exception !== null) checkRef(c.exception, `${path}.exception`, errors);
  if (c.effect !== null) checkEffect(c.effect, `${path}.effect`, errors);
}

function checkBreakdown(b, path, errors) {
  const keys = [
    'bin',
    'start',
    'atRisk',
    'observable',
    'forward',
    'deep',
    'mixed',
    'pixel',
    'firstContact',
    'medianContactMs'
  ];
  if (!checkExactKeys(b, keys, path, errors)) return;
  if (!BINS.has(b.bin)) errors.push(`${path}.bin: invalid enum`);
  const nnFields = ['start', 'atRisk', 'observable', 'forward', 'deep', 'mixed', 'pixel', 'firstContact'];
  for (const f of nnFields) {
    if (!isNonNegInt(b[f])) errors.push(`${path}.${f}: expected nonneg int`);
  }
  if (!isNullableInt(b.medianContactMs)) errors.push(`${path}.medianContactMs: expected int|null`);

  // Breakdown invariants (§8.2): forward+deep+mixed = observable <= atRisk <= start; pixel <= deep
  if (nnFields.every((f) => isNonNegInt(b[f]))) {
    if (b.forward + b.deep + b.mixed !== b.observable) {
      errors.push(
        `${path}: invariant violated forward+deep+mixed (${b.forward + b.deep + b.mixed}) !== observable (${b.observable})`
      );
    }
    if (b.observable > b.atRisk) {
      errors.push(`${path}: invariant violated observable (${b.observable}) > atRisk (${b.atRisk})`);
    }
    if (b.atRisk > b.start) {
      errors.push(`${path}: invariant violated atRisk (${b.atRisk}) > start (${b.start})`);
    }
    if (b.pixel > b.deep) {
      errors.push(`${path}: invariant violated pixel (${b.pixel}) > deep (${b.deep})`);
    }
  }
}

function checkShift(s, path, errors) {
  if (!checkExactKeys(s, ['from', 'to', 'kind', 'n', 'refs'], path, errors)) return;
  if (!isNullableId(s.from)) errors.push(`${path}.from: expected string|null`);
  if (!isNullableId(s.to)) errors.push(`${path}.to: expected string|null`);
  if (!SHIFT_KINDS.has(s.kind)) errors.push(`${path}.kind: invalid enum`);
  if (!isNonNegInt(s.n)) errors.push(`${path}.n: expected nonneg int`);
  if (!Array.isArray(s.refs)) errors.push(`${path}.refs: expected Ref[]`);
  else s.refs.forEach((r, i) => checkRef(r, `${path}.refs[${i}]`, errors));
}

function checkWeapon(w, path, errors) {
  const keys = [
    'id',
    'team',
    'holder',
    'carriers',
    'rich',
    'low',
    'saved',
    'withWin',
    'withoutWin',
    'windows',
    'shifts',
    'contacts',
    'neverContact',
    'creditBins'
  ];
  if (!checkExactKeys(w, keys, path, errors)) return;
  if (!isId(w.id)) errors.push(`${path}.id: expected nonempty string`);
  checkSupport(w.team, `${path}.team`, errors);
  checkSupport(w.holder, `${path}.holder`, errors);
  if (!Array.isArray(w.carriers)) {
    errors.push(`${path}.carriers: expected Carrier[]`);
  } else {
    w.carriers.forEach((c, i) => {
      if (checkExactKeys(c, ['player', 'agent', 'n'], `${path}.carriers[${i}]`, errors)) {
        if (!isId(c.player)) errors.push(`${path}.carriers[${i}].player: expected string`);
        if (!isId(c.agent)) errors.push(`${path}.carriers[${i}].agent: expected string`);
        if (!isNonNegInt(c.n)) errors.push(`${path}.carriers[${i}].n: expected nonneg int`);
      }
    });
  }
  checkSupport(w.rich, `${path}.rich`, errors);
  checkSupport(w.low, `${path}.low`, errors);
  checkSupport(w.saved, `${path}.saved`, errors);
  checkSupport(w.withWin, `${path}.withWin`, errors);
  checkSupport(w.withoutWin, `${path}.withoutWin`, errors);
  if (!Array.isArray(w.windows)) {
    errors.push(`${path}.windows: expected Breakdown[]`);
  } else {
    w.windows.forEach((b, i) => checkBreakdown(b, `${path}.windows[${i}]`, errors));
    const threeBins = w.windows.filter((b) => b && (b.bin === '0-20' || b.bin === '20-40' || b.bin === '40+'));
    if (threeBins.length === 3 && isNonNegInt(w.neverContact)) {
      const startRef = threeBins[0].start;
      const totalFirstContacts = threeBins.reduce((acc, b) => acc + (b.firstContact ?? 0), 0);
      if (totalFirstContacts + w.neverContact !== startRef) {
        errors.push(
          `${path}: invariant violated sum(firstContact) (${totalFirstContacts}) + neverContact (${w.neverContact}) !== start (${startRef})`
        );
      }
    }
  }
  if (!Array.isArray(w.shifts)) errors.push(`${path}.shifts: expected Shift[]`);
  else w.shifts.forEach((s, i) => checkShift(s, `${path}.shifts[${i}]`, errors));
  if (!Array.isArray(w.contacts)) errors.push(`${path}.contacts: expected Ref[]`);
  else w.contacts.forEach((r, i) => checkRef(r, `${path}.contacts[${i}]`, errors));
  if (!isNonNegInt(w.neverContact)) errors.push(`${path}.neverContact: expected nonneg int`);
  if (!Array.isArray(w.creditBins)) {
    errors.push(`${path}.creditBins: expected CreditBin[]`);
  } else {
    w.creditBins.forEach((cb, i) => {
      if (checkExactKeys(cb, ['binStart', 'eligible', 'hits'], `${path}.creditBins[${i}]`, errors)) {
        if (!isNonNegInt(cb.binStart)) errors.push(`${path}.creditBins[${i}].binStart: expected nonneg int`);
        if (!isNonNegInt(cb.eligible)) errors.push(`${path}.creditBins[${i}].eligible: expected nonneg int`);
        if (!isNonNegInt(cb.hits)) errors.push(`${path}.creditBins[${i}].hits: expected nonneg int`);
        if (isNonNegInt(cb.hits) && isNonNegInt(cb.eligible) && cb.hits > cb.eligible) {
          errors.push(`${path}.creditBins[${i}]: hits > eligible`);
        }
      }
    });
  }
}

function checkMapRow(m, path, errors) {
  if (!checkExactKeys(m, ['map', 'matchN', 'gameN', 'wins', 'picks', 'bans', 'patch', 'setup'], path, errors)) {
    return;
  }
  if (!isId(m.map)) errors.push(`${path}.map: expected nonempty string`);
  if (!isNonNegInt(m.matchN)) errors.push(`${path}.matchN: expected nonneg int`);
  if (!isNonNegInt(m.gameN)) errors.push(`${path}.gameN: expected nonneg int`);
  if (!isNonNegInt(m.wins)) errors.push(`${path}.wins: expected nonneg int`);
  if (isNonNegInt(m.wins) && isNonNegInt(m.gameN) && m.wins > m.gameN) {
    errors.push(`${path}: wins > gameN`);
  }
  if (!isNullableNonNegInt(m.picks)) errors.push(`${path}.picks: expected nonneg int|null`);
  if (!isNullableNonNegInt(m.bans)) errors.push(`${path}.bans: expected nonneg int|null`);
  if (!isNullableId(m.patch)) errors.push(`${path}.patch: expected string|null`);
  checkSupport(m.setup, `${path}.setup`, errors);
}

/**
 * Validate a Query object.
 * @param {unknown} query
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateQuery(query) {
  const errors = [];
  checkQueryInternal(query, 'query', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a View v1 payload.
 * @param {unknown} view
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateView(view) {
  const errors = [];
  const keys = [
    'v',
    'mode',
    'corpus',
    'digest',
    'revision',
    'query',
    'scope',
    'marks',
    'profiles',
    'veto',
    'call',
    'exclusions'
  ];
  if (!checkExactKeys(view, keys, 'view', errors)) {
    return { ok: false, errors };
  }
  if (view.v !== 1) errors.push('view.v: expected 1');
  if (!MODES.has(view.mode)) errors.push('view.mode: invalid enum');
  if (!isId(view.corpus)) errors.push('view.corpus: expected nonempty string');
  if (!isId(view.digest)) errors.push('view.digest: expected nonempty string');
  if (!isNonNegInt(view.revision)) errors.push('view.revision: expected nonneg int');
  checkQueryInternal(view.query, 'view.query', errors);
  if (!SCOPES.has(view.scope)) errors.push('view.scope: invalid enum');
  if (!Array.isArray(view.marks)) errors.push('view.marks: expected Mark[]');
  else view.marks.forEach((m, i) => checkMark(m, `view.marks[${i}]`, errors));
  if (!Array.isArray(view.profiles)) errors.push('view.profiles: expected Weapon[]');
  else view.profiles.forEach((w, i) => checkWeapon(w, `view.profiles[${i}]`, errors));
  if (!Array.isArray(view.veto)) errors.push('view.veto: expected MapRow[]');
  else view.veto.forEach((m, i) => checkMapRow(m, `view.veto[${i}]`, errors));
  if (view.call !== null) checkCall(view.call, 'view.call', errors);
  if (!Array.isArray(view.exclusions)) {
    errors.push('view.exclusions: expected Exclusion[]');
  } else {
    view.exclusions.forEach((ex, i) => {
      if (checkExactKeys(ex, ['reason', 'n'], `view.exclusions[${i}]`, errors)) {
        if (!isId(ex.reason)) errors.push(`view.exclusions[${i}].reason: expected nonempty string`);
        if (!isNonNegInt(ex.n)) errors.push(`view.exclusions[${i}].n: expected nonneg int`);
      }
    });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a Replay v1 payload.
 * @param {unknown} replay
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateReplay(replay) {
  const errors = [];
  if (!checkExactKeys(replay, ['v', 'mode', 'corpus', 'digest', 'revision', 'round'], 'replay', errors)) {
    return { ok: false, errors };
  }
  if (replay.v !== 1) errors.push('replay.v: expected 1');
  if (!MODES.has(replay.mode)) errors.push('replay.mode: invalid enum');
  if (!isId(replay.corpus)) errors.push('replay.corpus: expected nonempty string');
  if (!isId(replay.digest)) errors.push('replay.digest: expected nonempty string');
  if (!isNonNegInt(replay.revision)) errors.push('replay.revision: expected nonneg int');
  checkRoundInternal(replay.round, 'replay.round', errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Validate an ErrorEnvelope v1 payload.
 * @param {unknown} err
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateError(err) {
  const errors = [];
  if (!checkExactKeys(err, ['v', 'code', 'revision', 'retryable'], 'error', errors)) {
    return { ok: false, errors };
  }
  if (err.v !== 1) errors.push('error.v: expected 1');
  if (!ERROR_CODES.has(err.code)) errors.push('error.code: invalid enum');
  if (!isNonNegInt(err.revision)) errors.push('error.revision: expected nonneg int');
  if (typeof err.retryable !== 'boolean') errors.push('error.retryable: expected boolean');
  return { ok: errors.length === 0, errors };
}

/**
 * Build a validated v1 ErrorEnvelope.
 * @param {string} code
 * @param {number} [revision=0]
 * @param {boolean} [retryable=false]
 */
export function makeErrorEnvelope(code, revision = 0, retryable = false) {
  const env = { v: 1, code, revision, retryable };
  const res = validateError(env);
  if (!res.ok) {
    throw new Error(`Invalid error envelope: ${res.errors.join('; ')}`);
  }
  return env;
}

export { checkMark, checkRoundInternal as checkRound, checkSupport, checkBreakdown, checkEffect };
