/**
 * One-page coaching Print Brief generator (§4.7, §7.1, §9).
 * Renders provenance, scope, one-line call, denominators (observed/unknown),
 * verified evidence pair (never printing scripted drill as real evidence),
 * rehearsal plan timing & assumptions, weapon hold windows, Bo3/Bo5 veto order,
 * and honest causal/calibration withheld status.
 * Uses textContent strictly (zero innerHTML, zero local ID/coordinate/session leaks).
 */

import {
  displayMapName,
  planWindow,
  resolveCalloutCopy,
  resolveEvidencePair,
  selectLayerMark,
} from './scene.mjs';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function formatSec(ms) {
  if (!Number.isFinite(ms)) return 'n/a';
  const sign = ms < 0 ? '-' : '+';
  return `${sign}${(Math.abs(ms) / 1000).toFixed(1)} s`;
}

function formatNullableCount(value) {
  return value == null ? '—' : String(value);
}

function formatSideLabel(sides) {
  if (!Array.isArray(sides) || sides.length === 0) return 'All sides';
  return sides.map((s) => (s === 'defender' ? 'Defense' : s === 'attacker' ? 'Attack' : String(s))).join(', ');
}

function getTeamLabel(state, isFiction) {
  const raw = String(state?.query?.team ?? '');
  if (!raw) return 'Unspecified squad';
  if (!isFiction) return 'Selected squad';
  if (raw === 'northline') return 'Northline';
  if (raw === 'northline_b') return 'Northline Academy';
  if (raw === 'meridian') return 'Meridian';
  return raw;
}

/**
 * Render the one-page print brief into `container`.
 * Clears immediately when expired, errored, or missing view (§4.7).
 *
 * @param {HTMLElement | null | undefined} container
 * @param {any} state
 * @param {any} [scene]
 */
