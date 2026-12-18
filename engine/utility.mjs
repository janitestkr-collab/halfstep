// Priority-ordered utility taxonomy (Placeable first) & sensitivity corridor estimator (§4.1).

import { compareCodeUnits } from '../contracts/canonical.mjs';
import { clipRayToBounds } from './project.mjs';

export const UTILITY_TIERS = Object.freeze({
  PLACEABLE: 1,
  RECON: 2,
  SMOKE: 3,
  REACTIVE_DAMAGE: 4,
  FLASH: 5,
  OTHER: 6
});

const ABILITY_CATALOG = new Map([
  // Tier 1: Placeable (sentinel / trap / anchor utility — ALWAYS first in default ordering!)
  ['trapwire', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['trap', 'sentinel'] }],
  ['spycam', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['recon', 'sentinel'] }],
  ['alarmbot', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['trap', 'sentinel'] }],
  ['turret', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['anchor', 'sentinel'] }],
  ['nanoswarm', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['stall', 'sentinel'] }],
  ['shear', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['wall', 'sentinel'] }],
  ['razorvine', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['stall', 'sentinel'] }],
  ['arc-rose', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['flash', 'sentinel'] }],
  ['trademark', { tier: 1, label: 'Placeable', remote: false, directional: true, tags: ['trap', 'sentinel'] }],
  ['rendezvous', { tier: 1, label: 'Placeable', remote: false, directional: false, tags: ['anchor', 'sentinel'] }],

  // Tier 2: Recon
  ['recon-bolt', { tier: 2, label: 'Recon', remote: false, directional: true, tags: ['info'] }],
  ['haunt', { tier: 2, label: 'Recon', remote: false, directional: true, tags: ['info'] }],
  ['zero-point', { tier: 2, label: 'Recon', remote: false, directional: true, tags: ['info', 'suppress'] }],
  ['owl-drone', { tier: 2, label: 'Recon', remote: false, directional: true, moving: true, tags: ['info'] }],
  ['prowler', { tier: 2, label: 'Recon', remote: false, directional: true, moving: true, tags: ['info'] }],

  // Tier 3: Smokes
  ['dark-cover', { tier: 3, label: 'Smokes', remote: true, directional: false, tags: ['vision'] }],
  ['sky-smoke', { tier: 3, label: 'Smokes', remote: true, directional: false, tags: ['vision'] }],
  ['ruse', { tier: 3, label: 'Smokes', remote: true, directional: false, tags: ['vision'] }],
  ['nebula-dissipate', { tier: 3, label: 'Smokes', remote: true, directional: false, tags: ['vision'] }],
  ['cloudburst', { tier: 3, label: 'Smokes', remote: false, directional: true, tags: ['vision'] }],
  ['poison-cloud', { tier: 3, label: 'Smokes', remote: false, directional: true, tags: ['vision'] }],
  ['cyber-cage', { tier: 3, label: 'Smokes', remote: false, directional: true, tags: ['vision'] }],

  // Tier 4: Reactive stall / damage (thrown projectile classes eligible for §4.2 impact estimation)
  ['snake-bite', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['stall', 'damage'] }],
  ['paint-shells', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['damage'] }],
  ['shock-bolt', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['damage'] }],
  ['incendiary', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['stall', 'damage'] }],
  ['frag-ment', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['stall', 'damage'] }],
  ['hot-hands', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, tags: ['stall', 'damage'] }],
  ['slow-orb', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: false, tags: ['stall'] }],
  ['showstopper', { tier: 4, label: 'Reactive stall/damage', remote: false, directional: true, thrownDamage: true, diagnosticOnly: true, tags: ['damage', 'ultimate'] }],

  // Tier 5: Flashes
  ['flashpoint', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }],
  ['blindside', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }],
  ['flash-drive', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }],
  ['guiding-light', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }],
  ['curveball', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }],
  ['paranoia', { tier: 5, label: 'Flashes', remote: false, directional: true, tags: ['flash'] }]
]);

const QUALITY_RANK = Object.freeze({
  ok: 1,
  missing_after: 2,
  gap_exceeded: 3,
  missing_before: 4,
  missing_both: 5,
  unmatched: 6,
  invalid: 7
});

/**
 * Look up an ability's primary tier and metadata without double counting secondary tags (§4.1).
 * @param {string | null | undefined} abilityId
 */
export function classifyAbility(abilityId) {
  const id = String(abilityId ?? '').toLowerCase();
  const entry = ABILITY_CATALOG.get(id);
  if (entry) return { id, ...entry };
  return {
    id,
    tier: UTILITY_TIERS.OTHER,
    label: 'Other',
    remote: false,
    directional: false,
    thrownDamage: false,
    tags: []
  };
}

/**
 * Lexicographic priority ordering (§4.1):
 * 1. Primary tier ascending (Placeable=1 first)
 * 2. Data quality rank ascending (`ok` first)
 * 3. Supported round count descending
 * 4. Series count descending
 * 5. Stable ability/cell key ascending
 *
 * Manual ability filter overrides default tier order when `manualAbilityOrder` is passed.
 *
 * @param {Array<{ ability: string, quality?: string, hits: number, series: number, key: string }>} items
 * @param {{ manualAbilities?: string[] }} [opts]
 */
