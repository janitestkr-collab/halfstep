/**
 * Deterministic 5v5 (10-player) choreographed tactical drills for Quarry, Foundry, and Harbor
 * plus the educational split-conformal calibration radius demonstration (§2, §4, §5, §6).
 *
 * Strictly isolated from the 40 evidence rounds in fiction/create.mjs:
 * - Separate synthetic series/game namespace (`drill-<map>`, `drill-<map>-<variant>`)
 * - Zero PRNG calls, zero mutation of Seed 2627 corpus or digests
 * - Every compiled drill round passes strict contracts/validate.mjs validateReplay
 */

import {
  getFictionMapStrict,
  getMapObstacleRects,
  clipSightConeCm,
} from './avenues.mjs';
import { FICTION_TEAMS } from './scenes.mjs';
import { encodeRoundKey, cmToMm, roundHalfAway } from './create.mjs';
import { computeCalibrationRadius } from '../engine/uncertainty.mjs';

const DRILL_START_MS = -15000;
const DRILL_END_MS = 50000;
const MAX_STEP_MS = 200;
const DRILL_CORPUS_ID = 'synthetic-drill-v2';

const SOUTH = -Math.PI / 2;
const NORTH = Math.PI / 2;
const EAST = 0;
const WEST = Math.PI;

/**
 * Shortest angular difference in (-pi, pi].
 * @param {number} fromRad
 * @param {number} toRad
 * @returns {number}
 */