export function renderPrintBrief(container, state, scene = null) {
  if (!container) return;
  container.replaceChildren();

  const view = state?.view;
  if (!view || state?.expired || state?.error?.code === 'EXPIRED') return;

  const isFiction = state.mode === 'fiction';
  const isDrillActive = isFiction && (scene?.source === 'drill' || state.source === 'drill');
  const mapLabel = displayMapName(state.mode, state.query?.map);
  const teamLabel = getTeamLabel(state, isFiction);
  const sideLabel = formatSideLabel(state.query?.sides);
  const modeLabel = state.selfScout ? 'Self-Scout' : 'Opponent Prep';

  const mark = selectLayerMark(view, state.selectedMarkKey, state.query?.layer);
  const defaultWeapon = isFiction ? 'long-rifle' : 'operator';
  const weaponId = state.query?.weapons?.[0] || defaultWeapon;
  const weapon = view.profiles.find((p) => p.id === weaponId) ?? view.profiles[0] ?? null;

  // 1. Header & Provenance
  const header = el('div', 'brief-header');
  const titleBlock = el('div', 'brief-title-block');
  titleBlock.append(
    el('h2', 'brief-title', 'Halfstep Practice Call Brief'),
    el(
      'p',
      'brief-subtitle',
      `Squad: ${teamLabel} | Map: ${mapLabel} | Side: ${sideLabel} | Mode: ${modeLabel} | Scope: ${view.scope}`
    )
  );
  const badge = el(
    'span',
    'brief-watermark',
    isFiction
      ? 'Synthetic example'
      : (view.scope === 'partial' ? 'Authorized local analysis (partial)' : 'Authorized local analysis')
  );
  header.append(titleBlock, badge);

  // 2. Primary Call & Denominators (observed + unknown)
  const decisionBox = el('section', 'brief-section');
  const calloutCopy = resolveCalloutCopy(state, view, mark);
  const denomText = mark
    ? (mark.stat.eligible > 0
      ? `Denominator: ${mark.stat.hits}/${mark.stat.eligible} eligible rounds (${Math.round((mark.stat.hits / mark.stat.eligible) * 100)}%) — ${mark.stat.observed} observed, ${mark.stat.unknown} unknown across ${mark.stat.series} series.`
      : 'Denominator: — (0 eligible rounds in current filter).')
    : 'Denominator: — (no eligible rounds in current filter).';
  decisionBox.append(
    el('h3', 'brief-heading', 'Primary Practice Call'),
    el('p', 'brief-call', calloutCopy.action),
    el('p', 'brief-meta', denomText)
  );

  // 3. Verified Evidence Pair (NEVER print scripted 5v5 drill as real evidence)
  const exceptionBox = el('section', 'brief-section');
  const pair = resolveEvidencePair(mark, state.activeReplay, state.compareReplay);
  let pairText;
  if (pair.hasPair) {
    pairText = `Supporting evidence: Round ${pair.evidenceRound.number} | Comparable exception: Round ${pair.exceptionRound.number} (compare at identical barrier clock).`;
  } else if (pair.evidenceRound?.number != null) {
    pairText = `Supporting evidence: Round ${pair.evidenceRound.number} | No comparable exception in this filter.`;
  } else if (pair.exceptionRound?.number != null) {
    pairText = `Comparable exception: Round ${pair.exceptionRound.number} | No comparable supporting evidence in this filter.`;
  } else if (mark && state.activeReplay?.round?.number != null) {
    pairText = `Selected round: Round ${state.activeReplay.round.number} | No comparable exception in this filter.`;
  } else {
    pairText = 'No comparable exception in this filter.';
  }
  exceptionBox.append(
    el('h3', 'brief-heading', 'Verified Evidence Pair'),
    el('p', 'brief-meta', pairText)
  );
  if (isDrillActive) {
    const variantLabel = state.drillVariant === 'b' ? '5v5 drill B (Screened entry)' : '5v5 drill A (Open lane)';
    exceptionBox.append(
      el(
        'p',
        'brief-meta',
        `Active preview: ${variantLabel} — scripted synthetic drill for coaching rehearsal only, separate from verified evidence rounds.`
      )
    );
  }

  // 4. Rehearsal Plan Timing & Assumptions
  const planBox = el('section', 'brief-section');
  const effectiveLeadMs = Number.isFinite(state.draftLeadMs) ? state.draftLeadMs : (state.query?.leadMs ?? 2000);
  const leadSec = (effectiveLeadMs / 1000).toFixed(1);
  const flashSpec = isDrillActive ? scene?.primary?.cues?.flashSpec : null;
  const contactMs = isDrillActive && Number.isFinite(scene?.primary?.cues?.contactMs)
    ? scene.primary.cues.contactMs
    : (weapon?.windows?.[0]?.medianContactMs ?? null);

  let timingSummary;
  if (isFiction && flashSpec && Number.isFinite(contactMs)) {
    const win = planWindow(contactMs, effectiveLeadMs, flashSpec.delayMs, flashSpec.durationMs);
    const statusText = win.status === 'overlaps'
      ? `Timing overlaps (${(win.remainingMs / 1000).toFixed(1)} s remaining at contact)`
      : win.status === 'early'
        ? `Ended ${(win.earlyByMs / 1000).toFixed(1)} s early`
        : win.status === 'late'
          ? `Starts ${(win.lateByMs / 1000).toFixed(1)} s late`
          : 'Unplanned';
    timingSummary = `Lead: ${leadSec} s before ${formatSec(contactMs)} contact | Cast: ${formatSec(win.startMs)} | Scripted flash window: ${formatSec(win.effectStartMs)} to ${formatSec(win.effectEndMs)} — ${statusText}. Assumptions: scripted synthetic delay ${(flashSpec.delayMs / 1000).toFixed(1)} s and duration ${(flashSpec.durationMs / 1000).toFixed(1)} s (no vision/kill prediction).`;
  } else {
    const callMsText = view.call?.ms != null ? formatSec(view.call.ms) : 'manual timing only';
    timingSummary = `Lead: ${leadSec} s | Call cue: ${callMsText}. User timing bracket only — flash delay, blind duration, and line-of-sight outcomes are not modeled.`;
  }
  planBox.append(
    el('h3', 'brief-heading', 'Rehearsal Plan and Assumptions'),
    el('p', 'brief-meta', timingSummary)
  );

  // 5. Weapon Hold Windows & Withheld / Causal Status
  const weaponBox = el('section', 'brief-section');
  if (weapon) {
    const binSummary = weapon.windows
      .map((w) => `${w.bin} s: ${w.forward}/${w.observable} forward (${w.atRisk} at risk, ${w.firstContact} contacts)`)
      .join(' | ');
    weaponBox.append(
      el('h3', 'brief-heading', 'Opening Hold Windows and Withheld Status'),
      el('p', 'brief-meta', binSummary)
    );
  } else {
    weaponBox.append(el('h3', 'brief-heading', 'Withheld and Causal Status'));
  }
  const effectReasons = Array.isArray(view.call?.effect?.reasons) && view.call.effect.reasons.length > 0
    ? view.call.effect.reasons.join(', ')
    : 'observational data only';
  weaponBox.append(
    el('p', 'brief-meta', `Counter-utility causal estimate: Effect unknown (${effectReasons}).`),
    el('p', 'brief-meta', 'Projectile landing calibration: Production landing withheld (no promoted model under current filters).')
  );

  // 6. Bo3 / Bo5 Veto Order
  const vetoBox = el('section', 'brief-section');
  const format = state.vetoFormat === 'bo5' ? 'Bo5' : 'Bo3';
  const slotCount = format === 'bo5' ? 5 : 3;
  const order = Array.isArray(state.vetoOrder) ? state.vetoOrder : [];
  const filledCount = order.filter(Boolean).length;
  const openCount = Math.max(0, slotCount - filledCount);
  const vetoByMap = new Map((view.veto ?? []).map((r) => [r.map, r]));
  const pinnedSet = new Set(state.vetoPinned ?? []);

  const slotSummaries = [];
  for (let i = 0; i < slotCount; i += 1) {
    const mapId = order[i] ?? null;
    if (!mapId) {
      slotSummaries.push(`#${i + 1} Open`);
      continue;
    }
    const row = vetoByMap.get(mapId);
    const label = displayMapName(state.mode, mapId);
    const pinTag = pinnedSet.has(mapId) ? ' [pin]' : '';
    const gw = row ? `${row.gameN}/${row.wins}` : '—';
    const pb = row ? `${formatNullableCount(row.picks)}/${formatNullableCount(row.bans)}` : '—/—';
    slotSummaries.push(`#${i + 1} ${label}${pinTag} (G/W ${gw}, P/B ${pb})`);
  }
  const availNote = openCount > 0 ? ` (${filledCount}/${slotCount} available, ${openCount} open)` : '';
  vetoBox.append(
    el('h3', 'brief-heading', `${format} Map Prep Order${availNote}`),
    el('p', 'brief-meta', slotSummaries.length > 0 ? slotSummaries.join(' | ') : 'No maps in active pool.')
  );

  // 7. Scope & Limitations
  const scopeBox = el('section', 'brief-section brief-scope');
  scopeBox.append(
    el('h3', 'brief-heading', 'Scope and Limitations'),
    el(
      'p',
      'brief-meta',
      isFiction
        ? 'Synthetic example generated from Seed 2627 fictional fixtures. No licensed match records, empirical win-rate claims, or promoted impact models.'
        : 'Authorized local analysis summary only. Raw feeds, player identifiers, exact coordinates, and session metadata are omitted.'
    )
  );

  container.append(header, decisionBox, exceptionBox, planBox, weaponBox, vetoBox, scopeBox);
}

export function groupedCalls(frames) {
  const groups = new Map();
  for (const { time, marker, callout } of frames) {
    if (!callout.trim()) continue;
    if (!groups.has(time)) groups.set(time, []);
    groups.get(time).push(marker + ' · ' + callout);
  }
  return [...groups].sort(([a], [b]) => a - b)
    .map(([time, calls]) => ({ time, text: '+' + time + 's   ' + calls.join('   /   ') }));
}

export function renderPlayerSheet(root, title, lines, diagram, groups) {
  const image = el('img');
  image.src = diagram.toDataURL();
  image.alt = title;
  image.width = 620;
  root.replaceChildren(el('h1', '', title), ...lines.map(line => el('p', '', line)), image, el('h2', '', 'Team calls'));
  for (const { text } of groups) root.append(el('p', 'sheet-call', text));
  if (!groups.length) root.append(el('p', '', 'No calls recorded.'));
  return [title, ...lines, ...groups.map(group => group.text)].join('\n');
}
