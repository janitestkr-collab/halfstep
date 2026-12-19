/**
 * Pure DOM-free scene resolver, strict event indexer, segment classifier,
 * rehearsal window calculator, and zero-spoiler frame projector (Halfstep v2 §§2–7, §9).
 * Zero runtime dependencies, zero local/ or node:* imports.
 */

export const MAX_INTERP_GAP_MS = 2000;
export const MAX_INTERP_SPEED_MPS = 9;
export const HOLLOW_HOLD_MS = 500;
export const DEFAULT_COMBAT_WINDOW_MS = 1200;
export const DEFAULT_DEATH_FADE_MS = 1200;
export const DEFAULT_TRAIL_WINDOW_MS = 3000;
export const DEFAULT_FOCAL_TRAIL_WINDOW_MS = 8000;

const FICTION_MAP_LABELS = Object.freeze({
  quarry: 'Quarry',
  foundry: 'Foundry',
  canal: 'Harbor',
});

const COMPATIBLE_DRILL_MAPS = new Set(['quarry', 'foundry', 'canal']);
const VALID_V1_LAYERS = new Set(['origin', 'hold', 'contact', 'estimate']);

function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Check whether an object carries a valid 2D finite coordinate pair.
 * @param {{ xy?: unknown } | null | undefined} sample
 * @returns {boolean}
 */
export function hasValidXy(sample) {
  return Boolean(
    sample
    && Array.isArray(sample.xy)
    && sample.xy.length === 2
    && Number.isFinite(sample.xy[0])
    && Number.isFinite(sample.xy[1])
  );
}

/**
 * Check whether a coordinate tuple [x, y] is valid.
 * @param {unknown} xy
 * @returns {boolean}
 */
function isValidCoordTuple(xy) {
  return Array.isArray(xy) && xy.length === 2 && Number.isFinite(xy[0]) && Number.isFinite(xy[1]);
}

/**
 * Map a canonical map ID to its display name.
 * Maps 'canal' -> 'Harbor' ONLY in 'fiction' mode; preserves catalog raw names in 'local' mode.
 * @param {string} mode
 * @param {string | null | undefined} mapId
 * @returns {string}
 */
export function displayMapName(mode, mapId) {
  if (mapId == null) return '';
  const raw = String(mapId);
  if (mode !== 'fiction') return raw;
  const key = raw.trim().toLowerCase();
  return FICTION_MAP_LABELS[key] ?? raw;
}

/**
 * Normalize raw hash/URL map input.
 * Normalizes 'harbor' -> 'canal' ONLY in 'fiction' mode while storing canonical 'canal'.
 * @param {string} mode
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function normalizeMapInput(mode, raw) {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (mode !== 'fiction') return trimmed;
  const lower = trimmed.toLowerCase();
  return lower === 'harbor' ? 'canal' : lower;
}

/**
 * Determine whether a round key belongs to a mark's supporting evidence or comparable exceptions.
 * @param {any} mark
 * @param {string | null | undefined} roundKey
 * @returns {'evidence' | 'exception' | 'none'}
 */
export function getMarkRoundRole(mark, roundKey) {
  if (!mark || !roundKey) return 'none';
  if (Array.isArray(mark.evidence) && mark.evidence.some((e) => e.round === roundKey)) return 'evidence';
  if (Array.isArray(mark.exceptions) && mark.exceptions.some((e) => e.round === roundKey)) return 'exception';
  return 'none';
}

/**
 * Check whether a mark's kind matches the active v1 query layer.
 * @param {any} mark
 * @param {string | null | undefined} layer
 * @returns {boolean}
 */
export function matchesLayerMark(mark, layer) {
  if (!mark) return false;
  if (layer === 'hold') {
    return mark.kind === 'forward' || mark.kind === 'deep' || mark.kind === 'hold' || mark.kind === 'mixed' || mark.kind === 'pixel';
  }
  if (layer === 'contact') return mark.kind === 'contact';
  if (layer === 'estimate') return mark.kind === 'estimate' || mark.kind === 'impact';
  return mark.kind === 'origin' || mark.kind === 'fan';
}

/**
 * Select the active mark strictly matching the requested query layer (never falling
 * back to a different-kind mark when the layer has zero matching marks).
 * @param {any} view
 * @param {string | null | undefined} selectedMarkKey
 * @param {string | null | undefined} [layer]
 * @returns {any | null}
 */
export function selectLayerMark(view, selectedMarkKey, layer = null) {
  const marks = view?.marks;
  if (!Array.isArray(marks) || marks.length === 0) return null;
  const targetLayer = layer ?? view?.query?.layer ?? 'origin';
  const existing = selectedMarkKey
    ? marks.find((m) => m.key === selectedMarkKey && matchesLayerMark(m, targetLayer))
    : null;
  return existing ?? marks.find((m) => matchesLayerMark(m, targetLayer)) ?? null;
}

/**
 * Validate and classify an active/compare replay pair against the active mark.
 * Only pairs two rounds when their keys differ AND one is supporting evidence while the other is an exception.
 *
 * @param {any} mark
 * @param {any} activeReplay
 * @param {any} compareReplay
 */
export function resolveEvidencePair(mark, activeReplay, compareReplay) {
  const activeRound = activeReplay?.round ?? null;
  const compareRound = compareReplay?.round ?? null;
  const activeKey = activeRound?.key ?? null;
  const compareKey = compareRound?.key ?? null;
  const activeRole = getMarkRoundRole(mark, activeKey);
  const compareRole = getMarkRoundRole(mark, compareKey);
  const distinct = Boolean(activeKey && compareKey && activeKey !== compareKey);
  const hasPair = distinct && (
    (activeRole === 'evidence' && compareRole === 'exception')
    || (activeRole === 'exception' && compareRole === 'evidence')
  );

  if (hasPair) {
    return {
      hasPair: true,
      activeRole,
      compareRole,
      evidenceRound: activeRole === 'evidence' ? activeRound : compareRound,
      exceptionRound: activeRole === 'exception' ? activeRound : compareRound,
      primaryRound: activeRound,
      pairedRound: compareRound,
    };
  }

  return {
    hasPair: false,
    activeRole,
    compareRole: 'none',
    evidenceRound: activeRole === 'evidence' ? activeRound : null,
    exceptionRound: activeRole === 'exception' ? activeRound : null,
    primaryRound: activeRound,
    pairedRound: null,
  };
}

/**
 * Resolve location-accurate zone name for a map and mark cell (Quarry / Foundry / Harbor).
 * @param {string} mode
 * @param {string | null | undefined} mapId
 * @param {any} [mark]
 * @returns {string}
 */
export function resolveLocationName(mode, mapId, mark = null) {
  if (mode !== 'fiction') {
    return displayMapName(mode, mapId) || 'Active cell';
  }
  const cell = mark?.cell;
  const isHold = matchesLayerMark(mark, 'hold');
  if (mapId === 'quarry') {
    if (cell && cell[0] === 2 && (cell[1] === 5 || cell[1] === 4)) return 'West Cut';
    if (cell && cell[0] >= 8 && cell[1] >= 6) return 'A Site';
    if (cell && cell[0] >= 8 && cell[1] <= 4) return 'B Site';
    if (cell && cell[0] >= 4 && cell[0] <= 7) return 'Central Islands';
    return isHold ? 'West Cut' : 'Quarry';
  }
  if (mapId === 'foundry') {
    if (cell && cell[0] <= 4 && cell[1] >= 4) return 'Kiln Walk';
    if (cell && cell[0] >= 7) return 'A Bay';
    return isHold ? 'Kiln Walk' : 'Foundry';
  }
  if (mapId === 'canal') {
    if (cell && cell[0] <= 3 && cell[1] >= 4) return 'Lock Gate';
    if (cell && cell[1] <= 3) return 'South Dock';
    return isHold ? 'Lock Gate' : 'Harbor';
  }
  return displayMapName(mode, mapId);
}