function angleDelta(fromRad, toRad) {
  let d = (toRad - fromRad) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Direction angle in radians from (x1, y1) to (x2, y2).
 */
function bearingRad(x1, y1, x2, y2) {
  return Math.atan2(y2 - y1, x2 - x1);
}

/**
 * Convert world cm unit direction angle into integer viewPpm Vec3.
 */
function angleToViewPpm(rad) {
  return [
    roundHalfAway(Math.cos(rad) * 1_000_000),
    roundHalfAway(Math.sin(rad) * 1_000_000),
    0,
  ];
}

/**
 * Evaluate a player's piecewise-linear waypoint track at exact integer timestamp tMs.
 * Spatial position uses straight corridor segments; aim rotates smoothly along shortest arc.
 */
function evalTrackAt(waypoints, tMs) {
  if (tMs <= waypoints[0].ms) {
    const first = waypoints[0];
    return { xCm: first.xCm, yCm: first.yCm, aimRad: first.aimRad, action: first.action };
  }
  const last = waypoints[waypoints.length - 1];
  if (tMs >= last.ms) {
    return { xCm: last.xCm, yCm: last.yCm, aimRad: last.aimRad, action: last.action };
  }
  for (let i = 1; i < waypoints.length; i += 1) {
    const a = waypoints[i - 1];
    const b = waypoints[i];
    if (tMs <= b.ms) {
      const dt = b.ms - a.ms;
      if (dt <= 0) {
        return { xCm: b.xCm, yCm: b.yCm, aimRad: b.aimRad, action: b.action };
      }
      const u = (tMs - a.ms) / dt;
      return {
        xCm: a.xCm + (b.xCm - a.xCm) * u,
        yCm: a.yCm + (b.yCm - a.yCm) * u,
        aimRad: a.aimRad + angleDelta(a.aimRad, b.aimRad) * u,
        action: u < 1 ? a.action : b.action,
      };
    }
  }
  return { xCm: last.xCm, yCm: last.yCm, aimRad: last.aimRad, action: last.action };
}

/**
 * Build exact deterministic sorted sample timestamps for one player:
 * - Uniform <= 200 ms steps from DRILL_START_MS to activeEndMs
 * - Boundary keys on both sides of barrier (-1, 0), plant (34199, 34200),
 *   defuse (42999, 43000), end (49999, 50000), and death (deathMs - 1, deathMs)
 * - Every event timestamp in requiredTimesMs <= activeEndMs
 */
function buildSampleTimes(waypoints, requiredTimesMs, deathMs) {
  const stopMs = deathMs !== null ? deathMs : DRILL_END_MS;
  const timeSet = new Set();

  for (let t = DRILL_START_MS; t <= stopMs; t += MAX_STEP_MS) {
    timeSet.add(t);
  }
  timeSet.add(stopMs);

  // Explicit boundary keys around barrier, plant, defuse, end, and death (§6)
  const boundaries = [-1, 0, 34199, 34200, 42999, 43000, DRILL_END_MS - 1, DRILL_END_MS];
  if (deathMs !== null) {
    boundaries.push(deathMs - 1, deathMs);
  }
  for (const b of boundaries) {
    if (b >= DRILL_START_MS && b <= stopMs) {
      timeSet.add(b);
    }
  }
  for (const wp of waypoints) {
    if (wp.ms >= DRILL_START_MS && wp.ms <= stopMs) {
      timeSet.add(wp.ms);
    }
  }
  for (const req of requiredTimesMs) {
    if (req >= DRILL_START_MS && req <= stopMs) {
      timeSet.add(req);
    }
  }

  return Array.from(timeSet).sort((a, b) => a - b);
}

/**
 * Build standard 10-player v1 Actor[] list (5 Northline defenders D1-D5 + 5 Meridian attackers A1-A5).
 */
function buildDrillActors() {
  const defTeam = FICTION_TEAMS.northline;
  const atkTeam = FICTION_TEAMS.meridian;
  const actors = [];

  for (const m of defTeam.roster) {
    const isOp = m.id === 'p_soren';
    actors.push({
      id: m.id,
      team: defTeam.id,
      agent: m.agent,
      side: 'defender',
      prepCredits: isOp ? 5400 : 4100,
      barrierCredits: isOp ? 700 : 200,
      loadout: isOp ? 5700 : 3900,
      items: isOp ? ['sidearm', 'long-rifle'] : ['sidearm', 'carbine'],
    });
  }
  for (const m of atkTeam.roster) {
    actors.push({
      id: m.id,
      team: atkTeam.id,
      agent: m.agent,
      side: 'attacker',
      prepCredits: 4300,
      barrierCredits: 400,
      loadout: 3900,
      items: ['sidearm', 'carbine'],
    });
  }
  return actors;
}

/**
 * Compile one complete 5v5 drill specification into { id, variant, label, map, round, cues, aimKeys, volumes }.
 */
function compileDrillSpec(spec) {
  const mapDef = getFictionMapStrict(spec.map);
  if (!mapDef) {
    throw new Error(`Unknown drill map: ${spec.map}`);
  }

  const series = `drill-${spec.map}`;
  const game = `drill-${spec.map}-${spec.variant}`;
  const segment = 'seg-1';
  const roundKey = encodeRoundKey(['fiction-drill', series, 1, game, segment, 1]);
  const actors = buildDrillActors();
  const actorById = new Map(actors.map((a) => [a.id, a]));

  // Map each victim to exact death timestamp from kill definitions
  const deathByPlayer = new Map();
  for (const k of spec.kills) {
    if (deathByPlayer.has(k.victim)) {
      throw new Error(`Duplicate death for ${k.victim} in ${spec.id}`);
    }
    deathByPlayer.set(k.victim, k.ms);
  }

  // Gather all event timestamps so every alive actor has an exact sample at every event
  const requiredTimes = [
    DRILL_START_MS,
    -4110,
    0,
    4800,
    8000,
    10400,
    10800,
    11600,
    11900,
    12100,
    12200,
    12399,
    12400,
    13100,
    14800,
    15600,
    17800,
    30200,
    34200,
    43000,
    DRILL_END_MS,
    ...spec.casts.map((c) => c.ms),
    ...spec.kills.map((k) => k.ms),
    ...spec.extraBeats.map((b) => b.ms),
  ];

  const samples = [];
  const aimKeys = {};
  const sampleLookup = new Map();

  let ordinal = 1;
  for (const actor of actors) {
    const waypoints = spec.tracks[actor.id];
    if (!waypoints || waypoints.length === 0) {
      throw new Error(`Missing waypoint track for ${actor.id} in ${spec.id}`);
    }
    const deathMs = deathByPlayer.has(actor.id) ? deathByPlayer.get(actor.id) : null;
    const times = buildSampleTimes(waypoints, requiredTimes, deathMs);
    const pAim = [];
    const pPos = new Map();

    for (const ms of times) {
      const state = evalTrackAt(waypoints, ms);
      const isDeadMoment = deathMs !== null && ms === deathMs;
      const xyMm = cmToMm(state.xCm, state.yCm);
      samples.push({
        ms,
        ordinal: ordinal++,
        player: actor.id,
        xy: xyMm,
        alive: !isDeadMoment,
        gap: false,
      });
      pPos.set(ms, { xyMm, xCm: state.xCm, yCm: state.yCm, alive: !isDeadMoment });
    }

    // Store compact aim keyframes at waypoints + death boundary
    for (const wp of waypoints) {
      if (deathMs !== null && wp.ms > deathMs) break;
      pAim.push({
        ms: wp.ms,
        aimRad: Number(wp.aimRad.toFixed(6)),
        action: wp.action,
      });
    }
    if (deathMs !== null) {
      const deadPose = evalTrackAt(waypoints, deathMs);
      if (pAim.length === 0 || pAim[pAim.length - 1].ms !== deathMs) {
        pAim.push({
          ms: deathMs,
          aimRad: Number(deadPose.aimRad.toFixed(6)),
          action: 'eliminated',
        });
      }
    }
    aimKeys[actor.id] = pAim;
    sampleLookup.set(actor.id, pPos);
  }

  samples.sort((a, b) => a.ms - b.ms || a.ordinal - b.ordinal || a.player.localeCompare(b.player));

  // Build strict v1 Cast records from actual compiled actor positions
  let eventOrdinal = 1;
  const casts = spec.casts.map((c, idx) => {
    const actor = actorById.get(c.player);
    const pos = sampleLookup.get(c.player)?.get(c.ms);
    if (!actor || !pos) {
      throw new Error(`Missing sample for cast ${c.ability} by ${c.player} at ${c.ms}ms`);
    }
    const aimAngle = c.targetCm
      ? bearingRad(pos.xCm, pos.yCm, c.targetCm[0], c.targetCm[1])
      : c.aimRad ?? SOUTH;
    return {
      ref: {
        round: roundKey,
        subject: c.player,
        event: `${spec.id}-cast-${idx + 1}`,
        ms: c.ms,
        ordinal: eventOrdinal++,
      },
      agent: actor.agent,
      ability: c.ability,
      slot: c.slot,
      phase: c.phase,
      pose: {
        xy: pos.xyMm,
        zMm: 1400,
        viewPpm: angleToViewPpm(aimAngle),
        velocityMmS: [0, 0, 0],
        hz: 5,
        q: 'ok',
      },
      zone: {
        model: null,
        center: null,
        r95Mm: null,
        rmseMm: null,
        nFit: 0,
        nCal: 0,
        nTest: 0,
        level: 'origin',
        reason: 'drill_scripted_utility',
      },
    };
  });

  // Build strict v1 Weapon Spans (terminated cleanly at death or round end)
  const sorenDeath = deathByPlayer.has('p_soren') ? deathByPlayer.get('p_soren') : DRILL_END_MS;
  const spans = [
    {
      player: 'p_soren',
      agent: 'strider',
      weapon: 'long-rifle',
      start: 0,
      end: sorenDeath,
      basis: 'barrier',
      from: null,
    },
  ];

  // Build strict v1 Beats: barrier, kills, utility clears, plant, defuse, and final team-won-round
  const beats = [
    {
      ref: { round: roundKey, subject: null, event: `${spec.id}-barrier`, ms: 0, ordinal: 0 },
      type: 'round-ended-freezetime',
      target: null,
      source: null,
      xy: null,
      victim: null,
      phase: 'live',
    },
  ];

  const timedBeats = [];
  for (let i = 0; i < spec.kills.length; i += 1) {
    const k = spec.kills[i];
    const shooterPos = sampleLookup.get(k.killer)?.get(k.ms);
    const victimPos = sampleLookup.get(k.victim)?.get(k.ms);
    if (!shooterPos || !victimPos) {
      throw new Error(`Missing kill sample for ${k.killer}->${k.victim} at ${k.ms}ms in ${spec.id}`);
    }
    timedBeats.push({
      ms: k.ms,
      sortRank: 10,
      build: (ord) => ({
        ref: { round: roundKey, subject: k.killer, event: `${spec.id}-kill-${i + 1}`, ms: k.ms, ordinal: ord },
        type: 'kill',
        target: k.victim,
        source: k.weapon,
        xy: shooterPos.xyMm,
        victim: victimPos.xyMm,
        phase: k.ms >= 34200 ? 'postplant' : 'live',
      }),
    });
  }

  for (let i = 0; i < spec.extraBeats.length; i += 1) {
    const eb = spec.extraBeats[i];
    const xyMm = eb.xyCm
      ? cmToMm(eb.xyCm[0], eb.xyCm[1])
      : eb.subject
        ? sampleLookup.get(eb.subject)?.get(eb.ms)?.xyMm ?? null
        : null;
    timedBeats.push({
      ms: eb.ms,
      sortRank: eb.sortRank ?? 20,
      build: (ord) => ({
        ref: { round: roundKey, subject: eb.subject, event: `${spec.id}-beat-${i + 1}`, ms: eb.ms, ordinal: ord },
        type: eb.type,
        target: eb.target ?? null,
        source: eb.source ?? null,
        xy: xyMm,
        victim: null,
        phase: eb.phase,
      }),
    });
  }

  // Final round-end beat ALWAYS sorts AFTER any simultaneous +50000 ms kill/defuse beat (§6)
  timedBeats.push({
    ms: DRILL_END_MS,
    sortRank: 90,
    build: (ord) => ({
      ref: { round: roundKey, subject: spec.winner, event: `${spec.id}-end`, ms: DRILL_END_MS, ordinal: ord },
      type: 'team-won-round',
      target: spec.winner,
      source: null,
      xy: null,
      victim: null,
      phase: 'ended',
    }),
  });

  timedBeats.sort((a, b) => a.ms - b.ms || a.sortRank - b.sortRank);
  for (const tb of timedBeats) {
    beats.push(tb.build(eventOrdinal++));
  }

  const round = {
    key: roundKey,
    series,
    session: 1,
    game,
    segment,
    attempt: 1,
    number: spec.variant === 'a' ? 101 : 102,
    map: spec.map,
    patch: '11.05',
    bounds: mapDef.boundsMm,
    start: DRILL_START_MS,
    end: DRILL_END_MS,
    winner: spec.winner,
    actors,
    casts,
    spans,
    samples,
    beats,
    flags: ['synthetic', 'drill_scripted'],
  };

  return {
    id: spec.id,
    variant: spec.variant,
    label: spec.label,
    map: spec.map,
    corpusId: DRILL_CORPUS_ID,
    round,
    cues: spec.cues,
    aimKeys,
    volumes: spec.volumes,
  };
}

const STANDARD_KILLS_A = Object.freeze([
  Object.freeze({ ms: 12400, killer: 'p_soren', victim: 'o_voss', weapon: 'long-rifle' }),
  Object.freeze({ ms: 37000, killer: 'p_tomas', victim: 'o_nia', weapon: 'carbine' }),
  Object.freeze({ ms: 39000, killer: 'p_soren', victim: 'o_jun', weapon: 'long-rifle' }),
  Object.freeze({ ms: 41000, killer: 'p_mira', victim: 'o_cor', weapon: 'carbine' }),
]);

const STANDARD_KILLS_B = Object.freeze([
  Object.freeze({ ms: 15600, killer: 'o_voss', victim: 'p_kade', weapon: 'carbine' }),
  Object.freeze({ ms: 37000, killer: 'o_nia', victim: 'p_tomas', weapon: 'carbine' }),
  Object.freeze({ ms: 39000, killer: 'o_voss', victim: 'p_soren', weapon: 'carbine' }),
  Object.freeze({ ms: 44000, killer: 'o_cor', victim: 'p_lin', weapon: 'carbine' }),
  Object.freeze({ ms: 50000, killer: 'o_kyle', victim: 'p_mira', weapon: 'carbine' }),
]);

function buildDrillCasts({ variant, reconTarget, smoke1Center, smoke2Center, flashTarget, extraCasts = [] }) {
  const base = [
    { player: 'p_kade', ability: 'wire-anchor', slot: 'ABILITY_1', phase: 'prep', ms: -4110, aimRad: SOUTH },
    { player: 'o_nia', ability: 'scan-dart', slot: 'SIGNATURE', phase: 'live', ms: 4800, targetCm: reconTarget },
    { player: 'p_mira', ability: 'shroud-orb', slot: 'SIGNATURE', phase: 'live', ms: 8000, targetCm: smoke1Center },
  ];
  if (variant === 'a') {
    base.push(
      { player: 'o_jun', ability: 'shroud-orb', slot: 'SIGNATURE', phase: 'live', ms: 10800, targetCm: smoke2Center },
      { player: 'o_kyle', ability: 'flash-arc', slot: 'ABILITY_1', phase: 'live', ms: 11900, targetCm: flashTarget }
    );
  } else {
    base.push(
      { player: 'o_kyle', ability: 'flash-arc', slot: 'ABILITY_1', phase: 'live', ms: 10400, targetCm: flashTarget },
      { player: 'o_jun', ability: 'shroud-orb', slot: 'SIGNATURE', phase: 'live', ms: 10800, targetCm: smoke2Center }
    );
  }
  return [...base, ...extraCasts];
}

function buildDrillExtraBeats({ variant, plantCm, trapMidCm }) {
  if (variant === 'a') {
    return [
      { ms: 34200, type: 'spike-planted', subject: 'o_cor', phase: 'postplant', xyCm: plantCm, sortRank: 15 },
      { ms: 43000, type: 'defuse-started', subject: 'p_lin', phase: 'postplant', xyCm: plantCm, sortRank: 20 },
      { ms: 50000, type: 'spike-defused', subject: 'p_lin', phase: 'postplant', xyCm: plantCm, sortRank: 30 },
    ];
  }
  return [
    { ms: 14800, type: 'utility-cleared', subject: 'o_voss', source: 'wire-anchor', phase: 'live', xyCm: trapMidCm, sortRank: 15 },
    { ms: 34200, type: 'spike-planted', subject: 'o_cor', phase: 'postplant', xyCm: plantCm, sortRank: 15 },
    { ms: 43000, type: 'defuse-started', subject: 'p_lin', phase: 'postplant', xyCm: plantCm, sortRank: 20 },
    { ms: 44000, type: 'defuse-stopped', subject: 'p_lin', phase: 'postplant', xyCm: plantCm, sortRank: 25 },
  ];
}

function buildDrillVolumes({
  prefix,
  variant,
  trapFrom,
  trapTo,
  reconOrigin,
  reconTarget,
  smoke1Center,
  smoke2Center,
  flashTarget,
  extraVolumes = [],
}) {
  return [
    {
      id: `${prefix}-trap`,
      kind: 'trap',
      owner: 'p_kade',
      ability: 'wire-anchor',
      startMs: -4110,
      endMs: variant === 'a' ? DRILL_END_MS : 14800,
      fromCm: trapFrom,
      toCm: trapTo,
      blocksSight: false,
      blocksMove: false,
    },
    {
      id: `${prefix}-recon`,
      kind: 'recon',
      owner: 'o_nia',
      ability: 'scan-dart',
      startMs: 4800,
      endMs: 8200,
      originCm: reconOrigin,
      targetCm: reconTarget,
      halfAngleRad: 0.35,
      blocksSight: false,
      blocksMove: false,
    },
    {
      id: `${prefix}-smoke-1`,
      kind: 'smoke',
      owner: 'p_mira',
      ability: 'shroud-orb',
      startMs: 8000,
      endMs: 12100,
      centerCm: smoke1Center,
      radiusCm: 450,
      blocksSight: true,
      blocksMove: false,
    },
    {
      id: `${prefix}-smoke-2`,
      kind: 'smoke',
      owner: 'o_jun',
      ability: 'shroud-orb',
      startMs: 10800,
      endMs: 17800,
      centerCm: smoke2Center,
      radiusCm: 320,
      blocksSight: true,
      blocksMove: false,
    },
    {
      id: `${prefix}-flash`,
      kind: 'flash',
      owner: 'o_kyle',
      ability: 'flash-arc',
      castMs: variant === 'a' ? 11900 : 10400,
      startMs: variant === 'a' ? 13100 : 11600,
      endMs: variant === 'a' ? 14300 : 12800,
      centerCm: flashTarget,
      radiusCm: 280,
      blocksSight: false,
      blocksMove: false,
    },
    ...extraVolumes,
  ];
}

// ---------------------------------------------------------------------------
// 1. QUARRY DRILLS (A: Open lane, B: Screened entry) — Exact §6 Choreography
// ---------------------------------------------------------------------------

function buildQuarryDrillSpecs() {
  // Exact §6 barrier spawns:
  // Defender centroid D = (6140, 6760) cm; Attacker centroid A = (4370, 1780) cm.
  // D2 forward (2000, 4800) => f ~= +7.42 m; D2 deep (2000, 7000) => f ~= -15.86 m.

  const quarryA = {
    id: 'quarry-drill-a',
    variant: 'a',
    label: 'Open lane',
    map: 'quarry',
    winner: 'northline',
    tracks: {
      // D1 Kade: prep trap at (2015,4410) at -4.11s, back to (2100,5400) at 0, hold (2340,5000), rotate north to A Link
      p_kade: [
        { ms: -15000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2015, yCm: 4410, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2340, yCm: 5000, aimRad: SOUTH, action: 'support_west' },
        { ms: 17000, xCm: 2340, yCm: 5000, aimRad: SOUTH, action: 'support_west' },
        { ms: 23000, xCm: 2200, yCm: 7450, aimRad: EAST, action: 'rotate_north' },
        { ms: 29000, xCm: 4500, yCm: 7750, aimRad: EAST, action: 'rotate_north' },
        { ms: 35000, xCm: 7150, yCm: 7700, aimRad: SOUTH, action: 'retake_a_link' },
        { ms: 42000, xCm: 7200, yCm: 6900, aimRad: SOUTH, action: 'cover_defuse' },
        { ms: 50000, xCm: 7200, yCm: 6900, aimRad: SOUTH, action: 'cover_defuse' },
      ],
      // D2 Soren: Long Rifle forward hold (2000,4800) -> +12.4s kill on A1 (2000,2340) = 24.6 m -> rotate North Fork -> +39s kill on A4
      p_soren: [
        { ms: -15000, xCm: 2150, yCm: 7550, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2150, yCm: 7550, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 2000, yCm: 4800, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 13200, xCm: 2000, yCm: 4800, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 19500, xCm: 2150, yCm: 7550, aimRad: EAST, action: 'withdraw_north' },
        { ms: 26500, xCm: 4600, yCm: 7800, aimRad: EAST, action: 'rotate_north' },
        { ms: 34200, xCm: 7450, yCm: 7650, aimRad: SOUTH, action: 'retake_a_link' },
        { ms: 38200, xCm: 7450, yCm: 7050, aimRad: bearingRad(7450, 7050, 7150, 5650), action: 'retake_duel' },
        { ms: 40000, xCm: 7450, yCm: 7050, aimRad: SOUTH, action: 'hold_a_link' },
        { ms: 50000, xCm: 7550, yCm: 7050, aimRad: SOUTH, action: 'hold_a_link' },
      ],
      // D3 Mira: north smoke controller, holds A Link (7250,5700), backs up for retake, +41s kills A5
      p_mira: [
        { ms: -15000, xCm: 7450, yCm: 7650, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 7450, yCm: 7650, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 7250, yCm: 5700, aimRad: WEST, action: 'hold_a_link' },
        { ms: 16000, xCm: 7250, yCm: 5700, aimRad: WEST, action: 'hold_a_link' },
        { ms: 24000, xCm: 7350, yCm: 7350, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 35000, xCm: 7350, yCm: 7350, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 40200, xCm: 7350, yCm: 6150, aimRad: EAST, action: 'retake_a_site' },
        { ms: 42500, xCm: 7350, yCm: 6150, aimRad: EAST, action: 'secure_site' },
        { ms: 50000, xCm: 7400, yCm: 6150, aimRad: WEST, action: 'cover_defuse' },
      ],
      // D4 Tomas: A back -> detours NORTH of A corner block [8400..9000,6600..7200] -> (7850,6300) -> +37s kills A3
      p_tomas: [
        { ms: -15000, xCm: 9550, yCm: 7400, aimRad: WEST, action: 'prep' },
        { ms: 0, xCm: 9550, yCm: 7400, aimRad: WEST, action: 'barrier' },
        { ms: 4000, xCm: 9100, yCm: 7650, aimRad: WEST, action: 'detour_north' },
        { ms: 8500, xCm: 7850, yCm: 7650, aimRad: SOUTH, action: 'detour_north' },
        { ms: 14000, xCm: 7850, yCm: 6300, aimRad: WEST, action: 'anchor_a' },
        { ms: 26000, xCm: 7850, yCm: 7550, aimRad: SOUTH, action: 'retake_setup' },
        { ms: 35000, xCm: 7850, yCm: 7550, aimRad: SOUTH, action: 'retake_recon' },
        { ms: 36800, xCm: 7700, yCm: 6400, aimRad: bearingRad(7700, 6400, 6550, 5850), action: 'retake_duel' },
        { ms: 41000, xCm: 7700, yCm: 6400, aimRad: WEST, action: 'cover_defuse' },
        { ms: 50000, xCm: 7700, yCm: 6400, aimRad: WEST, action: 'cover_defuse' },
      ],
      // D5 Lin: east corridor x=9300 check B -> rotate back north -> stationary defuse at (8300,6300) +43..50s
      p_lin: [
        { ms: -15000, xCm: 9450, yCm: 5800, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 9450, yCm: 5800, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 9300, yCm: 4900, aimRad: SOUTH, action: 'check_b' },
        { ms: 10000, xCm: 9300, yCm: 3600, aimRad: WEST, action: 'anchor_b' },
        { ms: 24000, xCm: 9300, yCm: 3600, aimRad: WEST, action: 'anchor_b' },
        { ms: 31000, xCm: 9300, yCm: 4900, aimRad: NORTH, action: 'rotate_a' },
        { ms: 36500, xCm: 9300, yCm: 5850, aimRad: WEST, action: 'flank_a' },
        { ms: 42500, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'defuse' },
        { ms: 50000, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'defuse' },
      ],
      // A1 Voss: West Cut entry to (2000,2340), eliminated by D2 at +12.4s (24.6 m)
      o_voss: [
        { ms: -15000, xCm: 2000, yCm: 1550, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2000, yCm: 1550, aimRad: NORTH, action: 'barrier' },
        { ms: 5000, xCm: 2000, yCm: 2000, aimRad: NORTH, action: 'stage_west' },
        { ms: 10000, xCm: 2000, yCm: 2150, aimRad: NORTH, action: 'wait_smoke' },
        { ms: 12200, xCm: 2000, yCm: 2340, aimRad: NORTH, action: 'entry_exposed' },
        { ms: 12400, xCm: 2000, yCm: 2340, aimRad: NORTH, action: 'eliminated' },
      ],
      // A2 Kyle: West support, casts late flash at +11.9s, withdraws west after A1 falls
      o_kyle: [
        { ms: -15000, xCm: 2300, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2300, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2250, yCm: 2150, aimRad: NORTH, action: 'support_west' },
        { ms: 11900, xCm: 2250, yCm: 2650, aimRad: NORTH, action: 'cast_flash' },
        { ms: 15000, xCm: 2200, yCm: 2900, aimRad: NORTH, action: 'disengage' },
        { ms: 26000, xCm: 2150, yCm: 2100, aimRad: NORTH, action: 'save_west' },
        { ms: 50000, xCm: 2150, yCm: 1850, aimRad: NORTH, action: 'save_west' },
      ],
      // A3 Nia: Scan Dart mid +4.8s -> (6400,3400) -> (6350,4900) -> (6550,5850) -> eliminated +37s by D4
      o_nia: [
        { ms: -15000, xCm: 5400, yCm: 2000, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 5400, yCm: 2000, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 5600, yCm: 2950, aimRad: NORTH, action: 'cast_recon' },
        { ms: 12000, xCm: 6400, yCm: 3400, aimRad: NORTH, action: 'mid_control' },
        { ms: 20000, xCm: 6350, yCm: 4900, aimRad: NORTH, action: 'watch_rotate' },
        { ms: 29000, xCm: 6550, yCm: 5850, aimRad: EAST, action: 'postplant_watch' },
        { ms: 37000, xCm: 6550, yCm: 5850, aimRad: EAST, action: 'eliminated' },
      ],
      // A4 Jun: follow-up smoke in Mid (6400,4650) at +10.8s, pushes A Link south -> eliminated +39s by D2
      o_jun: [
        { ms: -15000, xCm: 5850, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 5850, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 6150, yCm: 2900, aimRad: NORTH, action: 'mid_support' },
        { ms: 10800, xCm: 6250, yCm: 3150, aimRad: NORTH, action: 'cast_smoke' },
        { ms: 22000, xCm: 6650, yCm: 4400, aimRad: NORTH, action: 'push_a_link' },
        { ms: 29500, xCm: 6650, yCm: 5600, aimRad: EAST, action: 'push_a_link' },
        { ms: 33000, xCm: 7150, yCm: 5650, aimRad: NORTH, action: 'hold_a_link' },
        { ms: 39000, xCm: 7150, yCm: 5650, aimRad: NORTH, action: 'eliminated' },
      ],
      // A5 Cor: Spike carrier -> (6500,3450) -> (6500,5550) -> (7900,6100) -> (8300,6300) plant +30.2..34.2s -> eliminated +41s by D3
      o_cor: [
        { ms: -15000, xCm: 6300, yCm: 1900, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 6300, yCm: 1900, aimRad: NORTH, action: 'barrier' },
        { ms: 9000, xCm: 6500, yCm: 3450, aimRad: NORTH, action: 'carry_mid' },
        { ms: 19000, xCm: 6500, yCm: 5550, aimRad: EAST, action: 'push_a' },
        { ms: 26500, xCm: 7900, yCm: 6100, aimRad: EAST, action: 'enter_a' },
        { ms: 30000, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 8150, yCm: 6150, aimRad: WEST, action: 'postplant_cover' },
        { ms: 41000, xCm: 8150, yCm: 6150, aimRad: WEST, action: 'eliminated' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'a',
      reconTarget: [5200, 4800],
      smoke1Center: [2000, 3300],
      smoke2Center: [6400, 4650],
      flashTarget: [2000, 4460],
    }),
    kills: STANDARD_KILLS_A,
    extraBeats: buildDrillExtraBeats({ variant: 'a', plantCm: [8300, 6300], trapMidCm: [2005, 4310] }),
    volumes: buildDrillVolumes({
      prefix: 'quarry-a',
      variant: 'a',
      trapFrom: [1630, 4310],
      trapTo: [2380, 4310],
      reconOrigin: [5600, 2950],
      reconTarget: [5200, 4800],
      smoke1Center: [2000, 3300],
      smoke2Center: [6400, 4650],
      flashTarget: [2000, 4460],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'forward',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'A Site',
      plantCm: [8300, 6300],
      sightlineMeters: 24.6,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2000, 4460] },
      compareCaption: 'Soren → Voss · 24.6 m · Op',
      outcomeSummary: 'Open lane → entry lost → defuse',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · West screen' },
        { ms: 10800, label: 'Jun · Screen' },
        { ms: 11900, label: 'Kyle · Flash cast' },
        { ms: 12100, label: 'West screen clears' },
        { ms: 12400, label: 'Soren → Voss · 24.6 m · Op' },
        { ms: 34200, label: 'Cor · Planted A Site' },
        { ms: 43000, label: 'Lin · Defuse start' },
        { ms: 50000, label: 'Lin · Defused' },
      ],
    },
  };

  const quarryB = {
    id: 'quarry-drill-b',
    variant: 'b',
    label: 'Screened entry',
    map: 'quarry',
    winner: 'meridian',
    tracks: {
      // D1 Kade: trap -4.11s -> support (2340,5000) -> eliminated +15.6s by A1 Voss
      p_kade: [
        { ms: -15000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2015, yCm: 4410, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2100, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2340, yCm: 5000, aimRad: SOUTH, action: 'support_west' },
        { ms: 15600, xCm: 2340, yCm: 5000, aimRad: SOUTH, action: 'eliminated' },
      ],
      // D2 Soren: Deep hold (2000,7000) blocked by Jun's smoke (2000,5600) -> rotates north -> eliminated +39s by A1
      p_soren: [
        { ms: -15000, xCm: 2150, yCm: 7550, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2150, yCm: 7550, aimRad: SOUTH, action: 'barrier' },
        { ms: 5000, xCm: 2000, yCm: 7000, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 18500, xCm: 2000, yCm: 7000, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 23000, xCm: 2250, yCm: 7650, aimRad: EAST, action: 'withdraw_north' },
        { ms: 31000, xCm: 4900, yCm: 7800, aimRad: EAST, action: 'rotate_north' },
        { ms: 37500, xCm: 7250, yCm: 7750, aimRad: WEST, action: 'retake_north' },
        { ms: 39000, xCm: 7250, yCm: 7750, aimRad: WEST, action: 'eliminated' },
      ],
      // D3 Mira: holds A Link -> last defender eliminated at +50.0s by A2 Kyle (ordinal < end)
      p_mira: [
        { ms: -15000, xCm: 7450, yCm: 7650, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 7450, yCm: 7650, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 7250, yCm: 5700, aimRad: WEST, action: 'hold_a_link' },
        { ms: 20000, xCm: 7250, yCm: 5700, aimRad: WEST, action: 'hold_a_link' },
        { ms: 30000, xCm: 7300, yCm: 7300, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 42000, xCm: 7300, yCm: 6150, aimRad: NORTH, action: 'retake_a_link' },
        { ms: 50000, xCm: 7300, yCm: 6150, aimRad: NORTH, action: 'eliminated' },
      ],
      // D4 Tomas: detours north of A corner cover -> eliminated +37s by A3 Nia
      p_tomas: [
        { ms: -15000, xCm: 9550, yCm: 7400, aimRad: WEST, action: 'prep' },
        { ms: 0, xCm: 9550, yCm: 7400, aimRad: WEST, action: 'barrier' },
        { ms: 4000, xCm: 9100, yCm: 7650, aimRad: WEST, action: 'detour_north' },
        { ms: 8500, xCm: 7850, yCm: 7650, aimRad: SOUTH, action: 'detour_north' },
        { ms: 14000, xCm: 7850, yCm: 6300, aimRad: WEST, action: 'anchor_a' },
        { ms: 26000, xCm: 7850, yCm: 7550, aimRad: SOUTH, action: 'retake_setup' },
        { ms: 36500, xCm: 7750, yCm: 6350, aimRad: WEST, action: 'retake_duel' },
        { ms: 37000, xCm: 7750, yCm: 6350, aimRad: WEST, action: 'eliminated' },
      ],
      // D5 Lin: east corridor x=9300 -> rotates A -> starts defuse +43s -> eliminated +44s by A5 Cor (defuse stopped!)
      p_lin: [
        { ms: -15000, xCm: 9450, yCm: 5800, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 9450, yCm: 5800, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 9300, yCm: 4900, aimRad: SOUTH, action: 'check_b' },
        { ms: 10000, xCm: 9300, yCm: 3600, aimRad: WEST, action: 'anchor_b' },
        { ms: 24000, xCm: 9300, yCm: 3600, aimRad: WEST, action: 'anchor_b' },
        { ms: 31000, xCm: 9300, yCm: 4900, aimRad: NORTH, action: 'rotate_a' },
        { ms: 36500, xCm: 9300, yCm: 5850, aimRad: WEST, action: 'flank_a' },
        { ms: 42800, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'defuse' },
        { ms: 44000, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'eliminated' },
      ],
      // A1 Voss: survives +12.4s under screen -> clears trap +14.8s -> kills D1 +15.6s -> flanks North Fork -> kills D2 +39s
      o_voss: [
        { ms: -15000, xCm: 2000, yCm: 1550, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2000, yCm: 1550, aimRad: NORTH, action: 'barrier' },
        { ms: 5000, xCm: 2000, yCm: 2000, aimRad: NORTH, action: 'stage_west' },
        { ms: 10000, xCm: 2000, yCm: 2150, aimRad: NORTH, action: 'wait_screen' },
        { ms: 12400, xCm: 2000, yCm: 2340, aimRad: NORTH, action: 'screened_entry' },
        { ms: 14800, xCm: 2000, yCm: 3600, aimRad: NORTH, action: 'clear_trap' },
        { ms: 15600, xCm: 2000, yCm: 3600, aimRad: bearingRad(2000, 3600, 2340, 5000), action: 'entry_duel' },
        { ms: 22000, xCm: 2000, yCm: 6000, aimRad: NORTH, action: 'push_west' },
        { ms: 28000, xCm: 2100, yCm: 7600, aimRad: EAST, action: 'flank_north' },
        { ms: 36000, xCm: 5400, yCm: 7650, aimRad: EAST, action: 'cut_rotate' },
        { ms: 42000, xCm: 5400, yCm: 7650, aimRad: EAST, action: 'hold_north' },
        { ms: 50000, xCm: 5450, yCm: 7650, aimRad: EAST, action: 'hold_north' },
      ],
      // A2 Kyle: timely flash +10.4s -> supports A1 -> pushes North Fork -> eliminates final defender D3 at +50.0s
      o_kyle: [
        { ms: -15000, xCm: 2300, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2300, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2250, yCm: 2150, aimRad: NORTH, action: 'support_west' },
        { ms: 10400, xCm: 2250, yCm: 2650, aimRad: NORTH, action: 'cast_flash' },
        { ms: 16500, xCm: 2200, yCm: 3900, aimRad: NORTH, action: 'trade_support' },
        { ms: 25000, xCm: 2150, yCm: 6400, aimRad: NORTH, action: 'push_west' },
        { ms: 31000, xCm: 2200, yCm: 7850, aimRad: EAST, action: 'rotate_north' },
        { ms: 39000, xCm: 4800, yCm: 7950, aimRad: EAST, action: 'pinch_a_link' },
        { ms: 43000, xCm: 6050, yCm: 7950, aimRad: EAST, action: 'pinch_a_link' },
        { ms: 48500, xCm: 7300, yCm: 7650, aimRad: SOUTH, action: 'close_round' },
        { ms: 50000, xCm: 7300, yCm: 7650, aimRad: SOUTH, action: 'close_round' },
      ],
      // A3 Nia: Scan Dart +4.8s -> mid control -> kills D4 Tomas at +37s -> survives
      o_nia: [
        { ms: -15000, xCm: 5400, yCm: 2000, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 5400, yCm: 2000, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 5600, yCm: 2950, aimRad: NORTH, action: 'cast_recon' },
        { ms: 12000, xCm: 6400, yCm: 3400, aimRad: NORTH, action: 'mid_control' },
        { ms: 21000, xCm: 6450, yCm: 4900, aimRad: NORTH, action: 'watch_rotate' },
        { ms: 33000, xCm: 6550, yCm: 5750, aimRad: EAST, action: 'postplant_watch' },
        { ms: 37500, xCm: 6550, yCm: 5750, aimRad: EAST, action: 'postplant_watch' },
        { ms: 50000, xCm: 6600, yCm: 5750, aimRad: EAST, action: 'hold_postplant' },
      ],
      // A4 Jun: casts West screening smoke at (2000,5600) at +10.8s -> anchors Mid/A Link -> survives
      o_jun: [
        { ms: -15000, xCm: 5850, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 5850, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 6150, yCm: 2900, aimRad: WEST, action: 'mid_support' },
        { ms: 10800, xCm: 6250, yCm: 3150, aimRad: WEST, action: 'cast_smoke' },
        { ms: 22000, xCm: 6550, yCm: 4400, aimRad: NORTH, action: 'hold_mid' },
        { ms: 36000, xCm: 6550, yCm: 5100, aimRad: NORTH, action: 'watch_flank' },
        { ms: 50000, xCm: 6600, yCm: 5200, aimRad: EAST, action: 'hold_postplant' },
      ],
      // A5 Cor: plants A Site (8300,6300) +30.2..34.2s -> repositions (7650,6000) -> kills D5 Lin +44s stopping defuse!
      o_cor: [
        { ms: -15000, xCm: 6300, yCm: 1900, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 6300, yCm: 1900, aimRad: NORTH, action: 'barrier' },
        { ms: 9000, xCm: 6500, yCm: 3450, aimRad: NORTH, action: 'carry_mid' },
        { ms: 19000, xCm: 6500, yCm: 5550, aimRad: EAST, action: 'push_a' },
        { ms: 26500, xCm: 7900, yCm: 6100, aimRad: EAST, action: 'enter_a' },
        { ms: 30000, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8300, yCm: 6300, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 7650, yCm: 6000, aimRad: bearingRad(7650, 6000, 8300, 6300), action: 'guard_site' },
        { ms: 44500, xCm: 7650, yCm: 6000, aimRad: bearingRad(7650, 6000, 8300, 6300), action: 'deny_defuse' },
        { ms: 50000, xCm: 7650, yCm: 6000, aimRad: EAST, action: 'hold_postplant' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'b',
      reconTarget: [5200, 4800],
      smoke1Center: [2000, 3300],
      smoke2Center: [2000, 5600],
      flashTarget: [2000, 4460],
    }),
    kills: STANDARD_KILLS_B,
    extraBeats: buildDrillExtraBeats({ variant: 'b', plantCm: [8300, 6300], trapMidCm: [2005, 4310] }),
    volumes: buildDrillVolumes({
      prefix: 'quarry-b',
      variant: 'b',
      trapFrom: [1630, 4310],
      trapTo: [2380, 4310],
      reconOrigin: [5600, 2950],
      reconTarget: [5200, 4800],
      smoke1Center: [2000, 3300],
      smoke2Center: [2000, 5600],
      flashTarget: [2000, 4460],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'deep',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'A Site',
      plantCm: [8300, 6300],
      sightlineMeters: 24.6,
      screenStopYCm: 5920,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2000, 4460] },
      compareCaption: 'Screen held · Voss alive',
      outcomeSummary: 'Screen held → entry survived → retake stopped',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · West screen' },
        { ms: 10400, label: 'Kyle · Flash cast' },
        { ms: 10800, label: 'Jun · West screen' },
        { ms: 11600, label: 'Kyle · Flash active' },
        { ms: 12400, label: 'Screen held · Voss alive' },
        { ms: 14800, label: 'Voss · Trap cleared' },
        { ms: 15600, label: 'Voss → Kade · Carbine' },
        { ms: 34200, label: 'Cor · Planted A Site' },
        { ms: 44000, label: 'Cor → Lin · Defuse stopped' },
        { ms: 50000, label: 'Kyle → Mira · Round won' },
      ],
    },
  };

  return { a: quarryA, b: quarryB };
}

