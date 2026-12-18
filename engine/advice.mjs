// Deterministic coaching practice-call rule table (§6.1).
// Zero free-text generation; strict evidence, comp constraint, and "Effect unknown" discipline.

import { decodeRoundKey } from '../contracts/canonical.mjs';
import { quantile } from './bootstrap.mjs';

export const MIN_CONTACTS_FOR_DRILL_TIME = 10;
export const MIN_SERIES_FOR_DRILL_TIME = 3;
export const DEFAULT_REHEARSAL_LEAD_MS = 2000;

const GENERAL_COUNTER_ABILITIES = [
  'recon-bolt',
  'haunt',
  'zero-point',
  'owl-drone',
  'flashpoint',
  'flash-drive',
  'guiding-light',
  'dark-cover',
  'sky-smoke',
  'ruse'
];

function countDistinctContactSeries(contacts, fallbackSeries = 0) {
  if (!Array.isArray(contacts) || contacts.length === 0) return 0;
  const decodedSeries = new Set();
  let allDecoded = true;
  for (const c of contacts) {
    try {
      const tuple = decodeRoundKey(c.round);
      decodedSeries.add(String(tuple[1]));
    } catch {
      allDecoded = false;
      break;
    }
  }
  if (allDecoded) return decodedSeries.size;
  const distinctRounds = new Set(contacts.map((c) => c.round).filter(Boolean)).size;
  return Math.min(Number(fallbackSeries ?? 0), distinctRounds);
}

const COUNTER_ABILITIES_BY_AGENT = new Map([
  ['sova', ['recon-bolt', 'owl-drone']],
  ['fade', ['haunt', 'prowler']],
  ['kayo', ['zero-point', 'flash-drive']],
  ['kay/o', ['zero-point', 'flash-drive']],
  ['skye', ['guiding-light', 'trailblazer']],
  ['breach', ['flashpoint']],
  ['omen', ['dark-cover', 'paranoia']],
  ['astra', ['nebula-dissipate']],
  ['brimstone', ['sky-smoke']],
  ['clove', ['ruse']],
  ['jett', ['cloudburst']],
  ['yoru', ['blindside']],
  ['phoenix', ['curveball']],
  ['vyse', ['arc-rose', 'shear']],
  ['cypher', ['trapwire', 'spycam']],
  ['killjoy', ['alarmbot', 'turret']]
]);

/**
 * Check whether the selected composition includes at least one ability in `requiredAbilities`.
 * @param {string[]} compAgents
 * @param {string[]} requiredAbilities
 * @returns {string[]}
 */
export function findMatchingCompUtilities(compAgents, requiredAbilities) {
  if (!Array.isArray(compAgents) || compAgents.length === 0) return [];
  const req = new Set(requiredAbilities.map((a) => a.toLowerCase()));
  const matched = [];
  for (const ag of compAgents) {
    const abils = COUNTER_ABILITIES_BY_AGENT.get(String(ag).toLowerCase()) ?? [];
    for (const ab of abils) {
      if (req.has(ab)) matched.push(ab);
    }
  }
  return Array.from(new Set(matched));
}

/**
 * Compute deterministic drill rehearsal time:
 * 25th percentile of first recorded contacts minus user-set `leadMs` (default 2000 ms), floored at 0.
 * Requires >= 10 contacts from >= 3 series; otherwise returns null (clips only, §6.1).
 *
 * @param {{ contactTimesMs: number[], seriesCount: number, leadMs?: number, hasCleanClock?: boolean }} params
 */
export function computeDrillTimeMs(params) {
  if (params.hasCleanClock === false) return null;
  const times = (params.contactTimesMs ?? []).filter(Number.isFinite);
  if (times.length < MIN_CONTACTS_FOR_DRILL_TIME || (params.seriesCount ?? 0) < MIN_SERIES_FOR_DRILL_TIME) {
    return null;
  }
  const p25 = quantile(times, 0.25);
  if (p25 === null) return null;
  const lead = Math.max(0, Math.trunc(params.leadMs ?? DEFAULT_REHEARSAL_LEAD_MS));
  return Math.max(0, Math.round(p25 - lead));
}

/**
 * Select a deterministic coaching practice Call (§6.1) matching JSON v1 `Call` schema.
 *
 * Rules:
 * 1. Repeated prep trap origin + consistent fan -> assign scout to check near side before crossing;
 *    unstable fan -> review alternative setup footage; never spend utility solely on uncalibrated endpoint.
 * 2. Early forward Op exposure -> rehearse cover/recon before contact window (`p25 - leadMs` if >=10 contacts
 *    across >=3 series, else clips only); verify selected comp carries required counter utility else
 *    `"No matching utility in this comp"`.
 * 3. Deep repeat angle or Odin contact segment -> rehearse denying corridor or changing entry path.
 * 4. Self-scout mode reverses framing to `"Which habit should we vary?"`.
 *
 * @param {{
 *   topMark?: any | null,
 *   weaponProfile?: any | null,
 *   fanConsistent?: boolean,
 *   selectedComp?: string[],
 *   leadMs?: number,
 *   selfScout?: boolean,
 *   hasCleanClock?: boolean,
 *   effect?: any | null
 * }} input
 */