/**
 * Shared pure callout copy resolver for card, rehearsal drawer, drill B summary, and print brief.
 * Derives map-, cell-, layer-, and tie-accurate copy without altering v1 adapter JSON or digests.
 *
 * @param {any} state
 * @param {any} [view]
 * @param {any} [mark]
 */
export function resolveCalloutCopy(state, view = state?.view, mark = null) {
  const mode = state?.mode ?? view?.mode ?? 'fiction';
  const mapId = state?.query?.map ?? view?.query?.map ?? '';
  const layer = state?.query?.layer ?? view?.query?.layer ?? 'origin';
  const marks = Array.isArray(view?.marks) ? view.marks : [];
  const selectedMark = (mark && matchesLayerMark(mark, layer))
    ? mark
    : selectLayerMark(view, state?.selectedMarkKey, layer);
  const locationName = resolveLocationName(mode, mapId, selectedMark);
  const primaryLaneName = mode === 'fiction'
    ? (mapId === 'quarry' ? 'West Cut' : mapId === 'foundry' ? 'Kiln Walk' : mapId === 'canal' ? 'Lock Gate' : (displayMapName(mode, mapId) || 'lane'))
    : (displayMapName(mode, mapId) || 'lane');
  const drillSummaryB = `Changed conditions: deep hold, ${primaryLaneName} smoke, earlier flash (scripted pair).`;
  const rawAction = view?.call?.action ?? null;
  const rule = view?.call?.rule ?? null;
  const withheldAction = 'Review supporting clips before committing utility';

  if (!view || !selectedMark) {
    return {
      locationName,
      primaryLaneName,
      isTopTie: false,
      tiedLocations: [],
      action: (rule === 'comp-utility-missing' || rawAction === 'No matching utility in this comp')
        ? 'No matching utility in this comp'
        : withheldAction,
      drillSummaryB,
    };
  }

  const originMarks = marks.filter((m) => m.kind === 'origin');
  const isTopTie = originMarks.length >= 2
    && originMarks[0].stat.hits > 0
    && originMarks[0].stat.hits === originMarks[1].stat.hits
    && (selectedMark.key === originMarks[0].key || selectedMark.key === originMarks[1].key);
  const tiedLocations = isTopTie
    ? [
        resolveLocationName(mode, mapId, originMarks[0]),
        resolveLocationName(mode, mapId, originMarks[1]),
      ]
    : [];

  if (mode !== 'fiction' || !view.call) {
    return {
      locationName,
      primaryLaneName,
      isTopTie,
      tiedLocations,
      action: rawAction ?? withheldAction,
      drillSummaryB,
    };
  }

  let action;
  if (rule === 'comp-utility-missing' || rawAction === 'No matching utility in this comp') {
    action = 'No matching utility in this comp';
  } else if (layer === 'hold') {
    if (state?.selfScout || rule === 'self-scout-forward-hold') {
      action = 'Vary early forward hold timing after first repetition';
    } else if (typeof rawAction === 'string' && rawAction.toLowerCase().includes('recon')) {
      action = `Rehearse recon sweep before ${locationName} contact`;
    } else {
      action = `Hold flash before ${locationName} contact`;
    }
  } else {
    const isPrimaryMark = Boolean(originMarks[0] && originMarks[0].key === selectedMark.key);
    if (isTopTie) {
      const [locA, locB] = tiedLocations;
      if (state?.selfScout || rule === 'self-scout-prep-origin') {
        action = locA && locB && locA !== locB
          ? `Vary ${locA} & ${locB} prep anchor on second repetition`
          : `Vary ${locationName} prep anchor on second repetition`;
      } else {
        action = locA && locB && locA !== locB
          ? `Check ${locA} & ${locB}`
          : `Check ${locationName} (${selectedMark.stat.hits}/${selectedMark.stat.eligible})`;
      }
    } else if (isPrimaryMark) {
      if (state?.selfScout || rule === 'self-scout-prep-origin') {
        action = `Vary ${locationName} prep anchor on second repetition`;
      } else if (mapId === 'quarry' && locationName === 'West Cut') {
        action = 'Clear West before entry';
      } else {
        action = `Clear ${locationName} before entry`;
      }
    } else {
      action = `${locationName} \u00B7 ${selectedMark.stat.observed} obs (${selectedMark.stat.series} series)`;
    }
  }

  return {
    locationName,
    primaryLaneName,
    isTopTie,
    tiedLocations,
    action,
    drillSummaryB,
  };
}

/**
 * Binary search for the largest index i with arr[i].ms <= tMs.
 * @param {Array<{ ms: number }>} arr
 * @param {number} tMs
 * @returns {number}
 */
export function findSampleIndex(arr, tMs) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].ms <= tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Single source of truth for segment continuity vs genuine telemetry gap vs non-gap breaks (§7).
 * Handles local/replay.mjs gap:true on valid post-gap re-entry samples cleanly:
 * - Incoming (prev -> reentryWithXy): gap with reentryAtB=true.
 * - Outgoing (reentryWithXy -> next): evaluated normally as a fresh continuous span.
 *
 * @param {any} a
 * @param {any} b
 * @param {{
 *   observedOnly?: boolean,
 *   deathMs?: number | null,
 *   reviveMs?: number | null,
 *   plantMs?: number | null,
 *   roundEndMs?: number | null,
 *   phaseChanges?: number[],
 *   isOccluded?: (prev: any, next: any) => boolean,
 * }} [context]
 */
export function classifySegment(a, b, context = {}) {
  const mk = (continuous, isGap, kind, reason, extra = {}) => ({
    continuous,
    isGap,
    kind,
    reason,
    dtMs: extra.dtMs ?? null,
    distM: extra.distM ?? null,
    speedMps: extra.speedMps ?? null,
    reentryAtB: Boolean(extra.reentryAtB),
  });

  if (!a) return mk(false, false, 'break', 'before_first_sample');
  if (!b) return mk(false, false, 'break', 'after_last_sample');

  const dtMs = b.ms - a.ms;
  if (!Number.isFinite(dtMs)) return mk(false, false, 'break', 'invalid_timestamp');
  if (dtMs === 0) return mk(false, false, 'break', 'duplicate_timestamp', { dtMs: 0 });
  if (dtMs < 0) return mk(false, false, 'break', 'non_monotonic', { dtMs });

  // Life-state boundaries (never fabricated as telemetry gaps)
  if (a.alive === false && b.alive === true) {
    return mk(false, false, 'break', 'revive', { dtMs });
  }
  if (a.alive === false || b.alive === false) {
    return mk(false, false, 'break', 'death', { dtMs });
  }
  if (context.deathMs != null && ((a.ms < context.deathMs && b.ms >= context.deathMs) || a.ms >= context.deathMs)) {
    return mk(false, false, 'break', 'death', { dtMs });
  }
  if (context.reviveMs != null && a.ms < context.reviveMs && b.ms >= context.reviveMs) {
    return mk(false, false, 'break', 'revive', { dtMs });
  }
  if (a.alive !== true || b.alive !== true) {
    return mk(false, false, 'break', 'unknown_life', { dtMs });
  }

  // Structural / phase boundaries (never fabricated as telemetry gaps)
  if (a.ms < 0 && b.ms >= 0) {
    return mk(false, false, 'break', 'barrier_boundary', { dtMs });
  }
  if (a.phase && b.phase && a.phase !== b.phase) {
    return mk(false, false, 'break', 'phase_boundary', { dtMs });
  }
  if (context.plantMs != null && a.ms < context.plantMs && b.ms >= context.plantMs) {
    return mk(false, false, 'break', 'plant_boundary', { dtMs });
  }
  if (Array.isArray(context.phaseChanges)) {
    for (const boundaryMs of context.phaseChanges) {
      if (Number.isFinite(boundaryMs) && a.ms < boundaryMs && b.ms >= boundaryMs) {
        return mk(false, false, 'break', 'phase_boundary', { dtMs });
      }
    }
  }
  if (context.roundEndMs != null && (a.ms >= context.roundEndMs || b.ms > context.roundEndMs)) {
    return mk(false, false, 'break', 'round_ended', { dtMs });
  }

  const aValid = hasValidXy(a);
  const bValid = hasValidXy(b);

  // Genuine telemetry gaps during confirmed alive phase
  if (!aValid || !bValid) {
    const explicit = Boolean((!aValid && a.gap) || (!bValid && b.gap));
    return mk(false, true, 'gap', explicit ? 'explicit_gap' : 'missing_xy', { dtMs });
  }
  if (b.gap) {
    return mk(false, true, 'gap', dtMs > MAX_INTERP_GAP_MS ? 'gap_exceeded' : 'explicit_gap', {
      dtMs,
      reentryAtB: true,
    });
  }
  if (dtMs > MAX_INTERP_GAP_MS) {
    return mk(false, true, 'gap', 'gap_exceeded', { dtMs });
  }

  // Non-gap display / kinematic / visibility guards
  if (context.observedOnly) {
    return mk(false, false, 'break', 'observed_only', { dtMs });
  }

  const distMm = Math.hypot(b.xy[0] - a.xy[0], b.xy[1] - a.xy[1]);
  const distM = distMm / 1000;
  const speedMps = distMm / dtMs;
  if (speedMps > MAX_INTERP_SPEED_MPS) {
    return mk(false, false, 'break', 'speed_outlier', { dtMs, distM, speedMps });
  }

  if (typeof context.isOccluded === 'function' && context.isOccluded(a, b)) {
    return mk(false, false, 'break', 'occluded', { dtMs, distM, speedMps });
  }

  return mk(true, false, 'continuous', 'continuous', { dtMs, distM, speedMps });
}