// ---------------------------------------------------------------------------
// 2. FOUNDRY DRILLS (A: Open lane, B: Screened entry + Temp Barrier +18..24s)
// ---------------------------------------------------------------------------

function buildFoundryDrillSpecs() {
  // West sightline: (2500,4650) -> (2500,2110) = 25.4 m.
  // B deep: (2500,7050), B screen: (2500,5550) r=320 => cone stops at y=5870 cm.
  // Plant route: (2600,3100) -> (4850,3100) -> (5300,6500) -> (8400,6600) A Bay.
  // B temporary barrier by D5 Lin: +18..24s at (3500,6700)-(4200,6700), thickness 40 cm.

  const foundryA = {
    id: 'foundry-drill-a',
    variant: 'a',
    label: 'Open lane',
    map: 'foundry',
    winner: 'northline',
    tracks: {
      p_kade: [
        { ms: -15000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2500, yCm: 4350, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2800, yCm: 4950, aimRad: SOUTH, action: 'support_kiln' },
        { ms: 17000, xCm: 2800, yCm: 4950, aimRad: SOUTH, action: 'support_kiln' },
        { ms: 24000, xCm: 2900, yCm: 7250, aimRad: EAST, action: 'rotate_bridge' },
        { ms: 33000, xCm: 6200, yCm: 7850, aimRad: EAST, action: 'retake_bridge' },
        { ms: 42000, xCm: 7200, yCm: 7300, aimRad: SOUTH, action: 'cover_defuse' },
        { ms: 50000, xCm: 7200, yCm: 7300, aimRad: SOUTH, action: 'cover_defuse' },
      ],
      p_soren: [
        { ms: -15000, xCm: 2500, yCm: 7350, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2500, yCm: 7350, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 2500, yCm: 4650, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 13200, xCm: 2500, yCm: 4650, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 20500, xCm: 2650, yCm: 7350, aimRad: EAST, action: 'withdraw_furnace' },
        { ms: 29000, xCm: 4600, yCm: 7850, aimRad: EAST, action: 'rotate_bridge' },
        { ms: 37500, xCm: 5700, yCm: 7850, aimRad: SOUTH, action: 'retake_duel' },
        { ms: 40000, xCm: 5700, yCm: 7850, aimRad: SOUTH, action: 'hold_bridge' },
        { ms: 50000, xCm: 6000, yCm: 7850, aimRad: EAST, action: 'cover_defuse' },
      ],
      p_mira: [
        { ms: -15000, xCm: 6800, yCm: 7600, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 6800, yCm: 7600, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 6900, yCm: 6250, aimRad: WEST, action: 'hold_tapway' },
        { ms: 20000, xCm: 6900, yCm: 6250, aimRad: WEST, action: 'hold_tapway' },
        { ms: 28000, xCm: 7200, yCm: 7550, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 40200, xCm: 7250, yCm: 6500, aimRad: EAST, action: 'retake_a_bay' },
        { ms: 50000, xCm: 7350, yCm: 6500, aimRad: WEST, action: 'cover_defuse' },
      ],
      p_tomas: [
        { ms: -15000, xCm: 8700, yCm: 7400, aimRad: WEST, action: 'prep' },
        { ms: 0, xCm: 8700, yCm: 7400, aimRad: WEST, action: 'barrier' },
        { ms: 8000, xCm: 8200, yCm: 7450, aimRad: WEST, action: 'anchor_a_bay' },
        { ms: 24000, xCm: 8200, yCm: 7750, aimRad: WEST, action: 'wait_retake' },
        { ms: 36500, xCm: 7850, yCm: 7750, aimRad: bearingRad(7850, 7750, 6600, 6850), action: 'retake_duel' },
        { ms: 50000, xCm: 7850, yCm: 7750, aimRad: WEST, action: 'cover_defuse' },
      ],
      p_lin: [
        { ms: -15000, xCm: 8700, yCm: 6000, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 8700, yCm: 6000, aimRad: SOUTH, action: 'barrier' },
        { ms: 8000, xCm: 8650, yCm: 4300, aimRad: WEST, action: 'anchor_east' },
        { ms: 24000, xCm: 8650, yCm: 4300, aimRad: WEST, action: 'anchor_east' },
        { ms: 35000, xCm: 8950, yCm: 6050, aimRad: WEST, action: 'flank_a_bay' },
        { ms: 42500, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'defuse' },
        { ms: 50000, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'defuse' },
      ],
      o_voss: [
        { ms: -15000, xCm: 2500, yCm: 1750, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2500, yCm: 1750, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2500, yCm: 1950, aimRad: NORTH, action: 'stage_kiln' },
        { ms: 12200, xCm: 2500, yCm: 2110, aimRad: NORTH, action: 'entry_exposed' },
        { ms: 12400, xCm: 2500, yCm: 2110, aimRad: NORTH, action: 'eliminated' },
      ],
      o_kyle: [
        { ms: -15000, xCm: 2950, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2950, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2800, yCm: 2250, aimRad: NORTH, action: 'support_kiln' },
        { ms: 11900, xCm: 2800, yCm: 2550, aimRad: NORTH, action: 'cast_flash' },
        { ms: 18000, xCm: 2700, yCm: 2200, aimRad: NORTH, action: 'disengage' },
        { ms: 50000, xCm: 2400, yCm: 1700, aimRad: NORTH, action: 'save_south' },
      ],
      o_nia: [
        { ms: -15000, xCm: 4150, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4150, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 4850, yCm: 2750, aimRad: NORTH, action: 'cast_recon' },
        { ms: 14000, xCm: 5200, yCm: 4400, aimRad: NORTH, action: 'tapway_push' },
        { ms: 26000, xCm: 5600, yCm: 6450, aimRad: EAST, action: 'stage_a_bay' },
        { ms: 34500, xCm: 6600, yCm: 6850, aimRad: EAST, action: 'postplant_watch' },
        { ms: 37000, xCm: 6600, yCm: 6850, aimRad: EAST, action: 'eliminated' },
      ],
      o_jun: [
        { ms: -15000, xCm: 4650, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4650, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 10800, xCm: 5150, yCm: 2950, aimRad: NORTH, action: 'cast_smoke' },
        { ms: 22000, xCm: 5300, yCm: 4950, aimRad: NORTH, action: 'tapway_cover' },
        { ms: 34000, xCm: 5550, yCm: 6450, aimRad: NORTH, action: 'watch_bridge' },
        { ms: 39000, xCm: 5550, yCm: 6450, aimRad: NORTH, action: 'eliminated' },
      ],
      o_cor: [
        { ms: -15000, xCm: 3550, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3550, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2600, yCm: 3100, aimRad: EAST, action: 'kiln_turn' },
        { ms: 13000, xCm: 4850, yCm: 3100, aimRad: NORTH, action: 'south_furnace_wrap' },
        { ms: 22000, xCm: 5300, yCm: 6500, aimRad: EAST, action: 'tapway_exit' },
        { ms: 30000, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 8200, yCm: 6400, aimRad: WEST, action: 'postplant_cover' },
        { ms: 41000, xCm: 8200, yCm: 6400, aimRad: WEST, action: 'eliminated' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'a',
      reconTarget: [5300, 5000],
      smoke1Center: [2500, 3300],
      smoke2Center: [5300, 4500],
      flashTarget: [2500, 4450],
    }),
    kills: STANDARD_KILLS_A,
    extraBeats: buildDrillExtraBeats({ variant: 'a', plantCm: [8400, 6600], trapMidCm: [2500, 4250] }),
    volumes: buildDrillVolumes({
      prefix: 'foundry-a',
      variant: 'a',
      trapFrom: [2050, 4250],
      trapTo: [2950, 4250],
      reconOrigin: [4850, 2750],
      reconTarget: [5300, 5000],
      smoke1Center: [2500, 3300],
      smoke2Center: [5300, 4500],
      flashTarget: [2500, 4450],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'forward',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'A Bay',
      plantCm: [8400, 6600],
      sightlineMeters: 25.4,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2500, 4450] },
      compareCaption: 'Soren → Voss · 25.4 m · Op',
      outcomeSummary: 'Open lane → entry lost → defuse',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · Kiln screen' },
        { ms: 10800, label: 'Jun · Tapway screen' },
        { ms: 11900, label: 'Kyle · Flash cast' },
        { ms: 12100, label: 'Kiln screen clears' },
        { ms: 12400, label: 'Soren → Voss · 25.4 m · Op' },
        { ms: 34200, label: 'Cor · Planted A Bay' },
        { ms: 43000, label: 'Lin · Defuse start' },
        { ms: 50000, label: 'Lin · Defused' },
      ],
    },
  };

  const foundryB = {
    id: 'foundry-drill-b',
    variant: 'b',
    label: 'Screened entry',
    map: 'foundry',
    winner: 'meridian',
    tracks: {
      p_kade: [
        { ms: -15000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2500, yCm: 4350, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2500, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2800, yCm: 4950, aimRad: SOUTH, action: 'support_kiln' },
        { ms: 15600, xCm: 2800, yCm: 4950, aimRad: SOUTH, action: 'eliminated' },
      ],
      p_soren: [
        { ms: -15000, xCm: 2500, yCm: 7350, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2500, yCm: 7350, aimRad: SOUTH, action: 'barrier' },
        { ms: 5000, xCm: 2500, yCm: 7050, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 18500, xCm: 2500, yCm: 7050, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 26000, xCm: 3600, yCm: 7650, aimRad: EAST, action: 'rotate_bridge' },
        { ms: 37000, xCm: 6100, yCm: 7900, aimRad: WEST, action: 'retake_bridge' },
        { ms: 39000, xCm: 6100, yCm: 7900, aimRad: WEST, action: 'eliminated' },
      ],
      p_mira: [
        { ms: -15000, xCm: 6800, yCm: 7600, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 6800, yCm: 7600, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 6950, yCm: 7100, aimRad: WEST, action: 'hold_tapway' },
        { ms: 26000, xCm: 7650, yCm: 7500, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 44000, xCm: 7650, yCm: 6750, aimRad: WEST, action: 'retake_a_bay' },
        { ms: 50000, xCm: 7650, yCm: 6750, aimRad: WEST, action: 'eliminated' },
      ],
      p_tomas: [
        { ms: -15000, xCm: 8700, yCm: 7400, aimRad: WEST, action: 'prep' },
        { ms: 0, xCm: 8700, yCm: 7400, aimRad: WEST, action: 'barrier' },
        { ms: 8000, xCm: 8200, yCm: 7450, aimRad: WEST, action: 'anchor_a_bay' },
        { ms: 36500, xCm: 7850, yCm: 7750, aimRad: WEST, action: 'retake_duel' },
        { ms: 37000, xCm: 7850, yCm: 7750, aimRad: WEST, action: 'eliminated' },
      ],
      // D5 Lin: deploys temp barrier at +18s across (3500,6700)-(4200,6700) active +18..24s, then rotates A Bay for defuse +43s -> eliminated +44s
      p_lin: [
        { ms: -15000, xCm: 8700, yCm: 6000, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 8700, yCm: 6000, aimRad: SOUTH, action: 'barrier' },
        { ms: 10000, xCm: 6400, yCm: 6400, aimRad: WEST, action: 'mid_anchor' },
        { ms: 18000, xCm: 5000, yCm: 6700, aimRad: WEST, action: 'cast_barrier' },
        { ms: 26000, xCm: 8000, yCm: 6100, aimRad: WEST, action: 'rotate_a_bay' },
        { ms: 36000, xCm: 8950, yCm: 6200, aimRad: WEST, action: 'wait_defuse' },
        { ms: 42800, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'defuse' },
        { ms: 44000, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'eliminated' },
      ],
      // A1 Voss: survives +12.4s, clears trap +14.8s, kills D1 +15.6s, waits west while temp barrier active +18..24s, then crosses Upper Bridge -> kills D2 +39s
      o_voss: [
        { ms: -15000, xCm: 2500, yCm: 1750, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2500, yCm: 1750, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2500, yCm: 1950, aimRad: NORTH, action: 'stage_kiln' },
        { ms: 12400, xCm: 2500, yCm: 2110, aimRad: NORTH, action: 'screened_entry' },
        { ms: 14800, xCm: 2500, yCm: 3600, aimRad: NORTH, action: 'clear_trap' },
        { ms: 15600, xCm: 2500, yCm: 3600, aimRad: bearingRad(2500, 3600, 2800, 4950), action: 'entry_duel' },
        { ms: 21000, xCm: 2600, yCm: 6150, aimRad: NORTH, action: 'wait_barrier' },
        { ms: 24500, xCm: 2600, yCm: 6600, aimRad: EAST, action: 'barrier_dropped' },
        { ms: 31000, xCm: 3400, yCm: 7600, aimRad: EAST, action: 'cross_bridge' },
        { ms: 37500, xCm: 4300, yCm: 7900, aimRad: EAST, action: 'cut_rotate' },
        { ms: 50000, xCm: 4500, yCm: 7900, aimRad: EAST, action: 'hold_bridge' },
      ],
      // A2 Kyle: timely flash +10.4s -> pushes Kiln -> wraps Tapway -> kills final defender D3 at +50.0s
      o_kyle: [
        { ms: -15000, xCm: 2950, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2950, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2800, yCm: 2250, aimRad: NORTH, action: 'support_kiln' },
        { ms: 10400, xCm: 2800, yCm: 2550, aimRad: NORTH, action: 'cast_flash' },
        { ms: 17000, xCm: 2700, yCm: 3200, aimRad: EAST, action: 'pivot_tapway' },
        { ms: 26000, xCm: 4900, yCm: 3250, aimRad: NORTH, action: 'push_tapway' },
        { ms: 36000, xCm: 5450, yCm: 6500, aimRad: EAST, action: 'pinch_a_bay' },
        { ms: 47000, xCm: 6300, yCm: 6750, aimRad: EAST, action: 'close_round' },
        { ms: 50000, xCm: 6300, yCm: 6750, aimRad: EAST, action: 'close_round' },
      ],
      o_nia: [
        { ms: -15000, xCm: 4150, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4150, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 4850, yCm: 2750, aimRad: NORTH, action: 'cast_recon' },
        { ms: 14000, xCm: 5200, yCm: 4400, aimRad: NORTH, action: 'tapway_push' },
        { ms: 26000, xCm: 5600, yCm: 6450, aimRad: EAST, action: 'stage_a_bay' },
        { ms: 34500, xCm: 6600, yCm: 6850, aimRad: EAST, action: 'postplant_watch' },
        { ms: 50000, xCm: 6600, yCm: 6850, aimRad: EAST, action: 'hold_postplant' },
      ],
      o_jun: [
        { ms: -15000, xCm: 4650, yCm: 1800, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4650, yCm: 1800, aimRad: NORTH, action: 'barrier' },
        { ms: 10800, xCm: 5150, yCm: 2950, aimRad: WEST, action: 'cast_smoke' },
        { ms: 22000, xCm: 5300, yCm: 4950, aimRad: NORTH, action: 'tapway_cover' },
        { ms: 36000, xCm: 5550, yCm: 6050, aimRad: EAST, action: 'watch_flank' },
        { ms: 50000, xCm: 5550, yCm: 6050, aimRad: EAST, action: 'hold_postplant' },
      ],
      o_cor: [
        { ms: -15000, xCm: 3550, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3550, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2600, yCm: 3100, aimRad: EAST, action: 'kiln_turn' },
        { ms: 13000, xCm: 4850, yCm: 3100, aimRad: NORTH, action: 'south_furnace_wrap' },
        { ms: 22000, xCm: 5300, yCm: 6500, aimRad: EAST, action: 'tapway_exit' },
        { ms: 30000, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8400, yCm: 6600, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 7850, yCm: 6200, aimRad: bearingRad(7850, 6200, 8400, 6600), action: 'guard_site' },
        { ms: 50000, xCm: 7850, yCm: 6200, aimRad: EAST, action: 'hold_postplant' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'b',
      reconTarget: [5300, 5000],
      smoke1Center: [2500, 3300],
      smoke2Center: [2500, 5550],
      flashTarget: [2500, 4450],
      extraCasts: [
        { player: 'p_lin', ability: 'temp-barrier', slot: 'ABILITY_2', phase: 'live', ms: 18000, targetCm: [3850, 6700] },
      ],
    }),
    kills: STANDARD_KILLS_B,
    extraBeats: buildDrillExtraBeats({ variant: 'b', plantCm: [8400, 6600], trapMidCm: [2500, 4250] }),
    volumes: buildDrillVolumes({
      prefix: 'foundry-b',
      variant: 'b',
      trapFrom: [2050, 4250],
      trapTo: [2950, 4250],
      reconOrigin: [4850, 2750],
      reconTarget: [5300, 5000],
      smoke1Center: [2500, 3300],
      smoke2Center: [2500, 5550],
      flashTarget: [2500, 4450],
      extraVolumes: [
        {
          id: 'foundry-b-temp-barrier',
          kind: 'barrier',
          owner: 'p_lin',
          ability: 'temp-barrier',
          startMs: 18000,
          endMs: 24000,
          fromCm: [3500, 6700],
          toCm: [4200, 6700],
          thicknessCm: 40,
          blocksSight: true,
          blocksMove: true,
        },
      ],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'deep',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'A Bay',
      plantCm: [8400, 6600],
      sightlineMeters: 25.4,
      screenStopYCm: 5870,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2500, 4450] },
      compareCaption: 'Screen held · Voss alive',
      outcomeSummary: 'Screen held → entry survived → retake stopped',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · Kiln screen' },
        { ms: 10400, label: 'Kyle · Flash cast' },
        { ms: 10800, label: 'Jun · Kiln screen' },
        { ms: 12400, label: 'Screen held · Voss alive' },
        { ms: 14800, label: 'Voss · Trap cleared' },
        { ms: 15600, label: 'Voss → Kade · Carbine' },
        { ms: 18000, label: 'Lin · Temporary barrier' },
        { ms: 34200, label: 'Cor · Planted A Bay' },
        { ms: 44000, label: 'Cor → Lin · Defuse stopped' },
        { ms: 50000, label: 'Kyle → Mira · Round won' },
      ],
    },
  };

  return { a: foundryA, b: foundryB };
}