export function buildPracticeCall(input) {
  const { topMark, weaponProfile } = input;
  const selfScout = Boolean(input.selfScout);
  const comp = input.selectedComp ?? [];
  const leadMs = input.leadMs ?? DEFAULT_REHEARSAL_LEAD_MS;
  const hasCleanClock = input.hasCleanClock ?? true;
  const effect = input.effect ?? null;

  // Rule 2: Early forward Operator exposure
  if (weaponProfile && weaponProfile.id === 'operator') {
    const bin0 = (weaponProfile.windows ?? []).find((w) => w.bin === '0-20');
    const deepBin = (weaponProfile.windows ?? []).find((w) => w.deep > 0);
    const supportRef = weaponProfile.contacts?.[0] ?? topMark?.evidence?.[0] ?? null;
    const contacts = weaponProfile.contacts ?? [];
    const contactTimes = contacts.map((c) => c.ms);
    const contactSeriesCount = countDistinctContactSeries(contacts, weaponProfile.holder?.series ?? 0);
    const drillMs = computeDrillTimeMs({
      contactTimesMs: contactTimes,
      seriesCount: contactSeriesCount,
      leadMs,
      hasCleanClock
    });

    if (bin0 && bin0.forward > 0) {
      if (!selfScout && comp.length > 0) {
        const matching = findMatchingCompUtilities(comp, GENERAL_COUNTER_ABILITIES);
        if (matching.length === 0) {
          return {
            rule: 'op_early_forward_no_comp_match',
            action: 'No matching utility in this comp',
            lane: topMark?.key ?? null,
            ms: drillMs,
            support: supportRef,
            exception: topMark?.exceptions?.[0] ?? null,
            effect
          };
        }
      }

      return {
        rule: selfScout ? 'self_scout_vary_op_timing' : 'op_early_forward_rehearse_cover',
        action: selfScout
          ? 'Which habit should we vary? Vary opening Operator hold timing and fallback line'
          : drillMs !== null
            ? 'Rehearse cover or recon before opening Operator contact window'
            : 'Review opening Operator contact clips before setting a fixed timer',
        lane: topMark?.key ?? null,
        ms: drillMs,
        support: supportRef,
        exception: topMark?.exceptions?.[0] ?? null,
        effect
      };
    }

    if (deepBin && deepBin.deep > 0) {
      if (!selfScout && comp.length > 0) {
        const matching = findMatchingCompUtilities(comp, GENERAL_COUNTER_ABILITIES);
        if (matching.length === 0) {
          return {
            rule: 'deep_angle_no_comp_match',
            action: 'No matching utility in this comp',
            lane: topMark?.key ?? null,
            ms: drillMs,
            support: supportRef,
            exception: topMark?.exceptions?.[0] ?? null,
            effect
          };
        }
      }

      return {
        rule: selfScout ? 'self_scout_vary_deep_angle' : 'deep_angle_deny_or_reroute',
        action: selfScout
          ? 'Which habit should we vary? Alternate deep anchor positions across consecutive rounds'
          : 'Rehearse denying the deep corridor or switching entry path',
        lane: topMark?.key ?? null,
        ms: drillMs,
        support: supportRef,
        exception: topMark?.exceptions?.[0] ?? null,
        effect
      };
    }
  }

  // Rule 3: Odin contact segment
  if (weaponProfile && weaponProfile.id === 'odin' && (weaponProfile.contacts?.length ?? 0) > 0) {
    if (!selfScout && comp.length > 0) {
      const matching = findMatchingCompUtilities(comp, GENERAL_COUNTER_ABILITIES);
      if (matching.length === 0) {
        return {
          rule: 'odin_corridor_no_comp_match',
          action: 'No matching utility in this comp',
          lane: topMark?.key ?? null,
          ms: null,
          support: weaponProfile.contacts[0] ?? null,
          exception: topMark?.exceptions?.[0] ?? null,
          effect
        };
      }
    }
    return {
      rule: selfScout ? 'self_scout_vary_odin_lane' : 'odin_corridor_deny_or_reroute',
      action: selfScout
        ? 'Which habit should we vary? Vary Odin spam timing and position'
        : 'Rehearse denying the Odin corridor or changing entry path',
      lane: topMark?.key ?? null,
      ms: null,
      support: weaponProfile.contacts[0] ?? null,
      exception: topMark?.exceptions?.[0] ?? null,
      effect
    };
  }

  // Rule 1: Repeated prep trap/setup origin
  if (topMark && topMark.stat && topMark.stat.hits > 0) {
    const fanConsistent = input.fanConsistent ?? topMark.kind === 'fan';
    const supportRef = topMark.evidence?.[0] ?? null;
    const exceptionRef = topMark.exceptions?.[0] ?? null;

    if (selfScout) {
      return {
        rule: 'self_scout_vary_prep_setup',
        action: 'Which habit should we vary? Vary setup placement on the second repetition',
        lane: topMark.key,
        ms: supportRef?.ms ?? null,
        support: supportRef,
        exception: exceptionRef,
        effect
      };
    }

    if (comp.length > 0) {
      const matching = findMatchingCompUtilities(comp, GENERAL_COUNTER_ABILITIES);
      if (matching.length === 0) {
        return {
          rule: 'prep_trap_no_comp_match',
          action: 'No matching utility in this comp',
          lane: topMark.key,
          ms: supportRef?.ms ?? null,
          support: supportRef,
          exception: exceptionRef,
          effect
        };
      }
    }

    return {
      rule: fanConsistent ? 'prep_trap_scout_near_side' : 'prep_trap_review_alternates',
      action: fanConsistent
        ? 'Assign a scout to check the near side before crossing'
        : 'Review alternative setup footage before committing utility',
      lane: topMark.key,
      ms: supportRef?.ms ?? null,
      support: supportRef,
      exception: exceptionRef,
      effect
    };
  }

  return null;
}