function normalizeBeatKind(rawType) {
  const t = String(rawType ?? '').trim();
  if (t === 'kill' || t === 'player-killed-player') return 'kill';
  if (t === 'damage' || t === 'player-damaged-player') return 'damage';
  if (t === 'round-ended-freezetime' || t === 'barrier') return 'barrier';
  if (t === 'spike-planted' || t === 'plant' || t === 'player-completed-plantBomb') return 'plant';
  if (t === 'team-won-round' || t === 'round-end' || t === 'end') return 'end';
  return t || 'beat';
}

function verbForKind(kind) {
  if (kind === 'kill') return 'kill';
  if (kind === 'damage') return 'hit';
  if (kind === 'cast') return 'cast';
  if (kind === 'pickup') return 'pickup';
  if (kind === 'barrier') return 'barrier';
  if (kind === 'plant') return 'plant';
  if (kind === 'end') return 'end';
  return kind;
}

function buildDistanceFields(xy, victim) {
  if (!isValidCoordTuple(xy) || !isValidCoordTuple(victim)) {
    return { distanceMm: null, distanceM: null, distanceLabel: null, hasVector: false };
  }
  const distanceMm = Math.hypot(victim[0] - xy[0], victim[1] - xy[1]);
  const distanceM = distanceMm / 1000;
  return {
    distanceMm,
    distanceM,
    distanceLabel: `${distanceM.toFixed(1)} m`,
    hasVector: true,
  };
}

/**
 * Merge casts, beats, justified mid-round span starts, and external drill cues
 * into a single deterministic, deduplicated, strictly ordered event index (§7).
 *
 * @param {any} round
 * @param {Array<any>} [cues]
 * @param {{ source?: string }} [options]
 */