// ---------------------------------------------------------------------------
// 3. HARBOR DRILLS (internal map `canal`, display `Harbor`)
// ---------------------------------------------------------------------------

function buildHarborDrillSpecs() {
  // West sightline: (2200,4700) -> (2200,2320) = 23.8 m.
  // B deep: (2200,7000), B screen: (2200,5650) r=320 => cone stops at y=5970 cm.
  // South loading plant route: (3000,3050) -> (5400,3050) -> (8300,2900) South Dock.
  // Retake from (5600,6300) descending Central Sluice toward South Dock.

  const harborA = {
    id: 'canal-drill-a',
    variant: 'a',
    label: 'Open lane',
    map: 'canal',
    winner: 'northline',
    tracks: {
      p_kade: [
        { ms: -15000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2200, yCm: 4350, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2500, yCm: 5000, aimRad: SOUTH, action: 'support_lock' },
        { ms: 17000, xCm: 2500, yCm: 5000, aimRad: SOUTH, action: 'support_lock' },
        { ms: 25000, xCm: 2700, yCm: 6450, aimRad: EAST, action: 'rotate_sluice' },
        { ms: 33000, xCm: 5600, yCm: 6450, aimRad: SOUTH, action: 'retake_sluice' },
        { ms: 43000, xCm: 5600, yCm: 4800, aimRad: SOUTH, action: 'cover_defuse' },
        { ms: 50000, xCm: 5800, yCm: 3600, aimRad: EAST, action: 'cover_defuse' },
      ],
      p_soren: [
        { ms: -15000, xCm: 2200, yCm: 7350, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2200, yCm: 7350, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 2200, yCm: 4700, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 13200, xCm: 2200, yCm: 4700, aimRad: SOUTH, action: 'forward_hold' },
        { ms: 20500, xCm: 2400, yCm: 6600, aimRad: EAST, action: 'withdraw_north' },
        { ms: 29000, xCm: 5650, yCm: 6300, aimRad: SOUTH, action: 'enter_sluice' },
        { ms: 38200, xCm: 5650, yCm: 3600, aimRad: bearingRad(5650, 3600, 7250, 3250), action: 'retake_duel' },
        { ms: 50000, xCm: 5900, yCm: 3500, aimRad: EAST, action: 'cover_defuse' },
      ],
      p_mira: [
        { ms: -15000, xCm: 5650, yCm: 7600, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 5650, yCm: 7600, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 5650, yCm: 6300, aimRad: SOUTH, action: 'hold_sluice' },
        { ms: 22000, xCm: 5650, yCm: 6300, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 29000, xCm: 8150, yCm: 6050, aimRad: SOUTH, action: 'rotate_east_quay' },
        { ms: 35500, xCm: 8150, yCm: 3600, aimRad: WEST, action: 'descend_east_quay' },
        { ms: 40500, xCm: 7250, yCm: 2850, aimRad: EAST, action: 'retake_dock' },
        { ms: 50000, xCm: 7350, yCm: 2850, aimRad: WEST, action: 'cover_defuse' },
      ],
      p_tomas: [
        { ms: -15000, xCm: 7800, yCm: 7500, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 7800, yCm: 7500, aimRad: SOUTH, action: 'barrier' },
        { ms: 10000, xCm: 6200, yCm: 6950, aimRad: SOUTH, action: 'anchor_pump' },
        { ms: 26000, xCm: 6100, yCm: 6850, aimRad: SOUTH, action: 'anchor_pump' },
        { ms: 32000, xCm: 5600, yCm: 6300, aimRad: SOUTH, action: 'retake_sluice' },
        { ms: 36500, xCm: 5600, yCm: 5600, aimRad: SOUTH, action: 'retake_duel' },
        { ms: 44000, xCm: 5600, yCm: 4300, aimRad: SOUTH, action: 'cover_defuse' },
        { ms: 50000, xCm: 5600, yCm: 3800, aimRad: EAST, action: 'cover_defuse' },
      ],
      p_lin: [
        { ms: -15000, xCm: 8500, yCm: 5800, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 8500, yCm: 5800, aimRad: SOUTH, action: 'barrier' },
        { ms: 9000, xCm: 8800, yCm: 3600, aimRad: WEST, action: 'anchor_dock' },
        { ms: 22000, xCm: 8800, yCm: 5600, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 36000, xCm: 8800, yCm: 4400, aimRad: SOUTH, action: 'flank_dock' },
        { ms: 42500, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'defuse' },
        { ms: 50000, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'defuse' },
      ],
      o_voss: [
        { ms: -15000, xCm: 2200, yCm: 1750, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2200, yCm: 1750, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2200, yCm: 2100, aimRad: NORTH, action: 'stage_lock' },
        { ms: 12200, xCm: 2200, yCm: 2320, aimRad: NORTH, action: 'entry_exposed' },
        { ms: 12400, xCm: 2200, yCm: 2320, aimRad: NORTH, action: 'eliminated' },
      ],
      o_kyle: [
        { ms: -15000, xCm: 2700, yCm: 1700, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2700, yCm: 1700, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2550, yCm: 2250, aimRad: NORTH, action: 'support_lock' },
        { ms: 11900, xCm: 2550, yCm: 2650, aimRad: NORTH, action: 'cast_flash' },
        { ms: 20000, xCm: 2550, yCm: 2100, aimRad: NORTH, action: 'disengage' },
        { ms: 50000, xCm: 2650, yCm: 1650, aimRad: NORTH, action: 'save_south' },
      ],
      o_nia: [
        { ms: -15000, xCm: 3550, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3550, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 4200, yCm: 2800, aimRad: NORTH, action: 'cast_recon' },
        { ms: 16000, xCm: 5400, yCm: 3450, aimRad: NORTH, action: 'watch_sluice' },
        { ms: 34000, xCm: 5600, yCm: 3550, aimRad: NORTH, action: 'postplant_watch' },
        { ms: 37000, xCm: 5600, yCm: 3550, aimRad: NORTH, action: 'eliminated' },
      ],
      o_jun: [
        { ms: -15000, xCm: 4100, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4100, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 10800, xCm: 5100, yCm: 2700, aimRad: NORTH, action: 'cast_smoke' },
        { ms: 24000, xCm: 6500, yCm: 3250, aimRad: NORTH, action: 'escort_dock' },
        { ms: 34000, xCm: 7250, yCm: 3250, aimRad: WEST, action: 'postplant_watch' },
        { ms: 39000, xCm: 7250, yCm: 3250, aimRad: WEST, action: 'eliminated' },
      ],
      o_cor: [
        { ms: -15000, xCm: 3000, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3000, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 8000, xCm: 3000, yCm: 3050, aimRad: EAST, action: 'south_apron' },
        { ms: 18000, xCm: 5400, yCm: 3050, aimRad: EAST, action: 'south_loading' },
        { ms: 30000, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 8150, yCm: 2700, aimRad: WEST, action: 'postplant_cover' },
        { ms: 41000, xCm: 8150, yCm: 2700, aimRad: WEST, action: 'eliminated' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'a',
      reconTarget: [5600, 4800],
      smoke1Center: [2200, 3300],
      smoke2Center: [5600, 4700],
      flashTarget: [2200, 4450],
    }),
    kills: STANDARD_KILLS_A,
    extraBeats: buildDrillExtraBeats({ variant: 'a', plantCm: [8300, 2900], trapMidCm: [2200, 4250] }),
    volumes: buildDrillVolumes({
      prefix: 'canal-a',
      variant: 'a',
      trapFrom: [1750, 4250],
      trapTo: [2650, 4250],
      reconOrigin: [4200, 2800],
      reconTarget: [5600, 4800],
      smoke1Center: [2200, 3300],
      smoke2Center: [5600, 4700],
      flashTarget: [2200, 4450],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'forward',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'South Dock',
      plantCm: [8300, 2900],
      sightlineMeters: 23.8,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2200, 4450] },
      compareCaption: 'Soren → Voss · 23.8 m · Op',
      outcomeSummary: 'Open lane → entry lost → defuse',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · Lock screen' },
        { ms: 10800, label: 'Jun · Sluice screen' },
        { ms: 11900, label: 'Kyle · Flash cast' },
        { ms: 12100, label: 'Lock screen clears' },
        { ms: 12400, label: 'Soren → Voss · 23.8 m · Op' },
        { ms: 34200, label: 'Cor · Planted South Dock' },
        { ms: 43000, label: 'Lin · Defuse start' },
        { ms: 50000, label: 'Lin · Defused' },
      ],
    },
  };

  const harborB = {
    id: 'canal-drill-b',
    variant: 'b',
    label: 'Screened entry',
    map: 'canal',
    winner: 'meridian',
    tracks: {
      p_kade: [
        { ms: -15000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -7000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep' },
        { ms: -4110, xCm: 2200, yCm: 4350, aimRad: SOUTH, action: 'cast_trap' },
        { ms: -1000, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'prep_hold' },
        { ms: 0, xCm: 2200, yCm: 5400, aimRad: SOUTH, action: 'barrier' },
        { ms: 4000, xCm: 2500, yCm: 5000, aimRad: SOUTH, action: 'support_lock' },
        { ms: 15600, xCm: 2500, yCm: 5000, aimRad: SOUTH, action: 'eliminated' },
      ],
      p_soren: [
        { ms: -15000, xCm: 2200, yCm: 7350, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 2200, yCm: 7350, aimRad: SOUTH, action: 'barrier' },
        { ms: 5000, xCm: 2200, yCm: 7000, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 18500, xCm: 2200, yCm: 7000, aimRad: SOUTH, action: 'deep_hold' },
        { ms: 29000, xCm: 4800, yCm: 6400, aimRad: EAST, action: 'rotate_sluice' },
        { ms: 37500, xCm: 5650, yCm: 6400, aimRad: WEST, action: 'retake_sluice' },
        { ms: 39000, xCm: 5650, yCm: 6400, aimRad: WEST, action: 'eliminated' },
      ],
      p_mira: [
        { ms: -15000, xCm: 5650, yCm: 7600, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 5650, yCm: 7600, aimRad: SOUTH, action: 'barrier' },
        { ms: 6000, xCm: 5650, yCm: 6300, aimRad: SOUTH, action: 'hold_sluice' },
        { ms: 24000, xCm: 5650, yCm: 6300, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 32000, xCm: 8150, yCm: 6050, aimRad: SOUTH, action: 'rotate_east_quay' },
        { ms: 39000, xCm: 8150, yCm: 3650, aimRad: WEST, action: 'descend_east_quay' },
        { ms: 44000, xCm: 7250, yCm: 3150, aimRad: WEST, action: 'retake_dock' },
        { ms: 50000, xCm: 7250, yCm: 3150, aimRad: WEST, action: 'eliminated' },
      ],
      p_tomas: [
        { ms: -15000, xCm: 7800, yCm: 7500, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 7800, yCm: 7500, aimRad: SOUTH, action: 'barrier' },
        { ms: 10000, xCm: 6200, yCm: 6950, aimRad: SOUTH, action: 'anchor_pump' },
        { ms: 26000, xCm: 6100, yCm: 6850, aimRad: SOUTH, action: 'anchor_pump' },
        { ms: 32000, xCm: 5600, yCm: 6300, aimRad: SOUTH, action: 'retake_sluice' },
        { ms: 36500, xCm: 5600, yCm: 5600, aimRad: SOUTH, action: 'retake_duel' },
        { ms: 37000, xCm: 5600, yCm: 5600, aimRad: SOUTH, action: 'eliminated' },
      ],
      p_lin: [
        { ms: -15000, xCm: 8500, yCm: 5800, aimRad: SOUTH, action: 'prep' },
        { ms: 0, xCm: 8500, yCm: 5800, aimRad: SOUTH, action: 'barrier' },
        { ms: 9000, xCm: 8800, yCm: 3600, aimRad: WEST, action: 'anchor_dock' },
        { ms: 22000, xCm: 8800, yCm: 5600, aimRad: SOUTH, action: 'wait_retake' },
        { ms: 36000, xCm: 8800, yCm: 4400, aimRad: SOUTH, action: 'flank_dock' },
        { ms: 42800, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'defuse' },
        { ms: 44000, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'eliminated' },
      ],
      o_voss: [
        { ms: -15000, xCm: 2200, yCm: 1750, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2200, yCm: 1750, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2200, yCm: 2100, aimRad: NORTH, action: 'stage_lock' },
        { ms: 12400, xCm: 2200, yCm: 2320, aimRad: NORTH, action: 'screened_entry' },
        { ms: 14800, xCm: 2200, yCm: 3600, aimRad: NORTH, action: 'clear_trap' },
        { ms: 15600, xCm: 2200, yCm: 3600, aimRad: bearingRad(2200, 3600, 2500, 5000), action: 'entry_duel' },
        { ms: 24000, xCm: 2250, yCm: 6400, aimRad: EAST, action: 'flank_pump' },
        { ms: 36000, xCm: 4200, yCm: 6400, aimRad: EAST, action: 'cut_rotate' },
        { ms: 50000, xCm: 4400, yCm: 6400, aimRad: EAST, action: 'hold_pump' },
      ],
      o_kyle: [
        { ms: -15000, xCm: 2700, yCm: 1700, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 2700, yCm: 1700, aimRad: NORTH, action: 'barrier' },
        { ms: 6000, xCm: 2550, yCm: 2250, aimRad: NORTH, action: 'support_lock' },
        { ms: 10400, xCm: 2550, yCm: 2650, aimRad: NORTH, action: 'cast_flash' },
        { ms: 19000, xCm: 3000, yCm: 3350, aimRad: EAST, action: 'pivot_south' },
        { ms: 33000, xCm: 5200, yCm: 3350, aimRad: EAST, action: 'support_dock' },
        { ms: 46500, xCm: 5750, yCm: 3550, aimRad: EAST, action: 'close_round' },
        { ms: 50000, xCm: 5750, yCm: 3550, aimRad: EAST, action: 'close_round' },
      ],
      o_nia: [
        { ms: -15000, xCm: 3550, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3550, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 4800, xCm: 4200, yCm: 2800, aimRad: NORTH, action: 'cast_recon' },
        { ms: 16000, xCm: 5400, yCm: 3450, aimRad: NORTH, action: 'watch_sluice' },
        { ms: 34000, xCm: 5600, yCm: 3550, aimRad: NORTH, action: 'postplant_watch' },
        { ms: 44000, xCm: 5300, yCm: 3550, aimRad: EAST, action: 'hold_postplant' },
        { ms: 50000, xCm: 5300, yCm: 3550, aimRad: EAST, action: 'hold_postplant' },
      ],
      o_jun: [
        { ms: -15000, xCm: 4100, yCm: 1650, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 4100, yCm: 1650, aimRad: NORTH, action: 'barrier' },
        { ms: 10800, xCm: 5100, yCm: 2700, aimRad: WEST, action: 'cast_smoke' },
        { ms: 26000, xCm: 6450, yCm: 2450, aimRad: EAST, action: 'escort_dock' },
        { ms: 50000, xCm: 6600, yCm: 2450, aimRad: NORTH, action: 'hold_postplant' },
      ],
      o_cor: [
        { ms: -15000, xCm: 3000, yCm: 1850, aimRad: NORTH, action: 'prep' },
        { ms: 0, xCm: 3000, yCm: 1850, aimRad: NORTH, action: 'barrier' },
        { ms: 8000, xCm: 3000, yCm: 3050, aimRad: EAST, action: 'south_apron' },
        { ms: 18000, xCm: 5400, yCm: 3050, aimRad: EAST, action: 'south_loading' },
        { ms: 30000, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'plant' },
        { ms: 34400, xCm: 8300, yCm: 2900, aimRad: WEST, action: 'plant' },
        { ms: 38000, xCm: 7550, yCm: 2550, aimRad: bearingRad(7550, 2550, 8300, 2900), action: 'guard_site' },
        { ms: 50000, xCm: 7550, yCm: 2550, aimRad: EAST, action: 'hold_postplant' },
      ],
    },
    casts: buildDrillCasts({
      variant: 'b',
      reconTarget: [5600, 4800],
      smoke1Center: [2200, 3300],
      smoke2Center: [2200, 5650],
      flashTarget: [2200, 4450],
    }),
    kills: STANDARD_KILLS_B,
    extraBeats: buildDrillExtraBeats({ variant: 'b', plantCm: [8300, 2900], trapMidCm: [2200, 4250] }),
    volumes: buildDrillVolumes({
      prefix: 'canal-b',
      variant: 'b',
      trapFrom: [1750, 4250],
      trapTo: [2650, 4250],
      reconOrigin: [4200, 2800],
      reconTarget: [5600, 4800],
      smoke1Center: [2200, 3300],
      smoke2Center: [2200, 5650],
      flashTarget: [2200, 4450],
    }),
    cues: {
      defaultCueMs: 12200,
      compareCueMs: 12400,
      contactMs: 12400,
      holdRole: 'deep',
      focalPlayer: 'p_soren',
      entryPlayer: 'o_voss',
      plantSite: 'South Dock',
      plantCm: [8300, 2900],
      sightlineMeters: 23.8,
      screenStopYCm: 5970,
      flashSpec: { delayMs: 1200, durationMs: 1200, defaultLeadMs: 2000, targetCm: [2200, 4450] },
      compareCaption: 'Screen held · Voss alive',
      outcomeSummary: 'Screen held → entry survived → retake stopped',
      beats: [
        { ms: -4110, label: 'Kade · Wire Anchor' },
        { ms: 8000, label: 'Mira · Lock screen' },
        { ms: 10400, label: 'Kyle · Flash cast' },
        { ms: 10800, label: 'Jun · Lock screen' },
        { ms: 12400, label: 'Screen held · Voss alive' },
        { ms: 14800, label: 'Voss · Trap cleared' },
        { ms: 15600, label: 'Voss → Kade · Carbine' },
        { ms: 34200, label: 'Cor · Planted South Dock' },
        { ms: 44000, label: 'Cor → Lin · Defuse stopped' },
        { ms: 50000, label: 'Kyle → Mira · Round won' },
      ],
    },
  };

  return { a: harborA, b: harborB };
}

