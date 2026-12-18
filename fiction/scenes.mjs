/**
 * Hand-authored scenario definitions and rosters for Seed 2627 synthetic fixtures.
 * Zero real teams, players, maps, or data summaries.
 */

export const FICTION_SEED = 2627;
export const FICTION_GENERATOR_VERSION = 'halfstep-fiction-1.0.0';

export const FICTION_LEAGUES = Object.freeze([
  Object.freeze({ id: 'circuit-alpha', name: 'Circuit Alpha (Synthetic)' }),
  Object.freeze({ id: 'circuit-beta', name: 'Circuit Beta (Synthetic)' }),
]);

export const FICTION_TEAMS = Object.freeze({
  northline: Object.freeze({
    id: 'northline',
    name: 'Northline',
    league: 'circuit-alpha',
    roster: Object.freeze([
      Object.freeze({ id: 'p_kade', name: 'Kade', agent: 'warden', role: 'sentinel' }),
      Object.freeze({ id: 'p_soren', name: 'Soren', agent: 'strider', role: 'duelist' }),
      Object.freeze({ id: 'p_mira', name: 'Mira', agent: 'veil', role: 'controller' }),
      Object.freeze({ id: 'p_tomas', name: 'Tomas', agent: 'beacon', role: 'initiator' }),
      Object.freeze({ id: 'p_lin', name: 'Lin', agent: 'anvil', role: 'flex' }),
    ]),
  }),
  northline_b: Object.freeze({
    id: 'northline_b',
    name: 'Northline Academy',
    league: 'circuit-beta',
    roster: Object.freeze([
      Object.freeze({ id: 'p_hana', name: 'Hana', agent: 'warden', role: 'sentinel' }),
      Object.freeze({ id: 'p_dev', name: 'Dev', agent: 'strider', role: 'duelist' }),
      Object.freeze({ id: 'p_noah', name: 'Noah', agent: 'veil', role: 'controller' }),
      Object.freeze({ id: 'p_ina', name: 'Ina', agent: 'beacon', role: 'initiator' }),
      Object.freeze({ id: 'p_rex', name: 'Rex', agent: 'anvil', role: 'flex' }),
    ]),
  }),
  meridian: Object.freeze({
    id: 'meridian',
    name: 'Meridian',
    league: 'circuit-alpha',
    roster: Object.freeze([
      Object.freeze({ id: 'o_voss', name: 'Voss', agent: 'warden', role: 'sentinel' }),
      Object.freeze({ id: 'o_kyle', name: 'Kyle', agent: 'strider', role: 'duelist' }),
      Object.freeze({ id: 'o_jun', name: 'Jun', agent: 'veil', role: 'controller' }),
      Object.freeze({ id: 'o_nia', name: 'Nia', agent: 'beacon', role: 'initiator' }),
      Object.freeze({ id: 'o_cor', name: 'Cor', agent: 'anvil', role: 'flex' }),
    ]),
  }),
  vesper: Object.freeze({
    id: 'vesper',
    name: 'Vesper',
    league: 'circuit-alpha',
    roster: Object.freeze([
      Object.freeze({ id: 'v_sol', name: 'Sol', agent: 'warden', role: 'sentinel' }),
      Object.freeze({ id: 'v_ren', name: 'Ren', agent: 'strider', role: 'duelist' }),
      Object.freeze({ id: 'v_aya', name: 'Aya', agent: 'veil', role: 'controller' }),
      Object.freeze({ id: 'v_teo', name: 'Teo', agent: 'beacon', role: 'initiator' }),
      Object.freeze({ id: 'v_bryn', name: 'Bryn', agent: 'anvil', role: 'flex' }),
    ]),
  }),
});

export const FICTION_ABILITIES = Object.freeze({
  'wire-anchor': Object.freeze({
    id: 'wire-anchor',
    label: 'Wire Anchor',
    tier: 1,
    agent: 'warden',
    slot: 'ABILITY_1',
    summary: 'Prep placeable corridor anchor',
  }),
  'scan-dart': Object.freeze({
    id: 'scan-dart',
    label: 'Scan Dart',
    tier: 2,
    agent: 'beacon',
    slot: 'SIGNATURE',
    summary: 'Directional recon sweep',
  }),
  'shroud-orb': Object.freeze({
    id: 'shroud-orb',
    label: 'Shroud Orb',
    tier: 3,
    agent: 'veil',
    slot: 'SIGNATURE',
    summary: 'Choke vision screen',
  }),
  'shard-lob': Object.freeze({
    id: 'shard-lob',
    label: 'Shard Lob',
    tier: 4,
    agent: 'anvil',
    slot: 'ABILITY_2',
    summary: 'Illustrative analytical projectile (geometry QA only)',
  }),
  'flash-arc': Object.freeze({
    id: 'flash-arc',
    label: 'Flash Arc',
    tier: 5,
    agent: 'strider',
    slot: 'ABILITY_1',
    summary: 'Short-lead entry flash',
  }),
});