export function buildEventIndex(round, cues = [], options = {}) {
  if (!round) {
    return {
      source: options.source ?? 'evidence',
      roundKey: '',
      events: [],
      byKey: new Map(),
      ticks: [],
      tickMs: [],
      deathByPlayer: new Map(),
      plantMs: null,
      endMs: null,
      winner: null,
    };
  }

  const source = options.source ?? 'evidence';
  const roundKey = String(round.key ?? '');
  const rawEntries = [];

  // 1) Casts
  const casts = Array.isArray(round.casts) ? round.casts : [];
  for (let i = 0; i < casts.length; i += 1) {
    const c = casts[i];
    if (!c?.ref || !Number.isFinite(c.ref.ms)) continue;
    const ms = Math.trunc(c.ref.ms);
    const ordinal = Number.isFinite(c.ref.ordinal) ? Math.trunc(c.ref.ordinal) : i;
    const eventId = c.ref.event ?? null;
    const ability = c.ability ?? null;
    const isAnalyticalQa = ability === 'shard-lob' || c.zone?.model === 'analytical-freefall-qa';
    rawEntries.push({
      originType: 'cast',
      kind: 'cast',
      verb: 'cast',
      ms,
      ordinal,
      eventId,
      stableId: `cast:${eventId ?? i}:${c.ref.subject ?? ''}:${ability ?? ''}`,
      subject: c.ref.subject ?? null,
      target: null,
      source: ability,
      weaponLabel: ability ?? 'Ability unknown',
      agent: c.agent ?? null,
      phase: c.phase ?? 'live',
      xy: isValidCoordTuple(c.pose?.xy) ? [c.pose.xy[0], c.pose.xy[1]] : null,
      victim: isValidCoordTuple(c.zone?.center) ? [c.zone.center[0], c.zone.center[1]] : null,
      distanceMm: null,
      distanceM: null,
      distanceLabel: null,
      hasVector: false,
      isDirectedKill: false,
      isAnalyticalQa,
      label: null,
      corroboratedDamageId: null,
      raw: c,
    });
  }

  // 2) Beats (structural, damage, kill)
  const beats = Array.isArray(round.beats) ? round.beats : [];
  for (let i = 0; i < beats.length; i += 1) {
    const b = beats[i];
    if (!b?.ref || !Number.isFinite(b.ref.ms)) continue;
    const ms = Math.trunc(b.ref.ms);
    const ordinal = Number.isFinite(b.ref.ordinal) ? Math.trunc(b.ref.ordinal) : i;
    const kind = normalizeBeatKind(b.type);
    const eventId = b.ref.event ?? null;
    const xy = isValidCoordTuple(b.xy) ? [b.xy[0], b.xy[1]] : null;
    const victim = isValidCoordTuple(b.victim) ? [b.victim[0], b.victim[1]] : null;
    const dist = (kind === 'damage' || kind === 'kill')
      ? buildDistanceFields(xy, victim)
      : { distanceMm: null, distanceM: null, distanceLabel: null, hasVector: false };
    const weapon = b.source ?? null;
    const isAnalyticalQa = weapon === 'shard-lob' || eventId === 'beat-analytical-hit';
    const isDirectedKill = kind === 'kill' && Boolean(b.ref.subject && b.target);
    rawEntries.push({
      originType: 'beat',
      kind,
      verb: verbForKind(kind),
      ms,
      ordinal,
      eventId,
      stableId: `beat:${kind}:${eventId ?? i}:${b.ref.subject ?? ''}:${b.target ?? ''}`,
      subject: b.ref.subject ?? null,
      target: b.target ?? null,
      source: weapon,
      weaponLabel: weapon ?? 'Weapon unknown',
      agent: null,
      phase: b.phase ?? 'live',
      xy,
      victim,
      ...dist,
      isDirectedKill,
      isAnalyticalQa,
      label: null,
      corroboratedDamageId: null,
      raw: b,
    });
  }

  // 3) Justified mid-round weapon shift starts (exclude barrier/carry opening inventory)
  const spans = Array.isArray(round.spans) ? round.spans : [];
  for (let i = 0; i < spans.length; i += 1) {
    const s = spans[i];
    if (!s || !Number.isFinite(s.start)) continue;
    const isMidRoundShift = s.basis === 'pickup' || (s.start > 0 && s.basis !== 'barrier' && s.basis !== 'carry');
    if (!isMidRoundShift) continue;
    const ms = Math.trunc(s.start);
    rawEntries.push({
      originType: 'span',
      kind: 'pickup',
      verb: 'pickup',
      ms,
      ordinal: Number.isFinite(s.ordinal) ? Math.trunc(s.ordinal) : 0,
      eventId: `span:${s.player}:${s.weapon}:${ms}`,
      stableId: `span:${s.player}:${s.weapon}:${ms}:${i}`,
      subject: s.player ?? null,
      target: s.from ?? null,
      source: s.weapon ?? null,
      weaponLabel: s.weapon ?? 'Weapon unknown',
      agent: s.agent ?? null,
      phase: ms < 0 ? 'prep' : 'live',
      xy: null,
      victim: null,
      distanceMm: null,
      distanceM: null,
      distanceLabel: null,
      hasVector: false,
      isDirectedKill: false,
      isAnalyticalQa: false,
      basis: s.basis,
      label: null,
      corroboratedDamageId: null,
      raw: s,
    });
  }

  // 4) Drill cues (scripted effect ends, defuse milestones, etc.)
  // Attach labels to existing same-ms cast/beat instead of duplicating rows (§7)
  const cueList = Array.isArray(cues) ? cues : [];
  for (let i = 0; i < cueList.length; i += 1) {
    const cue = cueList[i];
    if (!cue || !Number.isFinite(cue.ms)) continue;
    const ms = Math.trunc(cue.ms);
    const existingSameMs = rawEntries.find(
      (e) => e.ms === ms && e.kind !== 'barrier' && e.kind !== 'end'
    );
    if (existingSameMs) {
      if (cue.label && !existingSameMs.label) {
        existingSameMs.label = cue.label;
      }
      continue;
    }
    const ordinal = Number.isFinite(cue.ordinal) ? Math.trunc(cue.ordinal) : i;
    const kind = normalizeBeatKind(cue.kind ?? cue.type ?? 'cue');
    const eventId = cue.event ?? cue.id ?? null;
    const xy = isValidCoordTuple(cue.xy) ? [cue.xy[0], cue.xy[1]] : null;
    const victim = isValidCoordTuple(cue.victim) ? [cue.victim[0], cue.victim[1]] : null;
    const dist = (kind === 'damage' || kind === 'kill')
      ? buildDistanceFields(xy, victim)
      : { distanceMm: null, distanceM: null, distanceLabel: null, hasVector: false };
    rawEntries.push({
      originType: 'cue',
      kind,
      verb: verbForKind(kind),
      ms,
      ordinal,
      eventId,
      stableId: `cue:${kind}:${eventId ?? i}:${cue.subject ?? ''}:${cue.target ?? ''}`,
      subject: cue.subject ?? null,
      target: cue.target ?? null,
      source: cue.source ?? null,
      weaponLabel: cue.source ?? 'Weapon unknown',
      agent: cue.agent ?? null,
      phase: cue.phase ?? (ms < 0 ? 'prep' : 'live'),
      xy,
      victim,
      ...dist,
      isDirectedKill: kind === 'kill' && Boolean(cue.subject && cue.target),
      isAnalyticalQa: false,
      label: cue.label ?? null,
      defaultCue: Boolean(cue.defaultCue),
      corroboratedDamageId: null,
      raw: cue,
    });
  }

  // Strict sort: (ms, ordinal, stableId)
  rawEntries.sort((a, b) => (
    (a.ms - b.ms)
    || (a.ordinal - b.ordinal)
    || compareStrings(a.stableId, b.stableId)
  ));

  // Deduplicate exact same non-null eventId entries
  const seenEventIds = new Map();
  const deduped = [];
  for (const entry of rawEntries) {
    if (entry.eventId != null) {
      const dedupKey = `${entry.eventId}|${entry.kind}`;
      const existing = seenEventIds.get(dedupKey);
      if (existing) {
        if (!existing.label && entry.label) existing.label = entry.label;
        continue;
      }
      seenEventIds.set(dedupKey, entry);
    }
    deduped.push(entry);
  }

  // Coalesce corroborated damage + kill pairs (same ms, explicit shooter, victim, and weapon)
  const droppedDamageIndexes = new Set();
  for (let i = 0; i < deduped.length; i += 1) {
    const k = deduped[i];
    if (k.kind !== 'kill') continue;
    if (!k.subject || !k.target || !k.source) continue;
    for (let j = 0; j < deduped.length; j += 1) {
      if (j === i || droppedDamageIndexes.has(j)) continue;
      const d = deduped[j];
      if (d.kind !== 'damage' || d.isAnalyticalQa) continue;
      if (d.ms !== k.ms) continue;
      if (d.subject === k.subject && d.target === k.target && d.source === k.source) {
        droppedDamageIndexes.add(j);
        k.corroboratedDamageId = d.eventId ?? d.stableId;
        break;
      }
    }
  }

  const events = [];
  const byKey = new Map();
  const keyCounts = new Map();
  const deathByPlayer = new Map();
  const tickMap = new Map();
  let plantMs = null;
  let endMs = null;

  for (let i = 0; i < deduped.length; i += 1) {
    if (droppedDamageIndexes.has(i)) continue;
    const ev = deduped[i];
    const baseKey = [
      source,
      roundKey,
      ev.ms,
      ev.ordinal,
      ev.kind,
      ev.eventId ?? '',
      ev.subject ?? '',
      ev.target ?? '',
    ].join('|');
    const dupCount = keyCounts.get(baseKey) ?? 0;
    keyCounts.set(baseKey, dupCount + 1);
    const key = dupCount === 0 ? baseKey : `${baseKey}#${dupCount}`;

    const finalized = { ...ev, key };
    events.push(finalized);
    byKey.set(key, finalized);

    // Record confirmed death once per victim (damage NEVER sets death)
    if (finalized.kind === 'kill' && finalized.target && !deathByPlayer.has(finalized.target)) {
      deathByPlayer.set(finalized.target, {
        ms: finalized.ms,
        ordinal: finalized.ordinal,
        key: finalized.key,
        killer: finalized.subject,
        weapon: finalized.source,
        xy: finalized.victim,
      });
    }
    if (finalized.kind === 'plant' && plantMs === null) {
      plantMs = finalized.ms;
    }
    if (finalized.kind === 'end' && endMs === null) {
      endMs = finalized.ms;
    }

    let tick = tickMap.get(finalized.ms);
    if (!tick) {
      tick = { ms: finalized.ms, eventKeys: [], kinds: [] };
      tickMap.set(finalized.ms, tick);
    }
    tick.eventKeys.push(key);
    if (!tick.kinds.includes(finalized.kind)) {
      tick.kinds.push(finalized.kind);
    }
  }

  const ticks = [...tickMap.values()].sort((a, b) => a.ms - b.ms);
  const tickMs = ticks.map((t) => t.ms);

  return {
    source,
    roundKey,
    events,
    byKey,
    ticks,
    tickMs,
    deathByPlayer,
    plantMs,
    endMs: endMs ?? (Number.isFinite(round.end) ? Math.trunc(round.end) : null),
    winner: round.winner ?? null,
  };
}

/**
 * Check whether a normalized v1 Query is compatible with the default synthetic 5v5 drill (§2).
 * @param {any} q
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function isQueryCompatibleForDrill(q) {
  if (!q) return { ok: false, reason: 'no_query' };
  if (!COMPATIBLE_DRILL_MAPS.has(q.map)) return { ok: false, reason: 'incompatible_map' };
  if (q.team !== 'northline') return { ok: false, reason: 'incompatible_team' };
  if (!Array.isArray(q.sides) || q.sides.length !== 1 || q.sides[0] !== 'defender') {
    return { ok: false, reason: 'incompatible_side' };
  }
  if (q.layer === 'estimate') return { ok: false, reason: 'incompatible_layer' };
  if (
    (q.opponents?.length ?? 0) > 0
    || (q.patches?.length ?? 0) > 0
    || (q.players?.length ?? 0) > 0
    || (q.agents?.length ?? 0) > 0
    || (q.comp?.length ?? 0) > 0
    || (q.polygon?.length ?? 0) > 0
    || Boolean(q.samePlayer)
    || (q.bin && q.bin !== 'all')
    || q.model != null
  ) {
    return { ok: false, reason: 'detail_filter' };
  }
  if ((q.weapons?.length ?? 0) > 0 && !(q.weapons.length === 1 && q.weapons[0] === 'long-rifle')) {
    return { ok: false, reason: 'incompatible_weapon' };
  }
  if ((q.abilities?.length ?? 0) > 0 && !(q.abilities.length === 1 && q.abilities[0] === 'wire-anchor')) {
    return { ok: false, reason: 'incompatible_ability' };
  }
  return { ok: true, reason: null };
}

/**
 * Evaluate whether the current state + adapter is eligible to render a scripted 5v5 drill (§2).
 * Never calls adapter.getDrillPair in local mode.
 *
 * @param {any} state
 * @param {any} adapter
 * @returns {{ eligible: boolean, reason: string | null }}
 */