const DRILL_SPEC_BUILDERS = Object.freeze({
  quarry: buildQuarryDrillSpecs,
  foundry: buildFoundryDrillSpecs,
  canal: buildHarborDrillSpecs,
});

const drillPairCache = new Map();

/**
 * Compile and return the deterministic 5v5 drill pair `{ a, b }` for a synthetic map ID.
 * Accepts only known synthetic keys (`quarry`, `foundry`, `canal`); returns `null` otherwise.
 *
 * @param {string} mapId
 * @returns {{ a: object, b: object } | null}
 */
export function getDrillPair(mapId) {
  if (!mapId || !Object.prototype.hasOwnProperty.call(DRILL_SPEC_BUILDERS, mapId)) {
    return null;
  }
  if (!drillPairCache.has(mapId)) {
    const raw = DRILL_SPEC_BUILDERS[mapId]();
    drillPairCache.set(mapId, {
      a: compileDrillSpec(raw.a),
      b: compileDrillSpec(raw.b),
    });
  }
  return drillPairCache.get(mapId);
}

/**
 * Return active tactical volumes (`smoke`, `barrier`, `trap`, `flash`, `recon`) at tMs.
 * Uses half-open [startMs, endMs) windows.
 */
export function getDrillActiveVolumesAt(drill, tMs) {
  const volumes = drill?.volumes ?? [];
  return volumes.filter((v) => tMs >= v.startMs && tMs < v.endMs);
}

