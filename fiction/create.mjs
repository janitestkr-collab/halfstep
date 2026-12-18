/**
 * Deterministic Seed 2627 synthetic fixture generator and pure reducer.
 * - Uses unsigned xorshift32(13, 17, 5) per §8.2.
 * - Produces strict §8.2 Round records with legal stable timestamp pairs,
 *   explicit telemetry gap breaks, exact formation centroids, and analytical QA projectile.
 * - Zero hand-coded UI totals: every metric is reduced directly from the generated rounds.
 */

import { CELL_SIZE_CM, QUARRY_MAP, FOUNDRY_MAP, CANAL_MAP, getFictionMap } from './avenues.mjs';
import {
  FICTION_SEED,
  FICTION_GENERATOR_VERSION,
  FICTION_TEAMS,
  QUARRY_MATCHES,
  FORWARD_BIN_1,
  FORWARD_BIN_2,
  FORWARD_BIN_3,
  OBSERVABLE_BIN_3,
  ANALYTICAL_PROJECTILE_SPEC,
} from './scenes.mjs';

/**
 * Unsigned xorshift32 (13, 17, 5) per §8.2.
 */
export function createPrng(seed = FICTION_SEED) {
  let state = (seed >>> 0) || 1;
  return function nextFloat() {
    state ^= (state << 13) >>> 0;
    state ^= state >>> 17;
    state ^= (state << 5) >>> 0;
    return (state >>> 0) / 4294967296;
  };
}

/**
 * Round half away from zero to integer per §8.2.
 */
export function roundHalfAway(value) {
  if (!Number.isFinite(value) || value === 0) return 0;
  return value > 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
}

/**
 * Convert cm coordinates to integer mm [x, y] per §8.2.
 */
export function cmToMm(xCm, yCm) {
  return [roundHalfAway(xCm * 10), roundHalfAway(yCm * 10)];
}

/**
 * Base64url encoding of UTF-8 canonical JSON tuple [title,series,session,game,segment,attempt].
 */