export function checkDrillCompatibility(state, adapter) {
  const mode = state?.mode ?? adapter?.mode ?? 'fiction';
  if (mode !== 'fiction') return { eligible: false, reason: 'local_mode' };
  if (typeof adapter?.getDrillPair !== 'function') return { eligible: false, reason: 'no_drill_provider' };
  if (state?.expired || state?.error?.code === 'EXPIRED') return { eligible: false, reason: 'expired' };
  if (state?.error) return { eligible: false, reason: 'error' };
  if (state?.loading || !state?.view) return { eligible: false, reason: 'no_view' };
  if (!Array.isArray(state.view.marks) || state.view.marks.length === 0) {
    return { eligible: false, reason: 'empty_cohort' };
  }
  if (state.observedOnly) return { eligible: false, reason: 'observed_only' };

  const queryCheck = isQueryCompatibleForDrill(state.query);
  return { eligible: queryCheck.ok, reason: queryCheck.reason };
}

function buildAggregateLabel(view, selectedMarkKey, layer = null) {
  if (!view || !Array.isArray(view.marks) || view.marks.length === 0) {
    return '0 eligible rounds';
  }
  const mark = selectLayerMark(view, selectedMarkKey, layer);
  const eligible = mark?.stat?.eligible ?? 0;
  return `${eligible} eligible rounds`;
}

/**
 * Resolve the single active tactical scene (drill vs evidence) fail-closed (§2 & §9).
 * Never mutates state or query.layer.
 *
 * @param {any} state
 * @param {any} adapter
 */
export function resolveScene(state, adapter) {
  const mode = state?.mode ?? adapter?.mode ?? 'fiction';
  const rawLayer = state?.query?.layer ?? 'origin';
  const layer = VALID_V1_LAYERS.has(rawLayer) ? rawLayer : 'origin';
  const mapId = state?.query?.map ?? '';
  const displayMap = displayMapName(mode, mapId);

  const emptyScene = (status, fallbackReason, source = 'none') => ({
    status,
    source,
    mode,
    layer,
    mapId,
    displayMap,
    drillVariant: null,
    drillEligible: false,
    primary: null,
    paired: null,
    primaryRound: null,
    pairedRound: null,
    cues: [],
    pairedCues: [],
    primaryEvents: null,
    pairedEvents: null,
    primaryRole: 'none',
    pairedRole: 'none',
    hasComparePair: false,
    clipLabel: '',
    pairedClipLabel: null,
    aggregateLabel: buildAggregateLabel(state?.view, state?.selectedMarkKey, layer),
    fallbackReason,
  });

  if (!state || state.expired || state.error?.code === 'EXPIRED') {
    return emptyScene('expired', 'expired');
  }
  if (state.error) {
    return emptyScene('error', 'error');
  }
  if (state.loading || !state.view) {
    return emptyScene(state.loading ? 'loading' : 'empty', state.loading ? 'loading' : 'no_view');
  }
  if (!Array.isArray(state.view.marks) || state.view.marks.length === 0) {
    return emptyScene('empty', 'empty_cohort');
  }

  const compat = checkDrillCompatibility(state, adapter);
  let fallbackReason = null;

  if (state.source === 'drill' && compat.eligible) {
    const pair = adapter.getDrillPair(mapId);
    if (pair?.a?.round && pair?.b?.round) {
      const variant = state.drillVariant === 'b' ? 'b' : 'a';
      const primaryDrill = variant === 'b' ? pair.b : pair.a;
      const pairedDrill = variant === 'b' ? pair.a : pair.b;
      const primaryCues = Array.isArray(primaryDrill.cues)
        ? primaryDrill.cues
        : (Array.isArray(primaryDrill.cues?.beats) ? primaryDrill.cues.beats : []);
      const pairedCues = Array.isArray(pairedDrill.cues)
        ? pairedDrill.cues
        : (Array.isArray(pairedDrill.cues?.beats) ? pairedDrill.cues.beats : []);

      return {
        status: 'ready',
        source: 'drill',
        mode,
        layer,
        mapId,
        displayMap,
        drillVariant: variant,
        drillEligible: true,
        primary: primaryDrill,
        paired: pairedDrill,
        primaryRound: primaryDrill.round,
        pairedRound: pairedDrill.round,
        cues: primaryCues,
        pairedCues,
        primaryEvents: buildEventIndex(primaryDrill.round, primaryCues, { source: 'drill' }),
        pairedEvents: buildEventIndex(pairedDrill.round, pairedCues, { source: 'drill' }),
        primaryRole: 'drill',
        pairedRole: 'drill',
        hasComparePair: Boolean(pairedDrill?.round && pairedDrill.round.key !== primaryDrill.round.key),
        clipLabel: variant === 'b' ? '5v5 drill B' : '5v5 drill A',
        pairedClipLabel: variant === 'b' ? '5v5 drill A' : '5v5 drill B',
        aggregateLabel: buildAggregateLabel(state.view, state.selectedMarkKey, layer),
        fallbackReason: null,
      };
    }
    fallbackReason = 'no_drill_pair';
  } else if (state.source === 'drill') {
    fallbackReason = compat.reason;
  }

  // Fallback to verified evidence replay
  const activeMark = selectLayerMark(state.view, state.selectedMarkKey, layer);
  const pair = resolveEvidencePair(activeMark, state.activeReplay, state.compareReplay);
  const primaryRound = pair.primaryRound;
  const pairedRound = pair.hasPair ? pair.pairedRound : null;
  if (!primaryRound) {
    return emptyScene('empty', fallbackReason ?? 'no_replay', 'evidence');
  }

  const primary = {
    id: primaryRound.key,
    round: primaryRound,
    cues: [],
    aimKeys: [],
    volumes: [],
  };
  const paired = pairedRound
    ? {
        id: pairedRound.key,
        round: pairedRound,
        cues: [],
        aimKeys: [],
        volumes: [],
      }
    : null;

  return {
    status: 'ready',
    source: 'evidence',
    mode,
    layer,
    mapId,
    displayMap,
    drillVariant: null,
    drillEligible: compat.eligible,
    primary,
    paired,
    primaryRound,
    pairedRound,
    cues: [],
    pairedCues: [],
    primaryEvents: buildEventIndex(primaryRound, [], { source: 'evidence' }),
    pairedEvents: pairedRound ? buildEventIndex(pairedRound, [], { source: 'evidence' }) : null,
    primaryRole: pair.activeRole,
    pairedRole: pair.compareRole,
    hasComparePair: pair.hasPair,
    clipLabel: `Evidence R${primaryRound.number}`,
    pairedClipLabel: pairedRound ? `Evidence R${pairedRound.number}` : null,
    aggregateLabel: buildAggregateLabel(state.view, state.selectedMarkKey, layer),
    fallbackReason,
  };
}

/**
 * Resolve initial/target timestamp for a scene with strict priority (§9):
 * explicit beat -> evidence ms -> holder first contact -> barrier / round start.
 *
 * @param {any} scene
 * @param {any} [mark]
 * @param {any} [ref]
 * @param {{ selectedBeatKey?: string | null, weapon?: string | null, focalId?: string | null }} [options]
 */