/**
 * Resolve active long-rifle holder at timestamp tMs under half-open [start, end) ownership.
 */
export function getDrillHolderAt(drill, tMs, weaponId = 'long-rifle') {
  const spans = drill?.round?.spans ?? [];
  const active = spans.find((s) => s.weapon === weaponId && tMs >= s.start && tMs < s.end);
  return active ? active.player : null;
}

/**
 * Interpolate a player's drill aim angle at tMs from `drill.aimKeys`.
 */
export function getDrillAimRadAt(drill, playerId, tMs) {
  const keys = drill?.aimKeys?.[playerId];
  if (!Array.isArray(keys) || keys.length === 0) return null;
  if (tMs <= keys[0].ms) return keys[0].aimRad;
  const last = keys[keys.length - 1];
  if (tMs >= last.ms) return last.aimRad;
  for (let i = 1; i < keys.length; i += 1) {
    const a = keys[i - 1];
    const b = keys[i];
    if (tMs <= b.ms) {
      const dt = b.ms - a.ms;
      if (dt <= 0) return b.aimRad;
      const u = (tMs - a.ms) / dt;
      return a.aimRad + angleDelta(a.aimRad, b.aimRad) * u;
    }
  }
  return last.aimRad;
}

/**
 * Compute the clipped tactical sight cone for the active weapon holder at timestamp tMs.
 * Returns null if the holder is dead, no longer holds the weapon, or has no sample at tMs.
 */