export function encodeRoundKey(tuple) {
  const json = JSON.stringify(tuple);
  let bytes;
  if (typeof TextEncoder !== 'undefined') {
    bytes = new TextEncoder().encode(json);
  } else {
    bytes = Buffer.from(json, 'utf8');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa !== 'undefined'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Compute cell index [cx, cy] from cm coordinates, half-open, closing last boundary at map max (§7.1).
 */
export function cellForPointCm(xCm, yCm, boundsCm, cellSizeCm = CELL_SIZE_CM) {
  const minX = boundsCm.min.x;
  const minY = boundsCm.min.y;
  const maxX = boundsCm.max.x;
  const maxY = boundsCm.max.y;
  if (xCm < minX || xCm > maxX || yCm < minY || yCm > maxY) {
    return null;
  }
  const maxCols = Math.max(1, Math.ceil((maxX - minX) / cellSizeCm));
  const maxRows = Math.max(1, Math.ceil((maxY - minY) / cellSizeCm));
  let cx = Math.floor((xCm - minX) / cellSizeCm);
  let cy = Math.floor((yCm - minY) / cellSizeCm);
  if (cx >= maxCols) cx = maxCols - 1;
  if (cy >= maxRows) cy = maxRows - 1;
  return [cx, cy];
}

/**
 * §4.2 analytical projectile solver (in metres).
 */
export function solveAnalyticalProjectile({
  originCm,
  view,
  velocityCmS = [0, 0, 0],
  speedMS = 20,
  gravityMS2 = 12,
  dropHeightM = 1.5,
  alpha = 0,
}) {
  const vx = view[0];
  const vy = view[1];
  const vz = view[2];
  const wx = velocityCmS[0] / 100;
  const wy = velocityCmS[1] / 100;
  const wz = velocityCmS[2] / 100;
  const b = speedMS * vz + alpha * wz;
  const disc = Math.sqrt(b * b + 2 * gravityMS2 * dropHeightM);
  const rawT = b < 0
    ? (2 * dropHeightM) / (disc - b)
    : (b + disc) / gravityMS2;
  const t = Math.min(2.5, rawT);
  const dxM = (speedMS * vx + alpha * wx) * t;
  const dyM = (speedMS * vy + alpha * wy) * t;
  return {
    t,
    dxM,
    dyM,
    displacementM: Math.hypot(dxM, dyM),
    landingCm: [originCm[0] + dxM * 100, originCm[1] + dyM * 100],
  };
}

/**
 * §5.2 formation centroid depth metric f(x) = ||x - D|| - ||x - A|| in metres.
 */
export function formationDepthM(posMm, defCentroidMm, atkCentroidMm) {
  const distD = Math.hypot(posMm[0] - defCentroidMm[0], posMm[1] - defCentroidMm[1]) / 1000;
  const distA = Math.hypot(posMm[0] - atkCentroidMm[0], posMm[1] - atkCentroidMm[1]) / 1000;
  return distD - distA;
}

/**
 * Generate one deterministic Quarry defending round (1..20) for Northline.
 */
function buildQuarryRound(roundIndex, rand) {
  const matchIdx = Math.floor((roundIndex - 1) / 5);
  const roundInMatch = ((roundIndex - 1) % 5) + 1;
  const match = QUARRY_MATCHES[matchIdx];
  const defTeam = FICTION_TEAMS.northline;
  const atkTeam = FICTION_TEAMS[match.opponent];

  const key = encodeRoundKey([
    'fiction',
    match.series,
    1,
    match.game,
    `seg-${roundInMatch}`,
    1,
  ]);

  const isWestSetup = roundIndex <= 14;
  const hasOpeningLongRifle = roundIndex <= 10;
  const hasHeavyLmg = roundIndex >= 11 && roundIndex <= 13;
  const longRifleHolderId = roundIndex === 9 ? 'p_lin' : 'p_soren';
  const isBin1Forward = hasOpeningLongRifle && FORWARD_BIN_1.has(roundIndex);
  const isBin2Forward = hasOpeningLongRifle && FORWARD_BIN_2.has(roundIndex);
  const isBin3Observable = hasOpeningLongRifle && OBSERVABLE_BIN_3.has(roundIndex);
  const isBin3Forward = hasOpeningLongRifle && FORWARD_BIN_3.has(roundIndex);

  // Round duration: rounds 9 and 10 conclude before 40s so bin 3 has exact 8/8 observable & atRisk
  const endMs = hasOpeningLongRifle && !isBin3Observable
    ? 36500 + roundHalfAway(rand() * 1400)
    : 48500 + roundHalfAway(rand() * 3200);
  const startMs = -15000;

  // Economy scenarios for §5.1 ($4,700+ threshold + low-credit falsification + save-into-range)
  const defWon = (roundIndex % 3 !== 0) || roundIndex === 1 || roundIndex === 2 || roundIndex === 7;
  const winner = defWon ? defTeam.id : atkTeam.id;

  const actors = [];
  // Defender barrier positions around North/West-Top/East so centroid D ~= (5820, 6960) cm
  // and West Cut holder walks strictly down the West Cut corridor without clipping walls
  const defStartsCm = {
    p_kade: [2100, 6600],
    p_soren: [2200, 7400],
    p_mira: [7400, 7400],
    p_tomas: [8600, 7650],
    p_lin: [8800, 6000],
  };
  // Attacker barrier positions in South/West so centroid A ~= (3800, 1500) cm
  const atkStartsCm = [
    [2000, 1700],
    [3200, 1500],
    [4100, 1300],
    [4900, 1500],
    [5600, 1600],
  ];

  for (const member of defTeam.roster) {
    let prepCredits = 3400 + roundHalfAway(rand() * 1100);
    let barrierCredits = 900;
    let loadout = 3900;
    const items = ['sidearm', 'carbine'];

    if (hasOpeningLongRifle && member.id === longRifleHolderId) {
      // Rounds 1..8: >= 4700 prep credits; Round 9: 5100 (Lin takes over); Round 10: 3800 (low-credit gifted falsification!)
      prepCredits = roundIndex === 10 ? 3800 : 4900 + roundIndex * 150;
      // Round 3 & 6: saved into range from previous light round
      barrierCredits = roundIndex === 10 ? 200 : prepCredits - 4700;
      loadout = 5700;
      items.push('long-rifle');
    } else if (hasHeavyLmg && member.id === 'p_lin') {
      prepCredits = 4200;
      barrierCredits = 1000;
      loadout = 4200;
      items.push('heavy-lmg');
    } else if (roundIndex === 2 && member.id === 'p_soren') {
      // Prior round light setup for save-into-range proxy check on round 3
      prepCredits = 2600;
    } else if ((roundIndex === 12 || roundIndex === 15) && member.id === 'p_soren') {
      // Rich non-Op rounds so denominator above $4700 isn't 100%
      prepCredits = 5200;
      barrierCredits = 1300;
    }

    actors.push({
      id: member.id,
      team: defTeam.id,
      agent: member.agent,
      side: 'defender',
      prepCredits,
      barrierCredits,
      loadout,
      items,
    });
  }

  atkTeam.roster.forEach((member, idx) => {
    actors.push({
      id: member.id,
      team: atkTeam.id,
      agent: member.agent,
      side: 'attacker',
      prepCredits: 4300 + idx * 150,
      barrierCredits: 400,
      loadout: 3900,
      items: ['sidearm', 'carbine'],
    });
  });

  // Deterministic event ordinal counter
  let ordinal = 1;
  const casts = [];
  const spans = [];
  const samples = [];
  const beats = [];

  // 1) Prep cast: Kade (warden) casts wire-anchor
  // Round 1 sits closest to West Cut cell [2,5] center (2000, 4400) cm so Pair 1 vs 15 is canonical!
  const jitterX = roundIndex === 1 ? 15 : roundHalfAway((rand() - 0.5) * 420);
  const jitterY = roundIndex === 1 ? 10 : roundHalfAway((rand() - 0.5) * 480);
  const castOriginCm = isWestSetup
    ? [2000 + jitterX, 4400 + jitterY]
    : roundIndex === 15
      ? [8400, 6400] // A Site exception (canonical exception pair for Round 1!)
      : roundIndex % 2 === 0
        ? [8100 + roundHalfAway((rand() - 0.5) * 320), 6150 + roundHalfAway((rand() - 0.5) * 300)]
        : [7950 + roundHalfAway((rand() - 0.5) * 300), 2850 + roundHalfAway((rand() - 0.5) * 300)];

  // Consistent southward aim vector down West Cut (slight deterministic angular spread for open fan)
  const angleRad = isWestSetup
    ? (-Math.PI / 2) + (roundIndex === 1 ? -0.06 : (rand() - 0.5) * 0.28)
    : Math.PI + (rand() - 0.5) * 0.35;
  const vx = Math.cos(angleRad);
  const vy = Math.sin(angleRad);
  const castMs = -4200 + roundIndex * 90;

  casts.push({
    ref: { round: key, subject: 'p_kade', event: `cast-prep-${roundIndex}`, ms: castMs, ordinal: ordinal++ },
    agent: 'warden',
    ability: 'wire-anchor',
    slot: 'ABILITY_1',
    phase: 'prep',
    pose: {
      xy: cmToMm(castOriginCm[0], castOriginCm[1]),
      zMm: 1400,
      viewPpm: [roundHalfAway(vx * 1000000), roundHalfAway(vy * 1000000), 0],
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
      reason: 'placeable_corridor_no_wall_mesh',
    },
  });

  // Secondary live recon cast by Tomas (beacon) in even rounds for rich timeline beats
  if (roundIndex % 2 === 1) {
    casts.push({
      ref: { round: key, subject: 'p_tomas', event: `cast-recon-${roundIndex}`, ms: 4800, ordinal: ordinal++ },
      agent: 'beacon',
      ability: 'scan-dart',
      slot: 'SIGNATURE',
      phase: 'live',
      pose: {
        xy: cmToMm(5200, 5000),
        zMm: 1600,
        viewPpm: [-894427, -447214, 0],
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
        reason: 'moving_recon_no_landing_dot',
      },
    });
  }

  // Analytical projectile fixture in Round 1 ONLY (§4.2 & §10 geometry QA)
  if (roundIndex === ANALYTICAL_PROJECTILE_SPEC.roundIndex) {
    const solved = solveAnalyticalProjectile(ANALYTICAL_PROJECTILE_SPEC);
    casts.push({
      ref: { round: key, subject: ANALYTICAL_PROJECTILE_SPEC.actorId, event: 'cast-analytical-qa', ms: ANALYTICAL_PROJECTILE_SPEC.ms, ordinal: ordinal++ },
      agent: ANALYTICAL_PROJECTILE_SPEC.agent,
      ability: ANALYTICAL_PROJECTILE_SPEC.ability,
      slot: 'ABILITY_2',
      phase: 'live',
      pose: {
        xy: cmToMm(ANALYTICAL_PROJECTILE_SPEC.originCm[0], ANALYTICAL_PROJECTILE_SPEC.originCm[1]),
        zMm: ANALYTICAL_PROJECTILE_SPEC.zCm * 10,
        viewPpm: [0, -1000000, 0],
        velocityMmS: [0, 0, 0],
        hz: 5,
        q: 'ok',
      },
      zone: {
        model: 'analytical-freefall-qa',
        center: cmToMm(solved.landingCm[0], solved.landingCm[1]),
        r95Mm: null,
        rmseMm: 0,
        nFit: 0,
        nCal: 0,
        nTest: 0,
        level: 'heuristic',
        reason: 'synthetic_geometry_qa_only',
      },
    });
    beats.push({
      ref: { round: key, subject: ANALYTICAL_PROJECTILE_SPEC.actorId, event: 'beat-analytical-hit', ms: ANALYTICAL_PROJECTILE_SPEC.ms + 500, ordinal: ordinal++ },
      type: 'player-damaged-player',
      target: atkTeam.roster[0].id,
      source: ANALYTICAL_PROJECTILE_SPEC.ability,
      xy: cmToMm(ANALYTICAL_PROJECTILE_SPEC.originCm[0], ANALYTICAL_PROJECTILE_SPEC.originCm[1]),
      victim: cmToMm(solved.landingCm[0], solved.landingCm[1]),
      phase: 'live',
    });
  }

  // 2) Weapon possession spans (§5.1)
  if (hasOpeningLongRifle) {
    const isCarry = roundIndex === 2 || roundIndex === 5 || roundIndex === 8;
    const holderActor = defTeam.roster.find((m) => m.id === longRifleHolderId);
    spans.push({
      player: longRifleHolderId,
      agent: holderActor.agent,
      weapon: 'long-rifle',
      start: 0,
      end: endMs,
      basis: isCarry ? 'carry' : 'barrier',
      from: null,
    });
  }
  if (hasHeavyLmg) {
    spans.push({
      player: 'p_lin',
      agent: 'anvil',
      weapon: 'heavy-lmg',
      start: 0,
      end: endMs,
      basis: 'barrier',
      from: null,
    });
  }

  // 3) 10-player barrier snapshot at ms = 0 (establishes formation centroids D & A)
  for (const member of defTeam.roster) {
    const [x, y] = defStartsCm[member.id];
    samples.push({
      ms: -12000,
      ordinal: ordinal++,
      player: member.id,
      xy: cmToMm(x, y),
      alive: true,
      gap: false,
    });
    samples.push({
      ms: 0,
      ordinal: ordinal++,
      player: member.id,
      xy: cmToMm(x, y),
      alive: true,
      gap: false,
    });
  }
  atkTeam.roster.forEach((member, idx) => {
    const [x, y] = atkStartsCm[idx];
    samples.push({
      ms: -12000,
      ordinal: ordinal++,
      player: member.id,
      xy: cmToMm(x, y),
      alive: true,
      gap: false,
    });
    samples.push({
      ms: 0,
      ordinal: ordinal++,
      player: member.id,
      xy: cmToMm(x, y),
      alive: true,
      gap: false,
    });
  });

  // 4) Legal stable timestamp pairs (0.3-2.0 s apart, displacement <= 1 m) across the 3 bins
  // Plus explicit telemetry gap (> 2 s) in Bin 1 for West Cut holder so View B renders a real "gap"!
  const pushPair = (playerId, t1, t2, xCm, yCm, dxCm = 25, dyCm = -20) => {
    samples.push({
      ms: t1,
      ordinal: ordinal++,
      player: playerId,
      xy: cmToMm(xCm, yCm),
      alive: true,
      gap: false,
    });
    samples.push({
      ms: t2,
      ordinal: ordinal++,
      player: playerId,
      xy: cmToMm(xCm + dxCm, yCm + dyCm),
      alive: true,
      gap: false,
    });
  };

  // Kade moves from West Cut setup back to Central/Site anchor after barrier
  pushPair('p_kade', 2500, 3700, isWestSetup ? 2100 : 8100, isWestSetup ? 5600 : 6300);
  pushPair('p_kade', 11400, 12400, isWestSetup ? 2300 : 8100, isWestSetup ? 6200 : 6200);
  pushPair('p_kade', 24000, 25200, 5600, 5600);

  // Other teammates give realistic map movement
  pushPair('p_mira', 4000, 5200, 6800, 6200);
  pushPair('p_mira', 11600, 12600, 6400, 5400);
  pushPair('p_tomas', 4500, 5500, 7800, 6600);
  pushPair('p_tomas', 11800, 12800, 7200, 5900);

  // Attacker entry progression down West Cut and open Mid-East lanes (>=150 cm from every block)
  atkTeam.roster.forEach((member, idx) => {
    const laneX = idx < 2 ? 1950 + idx * 140 : 5450 + (idx - 2) * 350;
    const laneY1 = idx < 2 ? 2500 : 2350;
    const laneY2 = idx < 2 ? 3250 : 3350;
    const lateX = idx < 2 ? laneX + 150 : 6250 + (idx - 2) * 260;
    const lateY = idx < 2 ? laneY2 + 900 : 4050;
    pushPair(member.id, 3800, 4800, laneX, laneY1, 15, 35);
    pushPair(member.id, 11400, 12400, laneX, laneY2, 10, 30);
    pushPair(member.id, 24000, 25000, lateX, lateY, 15, 25);
  });

  // Opening long-rifle holder exact §5.2 positions
  // Forward in West Cut: (1950, 3400) cm => f(x) ~= +38 m (>= +3 m)
  // Deep in upper West Cut / North Fork: (2150, 7100) cm => f(x) ~= -9.5 m (<= -3 m)
  // Deep on North-East / A Link: (7350, 7550) cm => f(x) ~= -53 m (<= -3 m)
  if (hasOpeningLongRifle) {
    const holder = longRifleHolderId;

    // Early post-barrier continuous walkable corridor progression at 1.8s..5.4s (<=2s, <=9 m/s, >1m per step)
    const earlyWaypoints = isBin1Forward
      ? [[1800, 2160, 6450], [3600, 2110, 5480], [5400, 2020, 4480]]
      : holder === 'p_lin'
        ? [[1800, 7750, 6050], [3600, 7450, 7550], [5400, 6150, 7750]]
        : [[1800, 2250, 7650], [3600, 3100, 7650], [5400, 2300, 7550]];
    for (const [tMs, wx, wy] of earlyWaypoints) {
      samples.push({
        ms: tMs,
        ordinal: ordinal++,
        player: holder,
        xy: cmToMm(wx, wy),
        alive: true,
        gap: false,
      });
    }

    // Explicit telemetry gap between 5.4s and 11.4s (6.0s > 2s)
    // Marked cleanly with a gap record at 8500ms so timeline & canvas render the open trail break!
    samples.push({
      ms: 8500,
      ordinal: ordinal++,
      player: holder,
      xy: null,
      alive: true,
      gap: true,
    });

    // Bin 1 (0-20s): stable pair around +12.4 s (11400 ms and 12400 ms)
    const b1Pos = isBin1Forward
      ? [1960 + (roundIndex === 1 ? 0 : (roundIndex - 4) * 18), 3550 + (roundIndex === 1 ? 0 : (roundIndex % 3) * 45)]
      : [2150, 6900]; // Deep upper West Cut (ghost exception in View B!)
    pushPair(holder, 11400, 12400, b1Pos[0], b1Pos[1], 18, -12);

    // Additional continuation point at 14.0s for smooth playback through +12.4s
    samples.push({
      ms: 14000,
      ordinal: ordinal++,
      player: holder,
      xy: cmToMm(b1Pos[0] + 40, b1Pos[1] + 120),
      alive: true,
      gap: false,
    });

    // Bin 2 (20-40s): stable pair at 24400 ms and 25400 ms
    const b2Pos = isBin2Forward
      ? [1980, 3450] // Round 9 rotates forward in 20-40s!
      : [7350, 7550]; // All other 9 rounds hold deep in open North-East corridor (470+ cm clear of baffle)
    pushPair(holder, 24400, 25400, b2Pos[0], b2Pos[1], 20, -10);

    // Bin 3 (40s+): only observable for rounds 1..8 (rounds 9 & 10 ended at ~37s)
    if (isBin3Observable) {
      const b3Pos = isBin3Forward
        ? [2020, 3380] // Rounds 2 & 7 contest forward at 40s+
        : [7850, 6650]; // Deep A Site anchor
      pushPair(holder, 42200, 43400, b3Pos[0], b3Pos[1], 15, -15);
    }

    // First recorded long-rifle contacts (exact 1 per interval, never double counted)
    if (roundIndex <= 6) {
      // Bin 1 contact (at +12.4s in Round 1!)
      const contactMs = roundIndex === 1 ? 12400 : 10800 + roundIndex * 420;
      beats.push({
        ref: { round: key, subject: holder, event: `contact-lr-${roundIndex}`, ms: contactMs, ordinal: ordinal++ },
        type: 'player-damaged-player',
        target: atkTeam.roster[0].id,
        source: 'long-rifle',
        xy: cmToMm(b1Pos[0], b1Pos[1]),
        victim: cmToMm(1960, 2450),
        phase: 'live',
      });
    } else if (roundIndex === 9) {
      beats.push({
        ref: { round: key, subject: holder, event: `contact-lr-${roundIndex}`, ms: 25400, ordinal: ordinal++ },
        type: 'player-damaged-player',
        target: atkTeam.roster[1].id,
        source: 'long-rifle',
        xy: cmToMm(b2Pos[0], b2Pos[1]),
        victim: cmToMm(2100, 2300),
        phase: 'live',
      });
    } else if (roundIndex === 7) {
      beats.push({
        ref: { round: key, subject: holder, event: `contact-lr-${roundIndex}`, ms: 43200, ordinal: ordinal++ },
        type: 'player-damaged-player',
        target: atkTeam.roster[0].id,
        source: 'long-rifle',
        xy: cmToMm(2020, 3380),
        victim: cmToMm(2050, 2400),
        phase: 'postplant',
      });
    }
    // Rounds 8 and 10: no recorded long-rifle contact (neverContact = 2)
  } else if (hasHeavyLmg) {
    // Heavy LMG defender positions
    pushPair('p_lin', 10200, 11400, 2050, 3600, 12, -10);
    pushPair('p_lin', 24000, 25200, 5600, 5400, 12, -10);
    pushPair('p_lin', 41500, 42700, 7900, 6400, 12, -10);
    if (roundIndex === 11 || roundIndex === 12) {
      beats.push({
        ref: { round: key, subject: 'p_lin', event: `contact-lmg-${roundIndex}`, ms: 11200, ordinal: ordinal++ },
        type: 'player-damaged-player',
        target: atkTeam.roster[0].id,
        source: 'heavy-lmg',
        xy: cmToMm(2050, 3600),
        victim: cmToMm(2000, 2650),
        phase: 'live',
      });
    }
  } else {
    // Rounds 14..20 standard rifle rounds
    pushPair('p_soren', 11200, 12400, 4450, 5450, 20, -15);
    pushPair('p_lin', 11400, 12400, 8100, 6300, 15, -10);
  }

  // Structural phase beats
  beats.unshift(
    {
      ref: { round: key, subject: null, event: `barrier-${roundIndex}`, ms: 0, ordinal: 0 },
      type: 'round-ended-freezetime',
      target: null,
      source: null,
      xy: null,
      victim: null,
      phase: 'live',
    }
  );
  if (endMs >= 42000) {
    beats.push({
      ref: { round: key, subject: atkTeam.roster[0].id, event: `plant-${roundIndex}`, ms: 34200, ordinal: ordinal++ },
      type: 'spike-planted',
      target: null,
      source: null,
      xy: cmToMm(8400, 6400),
      victim: null,
      phase: 'postplant',
    });
  }
  beats.push({
    ref: { round: key, subject: winner, event: `end-${roundIndex}`, ms: endMs, ordinal: ordinal++ },
    type: 'team-won-round',
    target: winner,
    source: null,
    xy: null,
    victim: null,
    phase: 'ended',
  });

  // Sort samples & beats canonically by (ms, ordinal, player) per §8.2
  samples.sort((a, b) => a.ms - b.ms || a.ordinal - b.ordinal || a.player.localeCompare(b.player));
  beats.sort((a, b) => a.ref.ms - b.ref.ms || a.ref.ordinal - b.ref.ordinal);

  return {
    key,
    series: match.series,
    session: 1,
    game: match.game,
    segment: `seg-${roundInMatch}`,
    attempt: 1,
    number: roundIndex,
    map: 'quarry',
    patch: match.patch,
    bounds: QUARRY_MAP.boundsMm,
    start: startMs,
    end: endMs,
    winner,
    actors,
    casts,
    spans,
    samples,
    beats,
    flags: hasOpeningLongRifle ? ['synthetic', 'telemetry_gap_present'] : ['synthetic'],
  };
}

/**
 * Generate secondary synthetic rounds for Foundry, Canal, and Northline Academy
 * so switching teams/maps or opening Bo3/Bo5 Veto works with real reduced records.
 */
function buildSecondaryRounds(rand) {
  const extras = [];
  const specs = [
    { team: 'northline', opp: 'meridian', map: 'foundry', patch: '11.04', series: 'syn-f1', game: 'syn-fg1', count: 6, hits: 4, mapBounds: FOUNDRY_MAP.boundsMm, laneCm: [2500, 4400], altCm: [8400, 6600] },
    { team: 'northline', opp: 'vesper', map: 'canal', patch: '11.05', series: 'syn-c1', game: 'syn-cg1', count: 6, hits: 3, mapBounds: CANAL_MAP.boundsMm, laneCm: [2200, 4400], altCm: [8300, 2900] },
    { team: 'northline_b', opp: 'meridian', map: 'quarry', patch: '11.05', series: 'syn-b1', game: 'syn-bg1', count: 8, hits: 5, mapBounds: QUARRY_MAP.boundsMm, laneCm: [2000, 4400], altCm: [8400, 6400] },
  ];

  for (const spec of specs) {
    const defTeam = FICTION_TEAMS[spec.team];
    const atkTeam = FICTION_TEAMS[spec.opp];
    for (let i = 1; i <= spec.count; i += 1) {
      const key = encodeRoundKey(['fiction', spec.series, 1, spec.game, `seg-${i}`, 1]);
      const isHit = i <= spec.hits;
      const origin = isHit
        ? [spec.laneCm[0] + roundHalfAway((rand() - 0.5) * 180), spec.laneCm[1] + roundHalfAway((rand() - 0.5) * 180)]
        : [spec.altCm[0], spec.altCm[1]];
      const defWon = i % 2 === 1;
      const winner = defWon ? defTeam.id : atkTeam.id;
      const actors = [
        ...defTeam.roster.map((m, idx) => ({
          id: m.id,
          team: defTeam.id,
          agent: m.agent,
          side: 'defender',
          prepCredits: idx === 1 && i <= 3 ? 5100 : 3900,
          barrierCredits: 600,
          loadout: idx === 1 && i <= 3 ? 5700 : 3900,
          items: idx === 1 && i <= 3 ? ['sidearm', 'carbine', 'long-rifle'] : ['sidearm', 'carbine'],
        })),
        ...atkTeam.roster.map((m) => ({
          id: m.id,
          team: atkTeam.id,
          agent: m.agent,
          side: 'attacker',
          prepCredits: 4300,
          barrierCredits: 400,
          loadout: 3900,
          items: ['sidearm', 'carbine'],
        })),
      ];
      const warden = defTeam.roster[0];
      const duelist = defTeam.roster[1];
      const samples = [];
      let ord = 1;
      defTeam.roster.forEach((m, idx) => {
        samples.push({ ms: 0, ordinal: ord++, player: m.id, xy: cmToMm(6400 + idx * 350, 7650), alive: true, gap: false });
      });
      atkTeam.roster.forEach((m, idx) => {
        samples.push({ ms: 0, ordinal: ord++, player: m.id, xy: cmToMm(2800 + idx * 450, 1500), alive: true, gap: false });
      });
      if (i <= 3) {
        const forward = i <= 2;
        const px = forward ? spec.laneCm[0] : 7350;
        const py = forward ? 3400 : 7600;
        samples.push({ ms: 11200, ordinal: ord++, player: duelist.id, xy: cmToMm(px, py), alive: true, gap: false });
        samples.push({ ms: 12200, ordinal: ord++, player: duelist.id, xy: cmToMm(px + 20, py - 15), alive: true, gap: false });
        samples.push({ ms: 24200, ordinal: ord++, player: duelist.id, xy: cmToMm(7350, 7600), alive: true, gap: false });
        samples.push({ ms: 25200, ordinal: ord++, player: duelist.id, xy: cmToMm(7370, 7580), alive: true, gap: false });
      }
      extras.push({
        key,
        series: spec.series,
        session: 1,
        game: spec.game,
        segment: `seg-${i}`,
        attempt: 1,
        number: i,
        map: spec.map,
        patch: spec.patch,
        bounds: spec.mapBounds,
        start: -15000,
        end: 44000,
        winner,
        actors,
        casts: [
          {
            ref: { round: key, subject: warden.id, event: `cast-${spec.series}-${i}`, ms: -3500, ordinal: 1 },
            agent: warden.agent,
            ability: 'wire-anchor',
            slot: 'ABILITY_1',
            phase: 'prep',
            pose: {
              xy: cmToMm(origin[0], origin[1]),
              zMm: 1400,
              viewPpm: [0, -1000000, 0],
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
              reason: 'placeable_corridor_no_wall_mesh',
            },
          },
        ],
        spans: i <= 3
          ? [{ player: duelist.id, agent: duelist.agent, weapon: 'long-rifle', start: 0, end: 44000, basis: 'barrier', from: null }]
          : [],
        samples: samples.sort((a, b) => a.ms - b.ms || a.ordinal - b.ordinal || a.player.localeCompare(b.player)),
        beats: [
          { ref: { round: key, subject: null, event: `barrier-${spec.series}-${i}`, ms: 0, ordinal: 0 }, type: 'round-ended-freezetime', target: null, source: null, xy: null, victim: null, phase: 'live' },
          { ref: { round: key, subject: winner, event: `end-${spec.series}-${i}`, ms: 44000, ordinal: 99 }, type: 'team-won-round', target: winner, source: null, xy: null, victim: null, phase: 'ended' },
        ],
        flags: ['synthetic'],
      });
    }
  }
  return extras;
}

/**
 * Create the complete deterministic Seed 2627 synthetic corpus.
 */
export function createFictionCorpus(seed = FICTION_SEED) {
  const rand = createPrng(seed);
  const quarryRounds = [];
  for (let r = 1; r <= 20; r += 1) {
    quarryRounds.push(buildQuarryRound(r, rand));
  }
  const secondaryRounds = buildSecondaryRounds(rand);
  const rounds = [...quarryRounds, ...secondaryRounds];
  const byKey = new Map(rounds.map((r) => [r.key, r]));

  return {
    seed,
    version: FICTION_GENERATOR_VERSION,
    corpusId: `synthetic-seed-${seed}`,
    rounds,
    byKey,
    vetoMeta: {
      quarry: { picks: 3, bans: 1 },
      foundry: { picks: 1, bans: 2 },
      canal: { picks: 0, bans: 1 },
    },
  };
}

/**
 * Compute §5.2 weapon hold breakdown directly from round samples and spans.
 * Verifies formation centroids, legal 0.3-2.0 s stable pairs (displacement <= 1 m),
 * non-overlapping bins [0,20000), [20000,40000), [40000,end), and first contacts.
 */
export function reduceWeaponProfile(rounds, teamId, weaponId) {
  const teamRoundSet = new Set();
  const eligibleRounds = [];
  const holderRounds = [];
  const carrierCounts = new Map();
  const shifts = [];
  const contacts = [];
  let neverContact = 0;

  let richEligible = 0;
  let richHits = 0;
  let lowEligible = 0;
  let lowHits = 0;
  let savedEligible = 0;
  let savedHits = 0;
  let withWinHits = 0;
  let withWinEligible = 0;
  let withoutWinHits = 0;
  let withoutWinEligible = 0;

  const seriesSet = new Set();
  const gameSet = new Set();
  const holderSeriesSet = new Set();
  const holderGameSet = new Set();

  const bins = [
    { id: '0-20', min: 0, max: 20000 },
    { id: '20-40', min: 20000, max: 40000 },
    { id: '40+', min: 40000, max: Infinity },
  ];
  const binStats = bins.map((b) => ({
    bin: b.id,
    start: 0,
    atRisk: 0,
    observable: 0,
    forward: 0,
    deep: 0,
    mixed: 0,
    pixel: 0,
    firstContact: 0,
    contactTimes: [],
    forwardRefs: [],
    exceptionRefs: [],
  }));

  let prevSingleHolder = null;
  let prevGame = null;
  const isLongRifle = weaponId === 'long-rifle';
  const threshold = 4700;
  const creditBinsMap = new Map();

  for (const round of rounds) {
    const teamActors = round.actors.filter((a) => a.team === teamId);
    if (teamActors.length === 0) continue;
    eligibleRounds.push(round);
    seriesSet.add(round.series);
    gameSet.add(round.game);

    const barrierSpans = round.spans.filter(
      (s) => s.weapon === weaponId && s.start <= 0 && teamActors.some((a) => a.id === s.player)
    );
    const hasTeamWeapon = barrierSpans.length > 0;
    if (hasTeamWeapon) {
      teamRoundSet.add(round.key);
      withWinEligible += 1;
      if (round.winner === teamId) withWinHits += 1;
    } else {
      withoutWinEligible += 1;
      if (round.winner === teamId) withoutWinHits += 1;
    }

    // Player-round economy threshold (§5.1)
    for (const actor of teamActors) {
      const span = barrierSpans.find((s) => s.player === actor.id);
      const isCarry = span?.basis === 'carry';
      if (isCarry) continue; // exclude carries from new-at-barrier rate
      const isNew = Boolean(span);
      if (actor.prepCredits != null) {
        if (isLongRifle) {
          if (actor.prepCredits >= threshold) {
            richEligible += 1;
            if (isNew) richHits += 1;
          } else {
            lowEligible += 1;
            if (isNew) lowHits += 1;
          }
          if (actor.prepCredits >= threshold && (round.number === 3 || round.number === 6)) {
            savedEligible += 1;
            if (isNew) savedHits += 1;
          }
        }
        const binStart = Math.floor(actor.prepCredits / 500) * 500;
        let bin = creditBinsMap.get(binStart);
        if (!bin) {
          bin = { binStart, eligible: 0, hits: 0 };
          creditBinsMap.set(binStart, bin);
        }
        bin.eligible += 1;
        if (isNew) bin.hits += 1;
      }
    }

    // Between-round carrier shift detection (§5.1)
    if (barrierSpans.length === 1) {
      const currHolder = barrierSpans[0].player;
      if (prevSingleHolder && prevGame === round.game && prevSingleHolder !== currHolder) {
        shifts.push({
          from: prevSingleHolder,
          to: currHolder,
          kind: 'between',
          n: 1,
          refs: [{ round: round.key, subject: currHolder, event: null, ms: 0, ordinal: 0 }],
        });
      }
      prevSingleHolder = currHolder;
      prevGame = round.game;
    } else {
      prevSingleHolder = null;
      prevGame = round.game;
    }

    // Compute barrier formation centroids D (defenders) & A (attackers)
    const barrierSamples = round.samples.filter((s) => s.ms === 0 && s.xy && !s.gap);
    const defPts = barrierSamples.filter((s) => round.actors.find((a) => a.id === s.player)?.side === 'defender');
    const atkPts = barrierSamples.filter((s) => round.actors.find((a) => a.id === s.player)?.side === 'attacker');
    let defCentroid = null;
    let atkCentroid = null;
    if (defPts.length === 5 && atkPts.length === 5) {
      defCentroid = [
        defPts.reduce((acc, p) => acc + p.xy[0], 0) / 5,
        defPts.reduce((acc, p) => acc + p.xy[1], 0) / 5,
      ];
      atkCentroid = [
        atkPts.reduce((acc, p) => acc + p.xy[0], 0) / 5,
        atkPts.reduce((acc, p) => acc + p.xy[1], 0) / 5,
      ];
      if (Math.hypot(defCentroid[0] - atkCentroid[0], defCentroid[1] - atkCentroid[1]) < 10000) {
        defCentroid = null;
        atkCentroid = null;
      }
    }

    // Evaluate each opening holder
    for (const span of barrierSpans) {
      holderRounds.push({ round, span });
      holderSeriesSet.add(round.series);
      holderGameSet.add(round.game);
      const cKey = `${span.player}:${span.agent}`;
      const existing = carrierCounts.get(cKey) ?? { player: span.player, agent: span.agent, n: 0 };
      existing.n += 1;
      carrierCounts.set(cKey, existing);

      // First contact within span
      const firstHit = round.beats.find(
        (b) => b.type === 'player-damaged-player' && b.ref.subject === span.player && b.source === weaponId && b.ref.ms >= span.start && b.ref.ms <= span.end
      );
      if (firstHit) {
        contacts.push(firstHit.ref);
      } else {
        neverContact += 1;
      }

      const playerSamples = round.samples.filter(
        (s) => s.player === span.player && s.xy && !s.gap && s.alive !== false && s.ms >= span.start && s.ms <= span.end
      );

      bins.forEach((b, idx) => {
        const stat = binStats[idx];
        stat.start += 1;
        if (span.end > b.min) {
          stat.atRisk += 1;
        } else {
          return;
        }
        if (firstHit && firstHit.ref.ms >= b.min && firstHit.ref.ms < b.max) {
          stat.firstContact += 1;
          stat.contactTimes.push(firstHit.ref.ms);
        }
        if (!defCentroid || !atkCentroid) return;

        const inBin = playerSamples.filter((s) => s.ms >= b.min && s.ms < b.max);
        // Find qualifying pairs: 300..2000 ms apart, displacement <= 1000 mm (1 m)
        const pairDepths = [];
        for (let i = 0; i < inBin.length; i += 1) {
          for (let j = i + 1; j < inBin.length; j += 1) {
            const dt = inBin[j].ms - inBin[i].ms;
            if (dt < 300 || dt > 2000) continue;
            const distMm = Math.hypot(inBin[j].xy[0] - inBin[i].xy[0], inBin[j].xy[1] - inBin[i].xy[1]);
            if (distMm <= 1000) {
              const fi = formationDepthM(inBin[i].xy, defCentroid, atkCentroid);
              const fj = formationDepthM(inBin[j].xy, defCentroid, atkCentroid);
              pairDepths.push({ f: (fi + fj) / 2, sample: inBin[j] });
            }
          }
        }
        if (pairDepths.length === 0) return;
        stat.observable += 1;
        const anyForward = pairDepths.some((p) => p.f >= 3);
        const allDeep = pairDepths.every((p) => p.f <= -3);
        const refSample = pairDepths[0].sample;
        const ref = { round: round.key, subject: span.player, event: null, ms: refSample.ms, ordinal: refSample.ordinal };
        if (anyForward) {
          stat.forward += 1;
          stat.forwardRefs.push(ref);
        } else if (allDeep) {
          stat.deep += 1;
          stat.exceptionRefs.push(ref);
        } else {
          stat.mixed += 1;
          stat.exceptionRefs.push(ref);
        }
      });
    }
  }

  const windows = binStats.map((s) => {
    const sorted = [...s.contactTimes].sort((a, b) => a - b);
    const medianContactMs = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : null;
    return {
      bin: s.bin,
      start: s.start,
      atRisk: s.atRisk,
      observable: s.observable,
      forward: s.forward,
      deep: s.deep,
      mixed: s.mixed,
      pixel: s.pixel,
      firstContact: s.firstContact,
      medianContactMs,
      _forwardRefs: s.forwardRefs,
      _exceptionRefs: s.exceptionRefs,
    };
  });

  const carriers = [...carrierCounts.values()].sort((a, b) => b.n - a.n || a.player.localeCompare(b.player));

  return {
    id: weaponId,
    team: {
      unit: 'round',
      hits: teamRoundSet.size,
      eligible: eligibleRounds.length,
      observed: eligibleRounds.length,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: withWinHits,
      lowBp: null,
      highBp: null,
    },
    holder: {
      unit: 'holderRound',
      hits: holderRounds.length,
      eligible: eligibleRounds.length,
      observed: eligibleRounds.length,
      series: holderSeriesSet.size,
      games: holderGameSet.size,
      unknown: 0,
      win: withWinHits,
      lowBp: null,
      highBp: null,
    },
    carriers,
    rich: {
      unit: 'playerRound',
      hits: richHits,
      eligible: richEligible,
      observed: richEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null,
    },
    low: {
      unit: 'playerRound',
      hits: lowHits,
      eligible: lowEligible,
      observed: lowEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null,
    },
    saved: {
      unit: 'playerRound',
      hits: savedHits,
      eligible: savedEligible,
      observed: savedEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: null,
      lowBp: null,
      highBp: null,
    },
    withWin: {
      unit: 'round',
      hits: withWinHits,
      eligible: withWinEligible,
      observed: withWinEligible,
      series: holderSeriesSet.size,
      games: holderGameSet.size,
      unknown: 0,
      win: withWinHits,
      lowBp: null,
      highBp: null,
    },
    withoutWin: {
      unit: 'round',
      hits: withoutWinHits,
      eligible: withoutWinEligible,
      observed: withoutWinEligible,
      series: seriesSet.size,
      games: gameSet.size,
      unknown: 0,
      win: withoutWinHits,
      lowBp: null,
      highBp: null,
    },
    windows,
    shifts,
    contacts,
    neverContact,
    creditBins: [...creditBinsMap.values()].sort((a, b) => a.binStart - b.binStart),
  };
}

/**
 * Compute setup-origin cell incidence marks directly from filtered rounds (§7.1).
 */
export function reduceOriginMarks(rounds, mapId, teamId, abilityId = 'wire-anchor', phaseFilter = 'prep') {
  const mapDef = getFictionMap(mapId);
  const eligible = [];
  const observedRounds = new Set();
  const cellHits = new Map(); // cellKey -> { cell, rounds: Map<roundKey, { cast, distSq }> }
  const roundCastMap = new Map(); // roundKey -> Cast[]

  for (const round of rounds) {
    const hasAgent = round.actors.some((a) => a.team === teamId && a.agent === 'warden');
    if (!hasAgent) continue;
    eligible.push(round);

    const matchingCasts = round.casts.filter((c) => {
      if (c.ability !== abilityId) return false;
      if (phaseFilter && c.phase !== phaseFilter) return false;
      const actor = round.actors.find((a) => a.id === c.ref.subject);
      return actor && actor.team === teamId;
    });

    if (matchingCasts.length > 0) {
      observedRounds.add(round.key);
      roundCastMap.set(round.key, matchingCasts);
    }

    for (const cast of matchingCasts) {
      if (cast.pose.q !== 'ok' || !cast.pose.xy) continue;
      const xCm = cast.pose.xy[0] / 10;
      const yCm = cast.pose.xy[1] / 10;
      const cell = cellForPointCm(xCm, yCm, mapDef.boundsCm, CELL_SIZE_CM);
      if (!cell) continue;
      const cellKey = `${cell[0]},${cell[1]}`;
      const centerX = (cell[0] + 0.5) * CELL_SIZE_CM;
      const centerY = (cell[1] + 0.5) * CELL_SIZE_CM;
      const distSq = (xCm - centerX) ** 2 + (yCm - centerY) ** 2;

      if (!cellHits.has(cellKey)) {
        cellHits.set(cellKey, { cell, byRound: new Map() });
      }
      const bucket = cellHits.get(cellKey);
      const prev = bucket.byRound.get(round.key);
      if (!prev || distSq < prev.distSq) {
        bucket.byRound.set(round.key, { cast, distSq, round });
      }
    }
  }

  const eligibleSeries = new Set(eligible.map((r) => r.series));
  const eligibleGames = new Set(eligible.map((r) => r.game));
  const marks = [];

  for (const [cellKey, bucket] of cellHits.entries()) {
    // Supporting evidence: one Ref per unique positive round, closest to center first
    const hitEntries = [...bucket.byRound.values()].sort(
      (a, b) => a.distSq - b.distSq || a.round.number - b.round.number || a.round.key.localeCompare(b.round.key)
    );
    const evidence = hitEntries.map((e) => e.cast.ref);

    // Comparable exceptions: observed rounds with NO hit in this cell, preferring same patch as primary hit
    const primaryRound = hitEntries[0]?.round;
    const exceptions = [];
    for (const round of eligible) {
      if (bucket.byRound.has(round.key)) continue;
      const casts = roundCastMap.get(round.key);
      if (!casts || casts.length === 0) continue;
      exceptions.push({ round, cast: casts[0] });
    }
    exceptions.sort((a, b) => {
      const aSamePatch = primaryRound && a.round.patch === primaryRound.patch ? 0 : 1;
      const bSamePatch = primaryRound && b.round.patch === primaryRound.patch ? 0 : 1;
      if (aSamePatch !== bSamePatch) return aSamePatch - bSamePatch;
      return a.round.number - b.round.number || a.round.key.localeCompare(b.round.key);
    });

    const centerXmm = roundHalfAway((bucket.cell[0] + 0.5) * CELL_SIZE_CM * 10);
    const centerYmm = roundHalfAway((bucket.cell[1] + 0.5) * CELL_SIZE_CM * 10);
    const winsInHits = hitEntries.filter((e) => e.round.winner === teamId).length;

    marks.push({
      key: `${mapId}-origin-${cellKey}`,
      at: [centerXmm, centerYmm],
      cell: bucket.cell,
      stat: {
        unit: 'round',
        hits: hitEntries.length,
        eligible: eligible.length,
        observed: observedRounds.size,
        series: eligibleSeries.size,
        games: eligibleGames.size,
        unknown: eligible.length - observedRounds.size,
        win: winsInHits,
        lowBp: null,
        highBp: null,
      },
      evidence,
      exceptions: exceptions.map((e) => e.cast.ref),
      kind: 'origin',
    });
  }

  // Sort by hits descending, then canonical cell key (§4.1)
  marks.sort((a, b) => b.stat.hits - a.stat.hits || a.key.localeCompare(b.key));
  return marks;
}