export function resolveCue(scene, mark = null, ref = null, options = {}) {
  const round = scene?.primaryRound ?? scene?.primary?.round ?? null;
  if (!round) {
    return { ms: 0, reason: 'none', beatKey: null, event: null };
  }

  const startMs = Math.trunc(round.start ?? 0);
  const endMs = Math.trunc(round.end ?? 0);
  const clampMs = (ms) => Math.min(endMs, Math.max(startMs, Math.trunc(ms)));
  const index = scene.primaryEvents ?? buildEventIndex(round, scene.cues ?? [], { source: scene.source ?? 'evidence' });

  // 1) Explicit beat selection (by key or explicit ref.event)
  if (options.selectedBeatKey && index.byKey.has(options.selectedBeatKey)) {
    const ev = index.byKey.get(options.selectedBeatKey);
    return { ms: clampMs(ev.ms), reason: 'explicit_beat', beatKey: ev.key, event: ev };
  }
  if (ref?.key && index.byKey.has(ref.key)) {
    const ev = index.byKey.get(ref.key);
    return { ms: clampMs(ev.ms), reason: 'explicit_beat', beatKey: ev.key, event: ev };
  }
  if (ref?.event) {
    const matched = index.events.find((e) => e.eventId === ref.event);
    if (matched) {
      return { ms: clampMs(matched.ms), reason: 'explicit_beat', beatKey: matched.key, event: matched };
    }
  }

  // 2) Evidence reference timestamp (only when ref belongs to the active round)
  if (ref && Number.isFinite(ref.ms) && (!ref.round || ref.round === round.key)) {
    const targetMs = clampMs(ref.ms);
    const matched = index.events.find(
      (e) => e.ms === targetMs && (!ref.subject || e.subject === ref.subject)
    ) ?? null;
    return { ms: targetMs, reason: 'evidence_ms', beatKey: matched?.key ?? null, event: matched };
  }
  if (mark && Array.isArray(mark.evidence)) {
    const sameRoundRef = mark.evidence.find((e) => e.round === round.key && Number.isFinite(e.ms));
    if (sameRoundRef) {
      const targetMs = clampMs(sameRoundRef.ms);
      const matched = index.events.find(
        (e) => (sameRoundRef.event && e.eventId === sameRoundRef.event) || e.ms === targetMs
      ) ?? null;
      return { ms: targetMs, reason: 'evidence_ms', beatKey: matched?.key ?? null, event: matched };
    }
  }

  // 2b) Drill default cue when in drill mode with no explicit beat/evidence override
  if (scene.source === 'drill') {
    const drillDefaultMs = scene.primary?.cues?.defaultCueMs ?? scene.primary?.defaultCueMs;
    if (Number.isFinite(drillDefaultMs)) {
      return { ms: clampMs(drillDefaultMs), reason: 'drill_cue', beatKey: null, event: null };
    }
    const defaultCueEv = index.events.find((e) => e.defaultCue);
    if (defaultCueEv) {
      return { ms: clampMs(defaultCueEv.ms), reason: 'drill_cue', beatKey: defaultCueEv.key, event: defaultCueEv };
    }
  }

  // 3) Holder first contact (non-analytical-QA damage or kill)
  const holderIds = new Set(
    (round.spans ?? [])
      .filter((s) => !options.weapon || s.weapon === options.weapon)
      .map((s) => s.player)
  );
  const firstContact = index.events.find((e) => {
    if (e.isAnalyticalQa) return false;
    if (e.kind !== 'damage' && e.kind !== 'kill') return false;
    if (options.focalId) return e.subject === options.focalId;
    if (options.weapon && e.source === options.weapon) return true;
    return e.subject != null && holderIds.has(e.subject);
  });
  if (firstContact) {
    return { ms: clampMs(firstContact.ms), reason: 'holder_first_contact', beatKey: firstContact.key, event: firstContact };
  }

  // 4) Barrier (0 ms) if within round, else round start
  if (startMs <= 0 && endMs >= 0) {
    const barrierEv = index.events.find((e) => e.kind === 'barrier' || e.ms === 0) ?? null;
    return { ms: 0, reason: 'barrier', beatKey: barrierEv?.key ?? null, event: barrierEv };
  }
  return { ms: startMs, reason: 'round_start', beatKey: null, event: null };
}

/**
 * Compute integer-ms rehearsal utility plan window [S+delay, S+delay+duration)
 * where S = max(0, contactMs - leadMs) (§4 & §9).
 * Half-open endpoint exclusion: contactMs === effectEndMs is 'early', NOT overlapping.
 *
 * @param {number | null | undefined} contactMs
 * @param {number | null | undefined} leadMs
 * @param {number | null | undefined} [delayMs]
 * @param {number | null | undefined} [durationMs]
 */
export function planWindow(contactMs, leadMs, delayMs = null, durationMs = null) {
  if (contactMs == null || !Number.isFinite(contactMs)) {
    return {
      valid: false,
      status: 'unplanned',
      reason: 'missing_contact',
      contactMs: null,
      leadMs: null,
      startMs: null,
      effectStartMs: null,
      effectEndMs: null,
      remainingMs: null,
      leadingMarginMs: null,
      marginMs: null,
      earlyByMs: 0,
      lateByMs: 0,
    };
  }
  if (leadMs == null || !Number.isFinite(leadMs) || leadMs < 0) {
    return {
      valid: false,
      status: 'unplanned',
      reason: 'missing_lead',
      contactMs: Math.trunc(Math.round(contactMs)),
      leadMs: null,
      startMs: null,
      effectStartMs: null,
      effectEndMs: null,
      remainingMs: null,
      leadingMarginMs: null,
      marginMs: null,
      earlyByMs: 0,
      lateByMs: 0,
    };
  }

  const T = Math.trunc(Math.round(contactMs));
  const L = Math.max(0, Math.trunc(Math.round(leadMs)));
  const S = Math.max(0, T - L);

  if (
    delayMs == null
    || durationMs == null
    || !Number.isFinite(delayMs)
    || !Number.isFinite(durationMs)
    || delayMs < 0
    || durationMs <= 0
  ) {
    return {
      valid: false,
      status: 'unplanned',
      reason: 'unknown_utility_timing',
      contactMs: T,
      leadMs: L,
      startMs: S,
      effectStartMs: null,
      effectEndMs: null,
      remainingMs: null,
      leadingMarginMs: null,
      marginMs: null,
      earlyByMs: 0,
      lateByMs: 0,
    };
  }

  const D = Math.trunc(Math.round(delayMs));
  const U = Math.trunc(Math.round(durationMs));
  const effectStartMs = S + D;
  const effectEndMs = S + D + U;

  // Strict half-open [effectStartMs, effectEndMs)
  if (T >= effectStartMs && T < effectEndMs) {
    const leadingMarginMs = T - effectStartMs;
    const remainingMs = effectEndMs - T;
    return {
      valid: true,
      status: 'overlaps',
      reason: 'timing_overlaps',
      contactMs: T,
      leadMs: L,
      startMs: S,
      effectStartMs,
      effectEndMs,
      remainingMs,
      leadingMarginMs,
      marginMs: Math.min(leadingMarginMs, remainingMs),
      earlyByMs: 0,
      lateByMs: 0,
    };
  }

  if (T >= effectEndMs) {
    const earlyByMs = T - effectEndMs;
    return {
      valid: true,
      status: 'early',
      reason: 'ended_before_contact',
      contactMs: T,
      leadMs: L,
      startMs: S,
      effectStartMs,
      effectEndMs,
      remainingMs: 0,
      leadingMarginMs: 0,
      marginMs: -earlyByMs,
      earlyByMs,
      lateByMs: 0,
    };
  }

  const lateByMs = effectStartMs - T;
  return {
    valid: true,
    status: 'late',
    reason: 'starts_after_contact',
    contactMs: T,
    leadMs: L,
    startMs: S,
    effectStartMs,
    effectEndMs,
    remainingMs: 0,
    leadingMarginMs: 0,
    marginMs: -lateByMs,
    earlyByMs: 0,
    lateByMs,
  };
}