export function getDrillSightConeAt(drill, tMs, options = {}) {
  const mapDef = getFictionMapStrict(drill?.map);
  if (!mapDef) return null;
  const holderId = options.playerId ?? getDrillHolderAt(drill, tMs);
  if (!holderId) return null;

  // Locate exact or bracketed sample for holderId
  const pSamples = (drill.round.samples ?? []).filter((s) => s.player === holderId);
  let sample = null;
  for (let i = pSamples.length - 1; i >= 0; i -= 1) {
    if (pSamples[i].ms <= tMs) {
      sample = pSamples[i];
      break;
    }
  }
  if (!sample || !sample.xy || sample.alive === false) return null;

  const aimRad = getDrillAimRadAt(drill, holderId, tMs);
  if (aimRad === null) return null;

  const activeVolumes = getDrillActiveVolumesAt(drill, tMs);
  const smokes = activeVolumes.filter((v) => v.kind === 'smoke' && v.blocksSight);
  const barriers = activeVolumes.filter((v) => v.kind === 'barrier' && v.blocksSight);

  return clipSightConeCm([sample.xy[0] / 10, sample.xy[1] / 10], aimRad, {
    halfAngleRad: options.halfAngleRad ?? (7 * Math.PI) / 180,
    maxRangeCm: options.maxRangeCm ?? 3600,
    outerShell: mapDef.outerShell,
    obstacles: getMapObstacleRects(mapDef),
    barriers,
    smokes,
  });
}