export function orderUtilityCandidates(items, opts = {}) {
  const manual = Array.isArray(opts.manualAbilities) && opts.manualAbilities.length > 0;
  return items.slice().sort((a, b) => {
    if (!manual) {
      const ta = classifyAbility(a.ability).tier;
      const tb = classifyAbility(b.ability).tier;
      if (ta !== tb) return ta - tb;
    }
    const qa = QUALITY_RANK[a.quality ?? 'ok'] ?? 99;
    const qb = QUALITY_RANK[b.quality ?? 'ok'] ?? 99;
    if (qa !== qb) return qa - qb;
    if (a.hits !== b.hits) return b.hits - a.hits;
    if (a.series !== b.series) return b.series - a.series;
    return compareCodeUnits(a.key, b.key);
  });
}

/**
 * Wrap angle difference into (-pi, pi].
 * @param {number} a
 * @param {number} b
 */
function signedAngleDiff(a, b) {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Placeable sensitivity corridor / ray fan estimator (§4.1).
 *
 * Rules:
 * - Adjustable inspection distance 0..800 cm (0..8 m), clipped to map bounds only.
 * - Uses min/max directions of the two valid bracketing frames and interpolated view on
 *   the shortest circular arc.
 * - Expands corridor width by projected endpoint spread + larger frame-to-pose displacement.
 * - Suppresses the fan on: timestamp reversal, near-vertical aim (horizontal norm < 0.05),
 *   remote/non-directional targeting, or >45 deg (pi/4 rad) frame disagreement.
 * - Explicitly carries NO probability label (`hasProbabilityLabel: false`).
 *
 * @param {{
 *   ability: string,
 *   originCm: { x: number, y: number } | null,
 *   view: { x: number, y: number, z: number } | null,
 *   frameBefore?: { position?: { x: number, y: number }, view?: { x: number, y: number, z: number } } | null,
 *   frameAfter?: { position?: { x: number, y: number }, view?: { x: number, y: number, z: number } } | null,
 *   bounds: { min: { x: number, y: number }, max: { x: number, y: number } },
 *   corridorLengthCm?: number,
 *   hasTimestampReversal?: boolean
 * }} input
 */
export function buildSensitivityCorridor(input) {
  const meta = classifyAbility(input.ability);
  const lengthCm = Math.max(0, Math.min(800, Number(input.corridorLengthCm ?? 800)));

  const suppressed = (reason) => ({
    suppressed: true,
    reason,
    kind: 'origin',
    hasProbabilityLabel: false,
    originCm: input.originCm ?? null,
    rayEndCm: null,
    minAngleRad: null,
    maxAngleRad: null,
    spreadDeg: null,
    halfWidthCm: null,
    corridorLengthCm: lengthCm
  });

  if (input.hasTimestampReversal) return suppressed('timestamp_reversal');
  if (meta.remote || !meta.directional) return suppressed('non_directional_or_remote');
  if (!input.originCm || !Number.isFinite(input.originCm.x) || !Number.isFinite(input.originCm.y)) {
    return suppressed('missing_origin');
  }
  if (!input.view || !Number.isFinite(input.view.x) || !Number.isFinite(input.view.y)) {
    return suppressed('missing_view');
  }

  const hNorm = Math.hypot(input.view.x, input.view.y);
  if (hNorm < 0.05) {
    return suppressed('near_vertical_aim');
  }

  const ux = input.view.x / hNorm;
  const uy = input.view.y / hNorm;
  const centerAngle = Math.atan2(uy, ux);

  const offsets = [0];
  let maxDispCm = 0;

  for (const frame of [input.frameBefore, input.frameAfter]) {
    if (frame?.view && Number.isFinite(frame.view.x) && Number.isFinite(frame.view.y)) {
      const fn = Math.hypot(frame.view.x, frame.view.y);
      if (fn >= 0.05) {
        const ang = Math.atan2(frame.view.y / fn, frame.view.x / fn);
        offsets.push(signedAngleDiff(ang, centerAngle));
      }
    }
    if (frame?.position && Number.isFinite(frame.position.x) && Number.isFinite(frame.position.y)) {
      const disp = Math.hypot(frame.position.x - input.originCm.x, frame.position.y - input.originCm.y);
      if (disp > maxDispCm) maxDispCm = disp;
    }
  }

  const minOff = Math.min(...offsets);
  const maxOff = Math.max(...offsets);
  const totalSpreadRad = maxOff - minOff;
  const spreadDeg = (totalSpreadRad * 180) / Math.PI;

  // > 45 deg disagreement suppresses the fan (§4.1)
  if (spreadDeg > 45) {
    return suppressed('angle_disagreement_gt_45deg');
  }

  const clipped = clipRayToBounds(input.originCm, { x: ux, y: uy }, input.bounds, lengthCm);
  if (!clipped) {
    return suppressed('ray_outside_bounds');
  }

  const endpointSpreadCm = clipped.distanceCm * Math.sin(totalSpreadRad / 2);
  const halfWidthCm = endpointSpreadCm + maxDispCm;

  return {
    suppressed: false,
    reason: null,
    kind: 'fan',
    hasProbabilityLabel: false,
    originCm: { x: input.originCm.x, y: input.originCm.y },
    dir: { x: ux, y: uy },
    rayEndCm: clipped.end,
    corridorLengthCm: clipped.distanceCm,
    centerAngleRad: centerAngle,
    minAngleRad: centerAngle + minOff,
    maxAngleRad: centerAngle + maxOff,
    spreadDeg,
    maxDispCm,
    halfWidthCm
  };
}