/**
 * Pick the valid 0.5 s step leadMs in [0, 6000] that overlaps contactMs
 * and maximizes symmetric margins around contactMs (§4).
 *
 * @param {number | null | undefined} contactMs
 * @param {number | null | undefined} delayMs
 * @param {number | null | undefined} durationMs
 * @param {{ minLeadMs?: number, maxLeadMs?: number, stepMs?: number }} [options]
 * @returns {number | null}
 */
export function alignLeadMs(contactMs, delayMs, durationMs, options = {}) {
  const minLead = Number.isFinite(options.minLeadMs) ? Math.max(0, Math.trunc(options.minLeadMs)) : 0;
  const maxLead = Number.isFinite(options.maxLeadMs) ? Math.max(minLead, Math.trunc(options.maxLeadMs)) : 6000;
  const step = Number.isFinite(options.stepMs) && options.stepMs > 0 ? Math.trunc(options.stepMs) : 500;

  let bestLead = null;
  let bestMargin = -1;
  let bestRemaining = -1;

  for (let lead = minLead; lead <= maxLead; lead += step) {
    const w = planWindow(contactMs, lead, delayMs, durationMs);
    if (!w.valid || w.status !== 'overlaps') continue;
    const isBetter = (
      bestLead === null
      || w.marginMs > bestMargin
      || (w.marginMs === bestMargin && w.remainingMs > bestRemaining)
    );
    if (isBetter) {
      bestLead = lead;
      bestMargin = w.marginMs;
      bestRemaining = w.remainingMs;
    }
  }
  return bestLead;
}

function groupSamplesByPlayer(samples) {
  const byPlayer = new Map();
  for (const s of samples ?? []) {
    let arr = byPlayer.get(s.player);
    if (!arr) {
      arr = [];
      byPlayer.set(s.player, arr);
    }
    arr.push(s);
  }
  return byPlayer;
}

function findLastValidSample(arr, idx) {
  for (let i = idx; i >= 0; i -= 1) {
    if (hasValidXy(arr[i])) return arr[i];
  }
  return null;
}

function resolveAimAt(aimKeys, playerId, tMs) {
  if (!aimKeys) return null;
  let prev = null;
  let next = null;
  if (Array.isArray(aimKeys)) {
    if (aimKeys.length === 0) return null;
    for (const k of aimKeys) {
      const rad = Number.isFinite(k?.rad) ? k.rad : k?.aimRad;
      if (k?.player !== playerId || !Number.isFinite(k.ms) || !Number.isFinite(rad)) continue;
      if (k.ms <= tMs) {
        prev = { ms: k.ms, rad };
      } else {
        next = { ms: k.ms, rad };
        break;
      }
    }
  } else if (Array.isArray(aimKeys[playerId])) {
    for (const k of aimKeys[playerId]) {
      const rad = Number.isFinite(k?.aimRad) ? k.aimRad : k?.rad;
      if (!Number.isFinite(k?.ms) || !Number.isFinite(rad)) continue;
      if (k.ms <= tMs) {
        prev = { ms: k.ms, rad };
      } else {
        next = { ms: k.ms, rad };
        break;
      }
    }
  } else {
    return null;
  }
  if (!prev) return null;
  if (!next || prev.ms === tMs || next.ms - prev.ms > MAX_INTERP_GAP_MS) {
    return prev.rad;
  }
  const u = (tMs - prev.ms) / (next.ms - prev.ms);
  let delta = next.rad - prev.rad;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  return prev.rad + delta * u;
}

function buildHoldMeta(startMs, endMs, dtMs, distM) {
  if (dtMs < 300 || dtMs > 2000 || distM > 1.0) return null;
  return {
    startMs,
    endMs,
    durationMs: dtMs,
    distM,
    label: `Held ${(dtMs / 1000).toFixed(1)} s · moved ${distM.toFixed(2)} m`,
  };
}

function resolveEmptySampleState(arr, idx, prev, t, plantMs, actorId) {
  const before = findLastValidSample(arr, idx - 1);
  const crossesBoundary = before && (
    (before.ms < 0 && t >= 0)
    || (plantMs !== null && before.ms < plantMs && t >= plantMs)
  );
  if (before && !crossesBoundary && t - before.ms <= HOLLOW_HOLD_MS) {
    return {
      status: 'hollow',
      xy: [before.xy[0], before.xy[1]],
      reason: 'explicit_gap',
      isGap: false,
      gapInfo: null,
    };
  }
  return {
    status: 'gap',
    xy: null,
    reason: prev.gap ? 'explicit_gap' : 'missing_xy',
    isGap: true,
    gapInfo: { player: actorId, startMs: before?.ms ?? prev.ms, endMs: null },
  };
}

function buildActorTrail(arr, idx, tMs, currentXy, currentContinuous, windowMs, segCtx) {
  if (idx < 0 || !arr || arr.length === 0) return [];
  const minMs = tMs - windowMs;
  const segments = [];
  const startIdx = Math.max(0, idx);

  for (let i = startIdx; i >= 1; i -= 1) {
    const b = arr[i];
    const a = arr[i - 1];
    if (b.ms < minMs) break;
    const seg = classifySegment(a, b, segCtx);
    if (!seg.continuous) break;
    segments.push({
      fromMs: a.ms,
      toMs: b.ms,
      fromXy: a.xy,
      toXy: b.xy,
      dtMs: seg.dtMs,
      distM: seg.distM,
    });
  }
  segments.reverse();

  if (currentContinuous && currentXy && hasValidXy(arr[startIdx]) && tMs > arr[startIdx].ms) {
    const prev = arr[startIdx];
    const distM = Math.hypot(currentXy[0] - prev.xy[0], currentXy[1] - prev.xy[1]) / 1000;
    segments.push({
      fromMs: prev.ms,
      toMs: tMs,
      fromXy: prev.xy,
      toXy: currentXy,
      dtMs: tMs - prev.ms,
      distM,
    });
  }
  return segments;
}

/**
 * Project a zero-spoiler frame at timestamp tMs for rendering and inspection (§5, §7, §9).
 * Strictly hides all future deaths, winners, casts, volumes, and combat events (> tMs).
 *
 * @param {any} scene
 * @param {number} tMs
 * @param {{
 *   side?: 'primary' | 'paired',
 *   observedOnly?: boolean,
 *   focalId?: string | null,
 *   selectedBeatKey?: string | null,
 *   combatWindowMs?: number,
 *   deathFadeMs?: number,
 *   trailWindowMs?: number,
 *   focalTrailWindowMs?: number,
 *   isOccluded?: (prev: any, next: any) => boolean,
 * }} [options]
 */