/**
 * Educational split-conformal calibration radius demo (§4, §10 D09/D10).
 * Passes `n` deterministic synthetic residuals `i / 20 m` (i = 1..n) directly to
 * `engine/uncertainty.mjs` `computeCalibrationRadius`.
 * - n = 39 => rank ceil(40 * 0.95) = 38 => r95 = 1.90 m
 * - n = 18 => rank ceil(19 * 0.95) = 19 > 18 => r95 = null
 * Never fabricates a promoted model or real-data accuracy claim.
 *
 * @param {number} [n=39]
 * @param {number} [alpha=0.95]
 */
export function getCalibrationDemo(n = 39, alpha = 0.95) {
  const count = Number.isInteger(n) && n >= 0 ? n : 39;
  const residualsM = [];
  for (let i = 1; i <= count; i += 1) {
    residualsM.push(i / 20);
  }
  const cal = computeCalibrationRadius(residualsM, alpha);
  const radiusM = cal.radiusM === null ? null : Number(cal.radiusM.toFixed(4));
  const radiusMm = radiusM === null ? null : roundHalfAway(radiusM * 1000);

  return {
    synthetic: true,
    educationalOnly: true,
    promoted: false,
    productionWithheld: true,
    level: radiusM === null ? 'abstain' : 'diagnostic',
    alpha: cal.alpha,
    n: cal.m,
    rank: cal.rank,
    residualsM,
    radiusM,
    radiusMm,
    centerCm: [2000, 4600],
    label: radiusM === null
      ? `Synthetic residuals · n=${cal.m} · rank ${cal.rank} > ${cal.m} (withheld)`
      : `Synthetic residuals · r95 ${radiusM.toFixed(2)} m · n=${cal.m}`,
    disclaimer: 'Production landing withheld',
  };
}