export const FICTION_WEAPONS = Object.freeze({
  'long-rifle': Object.freeze({
    id: 'long-rifle',
    label: 'Long Rifle',
    thresholdCredits: 4700,
    role: 'Scoped lane anchor',
  }),
  'heavy-lmg': Object.freeze({
    id: 'heavy-lmg',
    label: 'Heavy LMG',
    thresholdCredits: 3200,
    role: 'Sustained corridor suppress',
  }),
});

/**
 * Coach's selectable attack compositions for §6.1 Anti-Strat rehearsal.
 * Changing comp deterministically updates the call or prints "No matching utility in this comp".
 */
export const REHEARSAL_COMPS = Object.freeze([
  Object.freeze({
    id: 'comp-recon-flash',
    label: 'Recon + Flash (Beacon, Strider)',
    agents: Object.freeze(['beacon', 'strider', 'veil', 'warden', 'anvil']),
    counterAbilities: Object.freeze(['scan-dart', 'flash-arc', 'shroud-orb']),
  }),
  Object.freeze({
    id: 'comp-smoke-only',
    label: 'Smoke Only (Veil, Warden)',
    agents: Object.freeze(['veil', 'warden', 'anvil']),
    counterAbilities: Object.freeze(['shroud-orb']),
  }),
  Object.freeze({
    id: 'comp-no-counter',
    label: 'Dry Entry (No Recon or Flash)',
    agents: Object.freeze(['warden', 'anvil']),
    counterAbilities: Object.freeze([]),
  }),
]);

/**
 * Exact Seed 2627 Quarry scenario contract (§10):
 * - 4 matches x 5 eligible defending rounds = 20 rounds (r01..r20)
 * - Rounds 1..14: prep wire-anchor origin in West Cut cell [2, 5]
 * - Rounds 15..20: prep wire-anchor origin outside West Cut (A Site / B Site)
 * - Rounds 1..10: opening long-rifle holder at barrier
 *   - Bin 1 (0-20s): forward {1..8}, observable {1..10} => 8/10
 *   - Bin 2 (20-40s): forward {9}, observable {1..10} => 1/10
 *   - Bin 3 (40s+): forward {2, 7}, observable {1..8} => 2/8
 *   - All other observable pairs deep.
 * - Pair 1 vs 15 for setup, Pair 1 vs 9 for weapon (and r09 swaps carrier to Lin).
 */
export const QUARRY_MATCHES = Object.freeze([
  Object.freeze({ series: 'syn-s1', game: 'syn-g1', opponent: 'meridian', patch: '11.04', date: '2026-10-04', mapWon: true }),
  Object.freeze({ series: 'syn-s2', game: 'syn-g2', opponent: 'meridian', patch: '11.04', date: '2026-10-11', mapWon: true }),
  Object.freeze({ series: 'syn-s3', game: 'syn-g3', opponent: 'vesper', patch: '11.05', date: '2026-10-19', mapWon: false }),
  Object.freeze({ series: 'syn-s4', game: 'syn-g4', opponent: 'vesper', patch: '11.05', date: '2026-10-27', mapWon: true }),
]);

export const FORWARD_BIN_1 = new Set([1, 2, 3, 4, 5, 6, 7, 8]);
export const FORWARD_BIN_2 = new Set([9]);
export const FORWARD_BIN_3 = new Set([2, 7]);
export const OBSERVABLE_BIN_3 = new Set([1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * Exact §4.2 analytical projectile QA invariant:
 * b = 0, g = 12 m/s^2, s = 20 m/s, w = (0,0,0), h = 1.5 m, horizontal view u = (0, -1, 0), lambda = 0
 * => T = sqrt(2 * 1.5 / 12) = 0.5 s, displacement = 10.000 m (10,000 mm).
 */
export const ANALYTICAL_PROJECTILE_SPEC = Object.freeze({
  roundIndex: 1,
  ms: 14800,
  actorId: 'p_lin',
  agent: 'anvil',
  ability: 'shard-lob',
  originCm: Object.freeze([2000, 5600]),
  zCm: 150,
  view: Object.freeze([0, -1, 0]),
  velocityCmS: Object.freeze([0, 0, 0]),
  speedMS: 20,
  gravityMS2: 12,
  dropHeightM: 1.5,
  expectedTimeS: 0.5,
  expectedDisplacementM: 10.0,
  targetCm: Object.freeze([2000, 4600]),
});