export function projectFrame(scene, tMs, options = {}) {
  const t = Number.isFinite(tMs) ? Math.trunc(tMs) : 0;
  const side = options.side === 'paired' ? 'paired' : 'primary';
  const entry = side === 'paired' ? scene?.paired : scene?.primary;
  const round = entry?.round ?? (side === 'paired' ? scene?.pairedRound : scene?.primaryRound) ?? null;

  if (!scene || scene.status === 'expired' || scene.status === 'error' || !round) {
    return {
      tMs: t,
      source: scene?.source ?? 'none',
      ended: false,
      planted: false,
      winner: null,
      actors: [],
      aliveActors: [],
      deadActors: [],
      aliveCount: { defender: 0, attacker: 0, total: 0 },
      locatedCount: 0,
      unknownCount: 0,
      activeCasts: [],
      activeVolumes: [],
      activeCombat: [],
      recentEvents: [],
      futureEvents: [],
      gaps: [],
    };
  }

  const eventsIndex = (side === 'paired' ? scene.pairedEvents : scene.primaryEvents)
    ?? buildEventIndex(round, entry?.cues ?? [], { source: scene.source ?? 'evidence' });

  const combatWindowMs = options.combatWindowMs ?? DEFAULT_COMBAT_WINDOW_MS;
  const deathFadeMs = options.deathFadeMs ?? DEFAULT_DEATH_FADE_MS;
  const trailWindowMs = options.trailWindowMs ?? DEFAULT_TRAIL_WINDOW_MS;
  const focalTrailWindowMs = options.focalTrailWindowMs ?? DEFAULT_FOCAL_TRAIL_WINDOW_MS;
  const observedOnly = Boolean(options.observedOnly);

  const endMs = eventsIndex.endMs ?? Math.trunc(round.end ?? 0);
  const ended = t >= endMs;
  const winner = ended ? (eventsIndex.winner ?? null) : null;
  const planted = eventsIndex.plantMs !== null && t >= eventsIndex.plantMs;

  // Separate past/current events (<= t) from future event ticks (> t, zero spoiler)
  const recentEvents = [];
  const futureEvents = [];
  const activeCombat = [];

  for (const ev of eventsIndex.events) {
    if (ev.ms <= t) {
      recentEvents.push(ev);
      if (ev.kind === 'damage' || ev.kind === 'kill') {
        const withinWindow = t - ev.ms <= combatWindowMs;
        const isSelected = Boolean(options.selectedBeatKey && ev.key === options.selectedBeatKey);
        if (withinWindow || isSelected) {
          activeCombat.push(ev);
        }
      }
    } else {
      futureEvents.push({ key: ev.key, ms: ev.ms, kind: ev.kind });
    }
  }

  // Active casts (occurred at or before t)
  const activeCasts = [];
  for (const c of round.casts ?? []) {
    if (c?.ref && Number.isFinite(c.ref.ms) && c.ref.ms <= t) {
      activeCasts.push({
        ...c,
        elapsedMs: t - c.ref.ms,
        isRecent: t - c.ref.ms <= combatWindowMs,
      });
    }
  }

  // Active scripted volumes (half-open [startMs, endMs), drill only)
  const activeVolumes = [];
  for (const vol of entry?.volumes ?? []) {
    if (!vol || !Number.isFinite(vol.startMs)) continue;
    if (t >= vol.startMs && (vol.endMs == null || t < vol.endMs)) {
      activeVolumes.push(vol);
    }
  }

  // Project each actor
  const byPlayer = groupSamplesByPlayer(round.samples);
  const actors = [];
  const aliveActors = [];
  const deadActors = [];
  const gaps = [];
  const aliveCount = { defender: 0, attacker: 0, total: 0 };
  let locatedCount = 0;
  let unknownCount = 0;

  for (const actor of round.actors ?? []) {
    const arr = byPlayer.get(actor.id) ?? [];
    const deathInfo = eventsIndex.deathByPlayer.get(actor.id) ?? null;
    const isDead = Boolean(deathInfo && t >= deathInfo.ms);
    const showDeathMarker = Boolean(isDead && t - deathInfo.ms <= deathFadeMs);

    const activeSpans = (round.spans ?? []).filter(
      (s) => s.player === actor.id && t >= s.start && t < s.end
    );
    const weapons = activeSpans.map((s) => s.weapon);

    const segCtx = {
      observedOnly,
      deathMs: deathInfo?.ms ?? null,
      plantMs: eventsIndex.plantMs,
      roundEndMs: round.end,
      isOccluded: options.isOccluded,
    };

    let status = 'absent';
    let reason = 'before_first_sample';
    let xy = null;
    let isGap = false;
    let hold = null;
    let gapInfo = null;
    let trail = [];

    if (isDead) {
      const idxAtDeath = findSampleIndex(arr, deathInfo.ms);
      const lastSample = findLastValidSample(arr, idxAtDeath);
      status = showDeathMarker ? 'dead_marker' : 'dead';
      reason = 'death';
      xy = showDeathMarker ? (deathInfo.xy ?? lastSample?.xy ?? null) : null;
    } else {
      const idx = findSampleIndex(arr, t);
      const prev = idx >= 0 ? arr[idx] : null;
      const next = idx >= 0 && idx + 1 < arr.length ? arr[idx + 1] : null;
      const windowForActor = actor.id === options.focalId ? focalTrailWindowMs : trailWindowMs;

      if (!prev) {
        status = 'absent';
        reason = 'before_first_sample';
      } else if (!hasValidXy(prev)) {
        const emptyState = resolveEmptySampleState(arr, idx, prev, t, eventsIndex.plantMs, actor.id);
        status = emptyState.status;
        xy = emptyState.xy;
        reason = emptyState.reason;
        isGap = emptyState.isGap;
        gapInfo = emptyState.gapInfo;
      } else if (prev.ms === t) {
        status = 'observed';
        xy = [prev.xy[0], prev.xy[1]];
        reason = prev.gap ? 'reentry_observed' : 'observed';
        if (idx > 0) {
          const incoming = classifySegment(arr[idx - 1], prev, segCtx);
          if (incoming.continuous) {
            hold = buildHoldMeta(arr[idx - 1].ms, prev.ms, incoming.dtMs, incoming.distM);
          }
        }
        trail = buildActorTrail(arr, idx, t, xy, false, windowForActor, segCtx);
      } else {
        const seg = classifySegment(prev, next, segCtx);
        if (seg.continuous) {
          const u = (t - prev.ms) / seg.dtMs;
          xy = [
            prev.xy[0] + (next.xy[0] - prev.xy[0]) * u,
            prev.xy[1] + (next.xy[1] - prev.xy[1]) * u,
          ];
          status = 'interpolated';
          reason = 'continuous';
          hold = buildHoldMeta(prev.ms, next.ms, seg.dtMs, seg.distM);
          trail = buildActorTrail(arr, idx, t, xy, true, windowForActor, segCtx);
        } else {
          const crossedBarrier = prev.ms < 0 && t >= 0;
          const crossedPlant = eventsIndex.plantMs !== null && prev.ms < eventsIndex.plantMs && t >= eventsIndex.plantMs;
          const canHoldHollow = !crossedBarrier && !crossedPlant && t - prev.ms <= HOLLOW_HOLD_MS;
          if (canHoldHollow) {
            status = observedOnly ? 'observed' : 'hollow';
            xy = [prev.xy[0], prev.xy[1]];
            reason = seg.reason;
            trail = buildActorTrail(arr, idx, prev.ms, prev.xy, false, windowForActor, segCtx);
          } else if (seg.isGap) {
            status = 'gap';
            isGap = true;
            reason = seg.reason;
            gapInfo = { player: actor.id, startMs: prev.ms, endMs: null };
          } else {
            status = 'hidden';
            isGap = false;
            reason = seg.reason;
          }
        }
      }
    }

    const aimRad = !isDead && scene.source === 'drill'
      ? resolveAimAt(entry?.aimKeys, actor.id, t)
      : null;

    const projected = {
      id: actor.id,
      team: actor.team,
      agent: actor.agent,
      side: actor.side,
      alive: !isDead,
      status,
      reason,
      isGap,
      xy,
      aimRad,
      weapons,
      hold,
      gapInfo,
      trail,
      deathMs: isDead ? deathInfo.ms : null,
    };

    actors.push(projected);
    if (isDead) {
      deadActors.push(projected);
    } else {
      aliveActors.push(projected);
      aliveCount.total += 1;
      if (actor.side === 'defender') aliveCount.defender += 1;
      else aliveCount.attacker += 1;
      if (xy) locatedCount += 1;
      else unknownCount += 1;
    }
    if (gapInfo) gaps.push(gapInfo);
  }

  return {
    tMs: t,
    source: scene.source,
    ended,
    planted,
    winner,
    actors,
    aliveActors,
    deadActors,
    aliveCount,
    locatedCount,
    unknownCount,
    activeCasts,
    activeVolumes,
    activeCombat,
    recentEvents,
    futureEvents,
    gaps,
  };
}
