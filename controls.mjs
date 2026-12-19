/**
 * Full DOM control wiring for Halfstep v2 4-lens Apple Pro x Shapr3D workbench (§§2–4, §7, §9).
 * - Strict textContent usage everywhere (zero innerHTML with dynamic data).
 * - Zero per-frame replaceChildren() in renderTimeline / event feed.
 * - Never mutates query.layer outside v1 values (origin | hold | contact | estimate).
 * - Hides 5v5 drill and Calibrated demo controls completely in local mode.
 */

import { formatElapsedMs } from './cursor.mjs';
import {
  displayMapName,
  planWindow,
  alignLeadMs,
  resolveScene,
  resolveCalloutCopy,
  matchesLayerMark,
} from './scene.mjs';
import { reconcileSubView } from './state.mjs';
import { renderPrintBrief } from './brief.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PLAYER_SHORT_NAMES = Object.freeze({
  p_kade: 'Kade',
  p_soren: 'Soren',
  p_mira: 'Mira',
  p_tomas: 'Tomas',
  p_lin: 'Lin',
  o_voss: 'Voss',
  o_kyle: 'Kyle',
  o_nia: 'Nia',
  o_jun: 'Jun',
  o_cor: 'Cor',
});

const ABILITY_SHORT_LABELS = Object.freeze({
  'wire-anchor': 'Wire Anchor',
  'shroud-orb': 'Screen',
  'flash-arc': 'Flash cast',
  'scan-dart': 'Scan Dart',
  'shard-lob': 'Shard Lob',
});

const WEAPON_SHORT_LABELS = Object.freeze({
  'long-rifle': 'Op',
  'heavy-lmg': 'Odin',
  operator: 'Op',
  odin: 'Odin',
  carbine: 'Carbine',
  sidearm: 'Sidearm',
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text != null) node.textContent = text;
  return node;
}

function setOptions(selectEl, items, currentValue, { includeAll = false, allLabel = 'All' } = {}) {
  if (!selectEl) return;
  selectEl.replaceChildren();
  if (includeAll) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = allLabel;
    selectEl.append(opt);
  }
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    selectEl.append(opt);
  }
  selectEl.value = currentValue ?? '';
}

function formatNullable(val) {
  return val == null ? '—' : String(val);
}

function shortActorName(id, mode) {
  if (!id) return '';
  if (mode === 'fiction' && PLAYER_SHORT_NAMES[id]) return PLAYER_SHORT_NAMES[id];
  return String(id);
}

function shortWeaponName(weaponId) {
  if (!weaponId) return 'Weapon unknown';
  return WEAPON_SHORT_LABELS[weaponId] ?? String(weaponId);
}

function canCompareScene(scene) {
  return Boolean(
    scene
    && scene.status === 'ready'
    && scene.primaryRound
    && scene.pairedRound
    && scene.primaryRound.key !== scene.pairedRound.key
  );
}

function countActiveDetailFilters(query, observedOnly) {
  let count = 0;
  if (query.opponents.length > 0) count += 1;
  if (query.patches.length > 0) count += 1;
  if (query.players.length > 0) count += 1;
  if (query.agents.length > 0) count += 1;
  if (query.weapons.length > 0) count += 1;
  if (query.samePlayer) count += 1;
  if (observedOnly) count += 1;
  return count;
}

function genericFutureLabel(kind) {
  if (kind === 'kill' || kind === 'damage') return 'Combat';
  if (kind === 'plant' || kind === 'spike-planted' || kind === 'defuse-started' || kind === 'spike-defused' || kind === 'defuse-stopped') {
    return 'Objective';
  }
  if (kind === 'end') return 'Round end';
  if (kind === 'cast') return 'Utility';
  if (kind === 'pickup') return 'Equipment';
  if (kind === 'barrier') return 'Barrier';
  return 'Event';
}

function formatEventFullLabel(ev, mode) {
  if (ev.label) return ev.label;
  const subj = shortActorName(ev.subject, mode);
  const tgt = shortActorName(ev.target, mode);
  if (ev.kind === 'kill') {
    const parts = [];
    if (subj && tgt) parts.push(`${subj} \u2192 ${tgt}`);
    else if (subj) parts.push(`${subj} kill`);
    else parts.push('Elimination');
    if (ev.distanceLabel) parts.push(ev.distanceLabel);
    parts.push(shortWeaponName(ev.source));
    return parts.join(' \u00B7 ');
  }
  if (ev.kind === 'damage') {
    const base = subj && tgt ? `${subj} hit ${tgt}` : 'Damage';
    const parts = [base];
    if (ev.distanceLabel) parts.push(ev.distanceLabel);
    parts.push(shortWeaponName(ev.source));
    return parts.join(' \u00B7 ');
  }
  if (ev.kind === 'cast') {
    const ab = ABILITY_SHORT_LABELS[ev.source] ?? ev.source ?? 'Utility';
    return subj ? `${subj} \u00B7 ${ab}` : ab;
  }
  if (ev.kind === 'pickup') {
    return subj ? `${subj} pickup ${shortWeaponName(ev.source)}` : `Pickup ${shortWeaponName(ev.source)}`;
  }
  if (ev.kind === 'plant') return subj ? `${subj} \u00B7 Planted` : 'Spike planted';
  if (ev.kind === 'defuse-started') return subj ? `${subj} \u00B7 Defuse start` : 'Defuse started';
  if (ev.kind === 'spike-defused') return subj ? `${subj} \u00B7 Defused` : 'Spike defused';
  if (ev.kind === 'defuse-stopped') return subj ? `${subj} \u00B7 Defuse stopped` : 'Defuse stopped';
  if (ev.kind === 'utility-cleared') return subj ? `${subj} \u00B7 Trap cleared` : 'Utility cleared';
  if (ev.kind === 'barrier') return 'Barrier drops';
  if (ev.kind === 'end') return 'Round ended';
  return subj ? `${subj} \u00B7 ${ev.verb}` : ev.verb;
}

function buildFeedEntries(scene) {
  const index = scene?.primaryEvents;
  if (!index) return [];

  const mode = scene.mode;
  const cueObj = scene.primary?.cues;
  const cueBeats = Array.isArray(cueObj?.beats) ? cueObj.beats : [];
  const entries = [];

  for (const ev of index.events) {
    if (ev.kind === 'barrier' && index.events.length > 3) continue;
    if (ev.kind === 'end' && index.events.some((other) => other !== ev && other.ms === ev.ms && other.kind !== 'end')) {
      continue;
    }
    const matchedCue = cueBeats.find((b) => b.ms === ev.ms);
    entries.push({
      key: ev.key,
      ms: ev.ms,
      kind: ev.kind,
      subject: ev.subject ?? null,
      fullLabel: matchedCue ? matchedCue.label : formatEventFullLabel(ev, mode),
      futureLabel: genericFutureLabel(ev.kind),
    });
  }

  // Include scripted cue milestones (e.g. +12.1 West screen clears) when not represented as a beat/cast
  for (let i = 0; i < cueBeats.length; i += 1) {
    const cb = cueBeats[i];
    if (!Number.isFinite(cb.ms)) continue;
    if (entries.some((e) => e.ms === cb.ms)) continue;
    entries.push({
      key: `cue-beat:${scene.primaryRound?.key ?? ''}:${cb.ms}:${i}`,
      ms: Math.trunc(cb.ms),
      kind: 'cue',
      subject: null,
      fullLabel: cb.label,
      futureLabel: 'Utility',
    });
  }

  entries.sort((a, b) => a.ms - b.ms || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // Flag nearby events (< 100 ms apart) for integer ms formatting
  for (let i = 0; i < entries.length; i += 1) {
    const prevDiff = i > 0 ? Math.abs(entries[i].ms - entries[i - 1].ms) : Infinity;
    const nextDiff = i + 1 < entries.length ? Math.abs(entries[i + 1].ms - entries[i].ms) : Infinity;
    entries[i].precisionMs = prevDiff < 100 || nextDiff < 100;
  }

  return entries;
}

function buildCreditStepCurveSvg(creditBins, { showOpThreshold, budgetSlider }) {
  const bins = Array.isArray(creditBins) ? creditBins : [];
  const W = 236;
  const H = 92;
  const padL = 24;
  const padR = 8;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const minCred = 0;
  const maxCred = 9000;
  const xFor = (c) => padL + ((Math.max(minCred, Math.min(maxCred, c)) - minCred) / (maxCred - minCred)) * plotW;
  const yFor = (rate) => padT + (1 - Math.max(0, Math.min(1, rate))) * plotH;

  const svg = svgEl('svg', {
    class: 'step-curve-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': showOpThreshold
      ? 'New at barrier rate by 500-credit bin with 4700 credit threshold'
      : 'New at barrier rate by 500-credit bin',
  });

  // Axes
  svg.append(
    svgEl('line', { class: 'step-curve-axis', x1: padL, y1: padT, x2: padL, y2: padT + plotH }),
    svgEl('line', { class: 'step-curve-axis', x1: padL, y1: padT + plotH, x2: padL + plotW, y2: padT + plotH }),
    svgEl('text', { class: 'step-curve-text', x: 2, y: padT + 4 }, '100%'),
    svgEl('text', { class: 'step-curve-text', x: 10, y: padT + plotH }, '0%'),
    svgEl('text', { class: 'step-curve-text', x: padL, y: H - 4 }, '$0'),
    svgEl('text', { class: 'step-curve-text', x: padL + plotW - 22, y: H - 4 }, '$9k')
  );

  // Step path segments — break path cleanly whenever bin.eligible === 0
  let pathD = '';
  let prevRate = null;
  let prevBinEnd = null;
  for (const b of bins) {
    if (!b || b.eligible <= 0) {
      prevRate = null;
      prevBinEnd = null;
      continue;
    }
    const rate = b.hits / b.eligible;
    const x1 = xFor(b.binStart);
    const x2 = xFor(b.binStart + 500);
    const y = yFor(rate);
    if (prevRate === null || prevBinEnd !== b.binStart) {
      pathD += `M ${x1.toFixed(1)} ${y.toFixed(1)} L ${x2.toFixed(1)} ${y.toFixed(1)} `;
    } else {
      pathD += `L ${x1.toFixed(1)} ${y.toFixed(1)} L ${x2.toFixed(1)} ${y.toFixed(1)} `;
    }
    prevRate = rate;
    prevBinEnd = b.binStart + 500;
  }
  if (pathD) {
    svg.append(svgEl('path', { class: 'step-curve-line', d: pathD.trim() }));
  }

  // $4,700 Operator threshold line (ONLY for Operator / long-rifle; hidden for Odin)
  if (showOpThreshold) {
    const tx = xFor(4700);
    svg.append(
      svgEl('line', { class: 'step-curve-threshold', x1: tx.toFixed(1), y1: padT, x2: tx.toFixed(1), y2: padT + plotH }),
      svgEl('text', { class: 'step-curve-accent-text', x: (tx + 3).toFixed(1), y: padT + 9 }, '$4,700')
    );
    if (Number.isFinite(budgetSlider)) {
      const bx = xFor(budgetSlider);
      svg.append(
        svgEl('line', { class: 'step-curve-budget', x1: bx.toFixed(1), y1: padT, x2: bx.toFixed(1), y2: padT + plotH })
      );
    }
  }

  return svg;
}

/**
 * Render the Utility Atlas callout card (or honest empty/zero-origin fallback when
 * no layer-matching mark exists). Exported for direct unit regression coverage.
 *
 * @param {any} card
 * @param {any} state
 * @param {any} view
 * @param {any} mark
 * @param {{
 *   mobileSheetOpen?: boolean,
 *   onClearFilter?: () => void,
 *   onWatchRound?: () => void,
 *   onEvidence?: (btn: any) => void,
 *   onToggleMobile?: () => void,
 * }} [handlers]
 */
export function renderAtlasCalloutCard(card, state, view, mark, handlers = {}) {
  const activeMark = mark && matchesLayerMark(mark, state.query?.layer) ? mark : null;
  const activeAb = state.query?.abilities?.[0];
  const abLabel = activeAb ? (ABILITY_SHORT_LABELS[activeAb] ?? activeAb) : '';

  if (!activeMark) {
    card.classList.add('is-panel-mode');
    const layerLabel = state.query?.layer || 'origin';
    const caption = abLabel && Array.isArray(view?.marks) && view.marks.length > 0
      ? `No ${abLabel} ${layerLabel} observations in this filter.`
      : 'No rounds matched this combination of filters.';
    card.append(
      el('h2', 'card-action', 'No eligible rounds'),
      el('p', 'card-caption', caption)
    );
    const clearBtn = el('button', 'btn-primary', 'Clear most restrictive filter');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      handlers.onClearFilter?.();
    });
    card.append(clearBtn);
    return;
  }

  const callout = resolveCalloutCopy(state, view, activeMark);
  const locName = callout.locationName;
  const kickerText = abLabel ? `${locName} \u00B7 ${abLabel}` : locName;
  const isTopTie = callout.isTopTie;

  const eligible = activeMark.stat.eligible;
  const ratioText = eligible > 0 ? `${activeMark.stat.hits}/${eligible}` : '—';
  const pctText = eligible > 0
    ? (isTopTie ? `Tied \u00B7 ${activeMark.stat.hits}/${eligible} each` : `${Math.round((activeMark.stat.hits / eligible) * 100)}%`)
    : 'no eligible rounds';
  const callText = callout.action;

  const headline = el('div', 'stat-headline');
  if (isTopTie) {
    headline.append(
      el('strong', 'stat-figure', ratioText),
      el('span', 'stat-unit', `Tied \u00B7 ${activeMark.stat.hits}/${eligible} each`)
    );
  } else {
    headline.append(
      el('strong', 'stat-figure', ratioText),
      el('span', eligible > 0 ? 'stat-pct' : 'stat-unit', pctText)
    );
  }

  const actions = el('div', 'callout-actions');
  const watchBtn = el('button', 'btn-primary', 'Watch round');
  watchBtn.type = 'button';
  watchBtn.id = 'btn-watch-round';
  watchBtn.dataset.focusId = 'card-watch-round';
  watchBtn.addEventListener('click', () => {
    handlers.onWatchRound?.();
  });

  const evBtn = el('button', 'btn-quiet', 'Evidence');
  evBtn.type = 'button';
  evBtn.dataset.focusId = 'card-evidence';
  evBtn.addEventListener('click', () => {
    handlers.onEvidence?.(evBtn);
  });

  const mobileMore = el('button', 'btn-subtle mobile-only-inline', handlers.mobileSheetOpen ? 'Hide' : 'More');
  mobileMore.type = 'button';
  mobileMore.addEventListener('click', () => {
    handlers.onToggleMobile?.();
  });

  actions.append(watchBtn, evBtn, mobileMore);

  // Compact borderless margin callout (<= 248x112 on desktop)
  card.append(
    el('p', 'callout-kicker', kickerText),
    headline,
    el('h2', 'card-action', callText),
    actions
  );

  if (handlers.mobileSheetOpen) {
    const isFiction = state.mode === 'fiction';
    card.classList.add('is-sheet-open');
    card.append(
      el(
        'p',
        'card-caption',
        `${activeMark.stat.observed} observed, ${activeMark.stat.unknown} unknown across ${activeMark.stat.series} series (${isFiction ? 'Synthetic example' : 'Local licensed'}).`
      )
    );
  }
}

/**
 * Create the Halfstep v2 DOM controls controller.
 *
 * @param {{
 *   store: any,
 *   adapter: any,
 *   cursor: any,
 *   compare: any,
 *   camera: any,
 *   canvasApi: any,
 *   access: any,
 * }} deps
 */
export function createControls({
  store,
  adapter,
  cursor,
  compare,
  camera,
  canvasApi,
  access,
}) {
  const dom = {
    stage: document.getElementById('workbench'),
    // Command strip
    cmdMap: document.getElementById('cmd-map'),
    cmdTeam: document.getElementById('cmd-team'),
    cmdSide: document.getElementById('cmd-side'),
    filtersBtn: document.getElementById('btn-filters'),
    selfScoutBtn: document.getElementById('btn-self-scout'),
    undoBtn: document.getElementById('btn-undo'),
    resetBtn: document.getElementById('btn-reset'),
    fitBtn: document.getElementById('btn-fit'),
    inspectBtn: document.getElementById('btn-inspect'),
    printBtn: document.getElementById('btn-print'),
    compareBanner: document.getElementById('compare-banner'),
    provenancePill: document.getElementById('provenance-pill'),
    noticeBanner: document.getElementById('notice-banner'),
    // 4-lens bar
    lensCells: [...document.querySelectorAll('[data-lens-cell]')],
    lensBtns: [...document.querySelectorAll('[data-lens-btn]')],
    subBtns: [...document.querySelectorAll('[data-sub-btn]')],
    // Stage overlays
    inspectorCard: document.getElementById('inspector-card'),
    eventFeed: document.getElementById('event-feed'),
    eventFeedSource: document.getElementById('event-feed-source'),
    eventFeedList: document.getElementById('event-feed-list'),
    eventFeedSummary: document.getElementById('event-feed-summary'),
    // Popovers & drawer
    filtersPanel: document.getElementById('filters-panel'),
    filtersClose: document.getElementById('btn-filters-close'),
    inspectDrawer: document.getElementById('inspect-drawer'),
    inspectClose: document.getElementById('btn-inspect-close'),
    inspectTabs: [...document.querySelectorAll('[data-inspect-tab]')],
    inspectBody: document.getElementById('inspect-body'),
    // Timeline rail
    playBtn: document.getElementById('btn-play'),
    prevEventBtn: document.getElementById('btn-prev-event'),
    nextEventBtn: document.getElementById('btn-next-event'),
    speedBtns: [...document.querySelectorAll('[data-speed-btn]')],
    skipGapsBtn: document.getElementById('btn-skip-gaps'),
    scrubber: document.getElementById('time-scrubber'),
    scrubberVisual: document.getElementById('scrubber-visual'),
    barrierLabel: document.querySelector('.rail-barrier-label'),
    timeReadout: document.getElementById('time-readout'),
    roundReadout: document.getElementById('round-readout'),
    sourceToggleBtn: document.getElementById('btn-source-toggle'),
    // Filter fields
    fTeam: document.getElementById('filter-team'),
    fLeague: document.getElementById('filter-league'),
    fMap: document.getElementById('filter-map'),
    fOpponent: document.getElementById('filter-opponent'),
    fPatch: document.getElementById('filter-patch'),
    fSide: document.getElementById('filter-side'),
    fPlayer: document.getElementById('filter-player'),
    fAgent: document.getElementById('filter-agent'),
    fWeapon: document.getElementById('filter-weapon'),
    fWeaponScope: document.getElementById('filter-weapon-scope'),
    fAbility: document.getElementById('filter-ability'),
    fSamePlayer: document.getElementById('filter-same-player'),
    fObservedOnly: document.getElementById('filter-observed-only'),
    fClearBtn: document.getElementById('btn-filters-reset'),
    printBrief: document.getElementById('print-brief'),
  };

  // Internal UI sub-view & caching state (zero per-frame DOM churn)
  const ui = {
    subView: 'heatmap', // heatmap | impact-qa | windows | threshold | carriers | playback | rehearse | veto
    impactMode: 'geometry', // geometry | calibrated | withheld
    calibrationN: 39,
    mobileSheetOpen: false,
    leadRafId: null,
    pendingLeadMs: null,
    preDragLeadMs: null,
    lastScene: null,
    lastTrackKey: '',
    fillEl: null,
    lastFeedKey: '',
    feedEntries: [],
    feedRows: [],
    feedWindowOffset: 0,
    lastActiveFeedIdx: -2,
    lastFeedEnded: null,
    lastTimeText: '',
    lastCompareText: '',
    lastNoticeText: '',
    noticeTimerId: null,
    boundCompareCleanups: [],
  };

  function getActiveScene(state, providedScene = null) {
    if (providedScene) {
      ui.lastScene = providedScene;
      return providedScene;
    }
    const resolved = typeof store.getScene === 'function'
      ? store.getScene()
      : resolveScene(state, adapter);
    ui.lastScene = resolved;
    return resolved;
  }

  function releaseDynamicCompareTriggers() {
    for (const cleanup of ui.boundCompareCleanups) {
      cleanup();
    }
    ui.boundCompareCleanups = [];
  }

  function bindDynamicCompareTrigger(btn) {
    if (!btn) return;
    if (typeof compare.bindTrigger === 'function') {
      ui.boundCompareCleanups.push(compare.bindTrigger(btn));
    } else {
      btn.addEventListener('pointerdown', () => compare.setPointerHold?.(true));
      btn.addEventListener('pointerup', () => compare.setPointerHold?.(false));
      btn.addEventListener('pointerleave', () => compare.setPointerHold?.(false));
      btn.addEventListener('click', () => compare.toggleLatch?.());
    }
  }

  function clearFilterSelects() {
    const selects = [
      dom.cmdMap,
      dom.cmdTeam,
      dom.fTeam,
      dom.fLeague,
      dom.fMap,
      dom.fOpponent,
      dom.fPatch,
      dom.fSide,
      dom.fPlayer,
      dom.fAgent,
      dom.fWeapon,
      dom.fAbility,
    ];
    for (const sel of selects) {
      if (sel) sel.replaceChildren();
    }
  }

  function populateFilterSelects(state) {
    if (state.expired || state.error?.code === 'EXPIRED' || !adapter.catalog) {
      clearFilterSelects();
      return;
    }
    const cat = adapter.catalog;
    const mode = state.mode;
    const currentTeam = cat.teams.find((t) => t.id === state.query.team) ?? cat.teams[0];
    const teamOpts = cat.teams.map((t) => ({ value: t.id, label: t.name }));
    const mapOpts = cat.maps.map((m) => ({
      value: m.id,
      label: displayMapName(mode, m.id) || m.name,
    }));

    setOptions(dom.cmdMap, mapOpts, state.query.map);
    setOptions(dom.cmdTeam, teamOpts, state.query.team);
    if (dom.cmdSide) {
      const sideVal = state.query.sides[0] ?? 'defender';
      dom.cmdSide.textContent = sideVal === 'attacker' ? 'Attack' : 'Defense';
    }

    setOptions(dom.fTeam, teamOpts, state.query.team);
    if (dom.fLeague) {
      const teamLeagueIds = Array.isArray(currentTeam?.leagues) && currentTeam.leagues.length > 0
        ? currentTeam.leagues
        : (cat.leagues ?? []).map((l) => (typeof l === 'string' ? l : l.id));
      const leagueItems = teamLeagueIds.map((id) => {
        const found = (cat.leagues ?? []).find((l) => (typeof l === 'string' ? l === id : l.id === id));
        const baseLabel = typeof found === 'string' ? found : (found?.label ?? id);
        return { value: id, label: mode === 'fiction' ? `${baseLabel} (team scope)` : baseLabel };
      });
      setOptions(
        dom.fLeague,
        leagueItems,
        state.query.leagues[0] ?? '',
        { includeAll: mode !== 'fiction', allLabel: 'All leagues' }
      );
      // §4.5: fiction filterRounds does not filter independently by league; keep read-only team scope
      dom.fLeague.disabled = mode === 'fiction';
    }
    setOptions(dom.fMap, mapOpts, state.query.map);
    setOptions(
      dom.fOpponent,
      cat.teams.filter((t) => t.id !== state.query.team).map((t) => ({ value: t.id, label: t.name })),
      state.query.opponents[0] ?? '',
      { includeAll: true, allLabel: 'All opponents' }
    );
    setOptions(
      dom.fPatch,
      cat.patches.map((p) => ({ value: p, label: `Patch ${p}` })),
      state.query.patches[0] ?? '',
      { includeAll: true, allLabel: 'All patches' }
    );
    setOptions(
      dom.fSide,
      [
        { value: 'defender', label: 'Defense' },
        { value: 'attacker', label: 'Attack' },
      ],
      state.query.sides[0] ?? 'defender'
    );
    setOptions(
      dom.fPlayer,
      (currentTeam?.roster ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.agent})` })),
      state.query.players[0] ?? '',
      { includeAll: true, allLabel: 'All players' }
    );
    setOptions(
      dom.fAgent,
      (currentTeam?.roster ?? []).map((p) => ({ value: p.agent, label: p.agent })),
      state.query.agents[0] ?? '',
      { includeAll: true, allLabel: 'All agents' }
    );
    setOptions(
      dom.fWeapon,
      cat.weapons.map((w) => ({ value: w.id, label: w.label })),
      state.query.weapons[0] ?? '',
      { includeAll: true, allLabel: 'All weapons' }
    );
    if (dom.fWeaponScope) dom.fWeaponScope.value = state.query.weaponScope;
    setOptions(
      dom.fAbility,
      cat.abilities.map((a) => ({ value: a.id, label: a.label })),
      state.query.abilities[0] ?? '',
      { includeAll: true, allLabel: 'All abilities' }
    );
    if (dom.fSamePlayer) dom.fSamePlayer.checked = state.query.samePlayer;
    if (dom.fObservedOnly) dom.fObservedOnly.checked = state.observedOnly;
  }

  function resetLocalUi() {
    ui.subView = 'heatmap';
    ui.impactMode = 'geometry';
    ui.calibrationN = 39;
    ui.mobileSheetOpen = false;
  }

  function updateCalibrationState() {
    const isCalibrated = store.state.mode === 'fiction' && ui.subView === 'impact-qa' && ui.impactMode === 'calibrated';
    const demo = isCalibrated ? (adapter.getCalibrationDemo?.(ui.calibrationN) ?? null) : null;
    store.setLocalUi({ calibrationDemo: demo }, 'calibration');
  }

  async function activateLens(lens, subView = null) {
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const defaultAbilities = adapter.mode === 'local' ? (adapter.initialQuery?.abilities ?? []) : ['wire-anchor'];

    const targetSub = subView ?? (
      lens === 'atlas'
        ? 'heatmap'
        : lens === 'weapon'
          ? 'windows'
          : lens === 'replay'
            ? 'playback'
            : 'rehearse'
    );
    ui.subView = targetSub;
    ui.mobileSheetOpen = targetSub !== 'heatmap';

    if (lens === 'atlas' && targetSub === 'impact-qa') {
      ui.impactMode = store.state.mode === 'local' ? 'withheld' : ui.impactMode;
      if (store.state.query.layer !== 'estimate') {
        await store.updateQuery(
          { layer: 'estimate', phase: null, weapons: [] },
          { uiPatch: { lens: 'atlas', uiSubView: 'impact-qa' } }
        );
      } else {
        store.setLocalUi({ lens: 'atlas', uiSubView: 'impact-qa' }, 'lens');
      }
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
        if (store.state.mode === 'fiction' && ui.impactMode === 'geometry') {
          cursor.seek(14800);
        }
        updateCalibrationState();
        access.announce('Opened Impact QA view.');
      }
      return;
    }

    const clearCal = store.state.calibrationDemo != null ? { calibrationDemo: null } : {};

    if (lens === 'atlas') {
      if (store.state.query.layer !== 'origin') {
        await store.updateQuery(
          { layer: 'origin', phase: 'prep', weapons: [], abilities: defaultAbilities },
          { uiPatch: { lens: 'atlas', uiSubView: 'heatmap', ...clearCal } }
        );
      } else {
        store.setLocalUi({ lens: 'atlas', uiSubView: 'heatmap', ...clearCal }, 'lens');
      }
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
        const scene = getActiveScene(store.state);
        if (scene.source === 'evidence') cursor.seek(-3500);
        access.announce('Switched to Utility Atlas.');
      }
      return;
    }

    if (lens === 'weapon') {
      const targetWeapon = store.state.query.weapons[0] || defaultWeapon;
      if (store.state.query.layer !== 'hold' || store.state.query.weapons[0] !== targetWeapon) {
        await store.updateQuery(
          { layer: 'hold', phase: null, weapons: [targetWeapon] },
          { uiPatch: { lens: 'weapon', uiSubView: targetSub, ...clearCal } }
        );
      } else {
        store.setLocalUi({ lens: 'weapon', uiSubView: targetSub, ...clearCal }, 'lens');
      }
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
        const scene = getActiveScene(store.state);
        if (scene.source === 'evidence') cursor.seek(12400);
        access.announce('Switched to Operator and Odin analysis.');
      }
      return;
    }

    if (lens === 'replay') {
      store.setLocalUi({ lens: 'replay', uiSubView: targetSub, ...clearCal }, 'lens');
      if (targetSub === 'drill-5v5' && store.state.mode === 'fiction') {
        store.setSource?.('drill');
      }
      access.announce('Switched to Round Replay and Compare.');
      return;
    }

    if (lens === 'prep') {
      store.setLocalUi({ lens: 'prep', uiSubView: targetSub, ...clearCal }, 'subview');
      access.announce(targetSub === 'veto' ? 'Switched to Bo3 and Bo5 map prep.' : 'Switched to Anti-Strat Rehearsal.');
    }
  }

  async function handleWatchRound() {
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    const state = store.state;
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const mark = store.getSelectedMark();
    const isDefaultQuarry = state.mode === 'fiction'
      && state.query.map === 'quarry'
      && state.query.team === 'northline'
      && (!mark || (mark.cell && mark.cell[0] === 2 && mark.cell[1] === 5));

    if (state.source === 'drill') {
      store.setSource?.('evidence');
    }

    if (isDefaultQuarry || state.mode === 'local') {
      ui.subView = 'windows';
      await store.updateQuery(
        { layer: 'hold', phase: null, weapons: [defaultWeapon] },
        { uiPatch: { lens: 'weapon', uiSubView: 'windows' } }
      );
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      const updatedMark = store.getSelectedMark();
      const targetMs = isDefaultQuarry
        ? 12400
        : (updatedMark?.evidence?.[0]?.ms ?? 12400);
      cursor.seek(targetMs);
      access.announce(`Opened verified round replay at ${formatElapsedMs(targetMs)}.`);
      return;
    }

    // §4.1: For another selection, check whether a weapon hold exists in the SAME selected round
    const selectedRoundKey = state.selectedRoundKey ?? mark?.evidence?.[0]?.round ?? null;
    const round = state.activeReplay?.round;
    const hasSameRoundWeapon = Boolean(
      round
      && round.key === selectedRoundKey
      && round.spans?.some((s) => s.weapon === defaultWeapon)
    );
    if (hasSameRoundWeapon) {
      const contactBeat = round.beats?.find(
        (b) => (b.type === 'player-damaged-player' || b.type === 'damage' || b.type === 'kill') && b.source === defaultWeapon
      );
      const cueMs = contactBeat?.ref?.ms ?? mark?.evidence?.[0]?.ms ?? 0;
      cursor.seek(cueMs);
      access.announce(`Opened round clip at ${formatElapsedMs(cueMs)}.`);
      return;
    }

    const fallbackMs = mark?.evidence?.[0]?.ms ?? 0;
    cursor.seek(fallbackMs);
    store.setLocalUi({ notice: 'No linked weapon clip' }, 'notice');
    access.announce('No linked weapon clip in selected round.');
  }

  function renderAtlasCallout(card, state, view, mark) {
    renderAtlasCalloutCard(card, state, view, mark, {
      mobileSheetOpen: ui.mobileSheetOpen,
      onClearFilter: () => {
        void store.clearMostRestrictiveFilter();
      },
      onWatchRound: () => {
        void handleWatchRound();
      },
      onEvidence: (btn) => toggleInspect(true, 'evidence', btn),
      onToggleMobile: () => {
        ui.mobileSheetOpen = !ui.mobileSheetOpen;
        renderInspectorCard(store.state, ui.lastScene);
      },
    });
  }

  function createPanelHeader(kickerText, closeLabel = 'Close', onClose = null) {
    const headerRow = el('div', 'sheet-header-row');
    headerRow.append(el('p', 'callout-kicker', kickerText));
    const closeMobile = el('button', 'btn-mini mobile-only-inline', closeLabel);
    closeMobile.type = 'button';
    closeMobile.addEventListener('click', () => {
      if (onClose) {
        onClose();
      } else {
        ui.mobileSheetOpen = false;
        renderInspectorCard(store.state, ui.lastScene);
      }
    });
    headerRow.append(closeMobile);
    return headerRow;
  }

  function createCompareButton(state) {
    const cmpBtn = el(
      'button',
      state.compareActive ? 'btn-compare is-active' : 'btn-compare',
      state.compareLatched ? 'Comparing (release latch)' : 'Hold Space to compare'
    );
    cmpBtn.type = 'button';
    cmpBtn.dataset.focusId = 'card-compare';
    cmpBtn.setAttribute('data-compare-trigger', 'true');
    cmpBtn.setAttribute('aria-pressed', String(state.compareActive));
    bindDynamicCompareTrigger(cmpBtn);
    return cmpBtn;
  }

  function renderImpactQaPanel(card, state, view) {
    card.classList.add('is-panel-mode');
    const isFiction = state.mode === 'fiction';
    card.append(createPanelHeader('Impact QA', 'Done', () => {
      void activateLens('atlas', 'heatmap');
    }));

    // Mode tabs: in LOCAL mode, ONLY Withheld is shown (never Calibrated demo or Geometry QA)
    if (isFiction) {
      const modeRow = el('div', 'seg-row');
      modeRow.setAttribute('role', 'group');
      modeRow.setAttribute('aria-label', 'Impact QA mode');
      const modes = [
        { id: 'geometry', label: 'Geometry QA' },
        { id: 'calibrated', label: 'Calibrated demo' },
        { id: 'withheld', label: 'Withheld' },
      ];
      for (const m of modes) {
        const active = ui.impactMode === m.id;
        const btn = el('button', active ? 'seg-pill is-active' : 'seg-pill', m.label);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(active));
        btn.addEventListener('click', () => {
          ui.impactMode = m.id;
          if (m.id === 'geometry') cursor.seek(14800);
          updateCalibrationState();
          renderInspectorCard(store.state, ui.lastScene);
        });
        modeRow.append(btn);
      }
      card.append(modeRow);
    }

    const activeMode = isFiction ? ui.impactMode : 'withheld';

    if (activeMode === 'geometry') {
      const hasEstimate = view.marks.some((m) => m.kind === 'estimate');
      const headline = el('div', 'stat-headline');
      headline.append(
        el('strong', 'stat-figure', hasEstimate ? '10.0 m' : 'Withheld'),
        el('span', 'stat-unit', hasEstimate ? '0.500 s' : 'unpromoted')
      );
      card.append(
        headline,
        el('h2', 'card-action', 'Production landing withheld'),
        el(
          'p',
          'card-caption',
          '10.0 m \u00B7 0.500 s \u00B7 Geometry QA (1.5 m height, 12 m/s\u00B2 gravity, 20 m/s v_h). No landing radius.'
        )
      );
      const stepRow = el('div', 'card-subactions');
      const castBtn = el('button', 'btn-subtle', 'Cast +14.8 s');
      castBtn.type = 'button';
      castBtn.addEventListener('click', () => {
        cursor.pause();
        cursor.seek(14800);
      });
      const landBtn = el('button', 'btn-subtle', 'Cross +15.3 s');
      landBtn.type = 'button';
      landBtn.addEventListener('click', () => {
        cursor.pause();
        cursor.seek(15300);
      });
      stepRow.append(castBtn, landBtn);
      card.append(stepRow);
    } else if (activeMode === 'calibrated' && isFiction) {
      const demo = adapter.getCalibrationDemo?.(ui.calibrationN) ?? null;
      const headline = el('div', 'stat-headline');
      const fig = demo && demo.radiusM != null ? `r95 ${demo.radiusM.toFixed(2)} m` : 'Withheld';
      const unit = demo ? `n=${demo.n}` : 'n=0';
      headline.append(
        el('strong', 'stat-figure', fig),
        el('span', 'stat-unit', unit)
      );
      card.append(
        headline,
        el('h2', 'card-action', 'Production landing withheld'),
        el(
          'p',
          'card-caption',
          demo?.label ?? 'Synthetic residuals calibration example.'
        ),
        el(
          'p',
          'card-caption',
          demo?.radiusM == null
            ? `Rank ${demo?.rank ?? 19} exceeds n=${demo?.n ?? 18}: circle removed. Illustrative synthetic residuals only.`
            : 'Illustrative synthetic residuals (i/20 m) only. Not trained, validated, or promoted.'
        )
      );

      const toggleNBtn = el(
        'button',
        'btn-secondary',
        ui.calibrationN === 39 ? 'Use 18 examples' : 'Use 39 examples'
      );
      toggleNBtn.type = 'button';
      toggleNBtn.addEventListener('click', () => {
        ui.calibrationN = ui.calibrationN === 39 ? 18 : 39;
        updateCalibrationState();
        renderInspectorCard(store.state, ui.lastScene);
      });
      card.append(toggleNBtn);
    } else {
      const exclusionReasons = Array.isArray(view.exclusions) && view.exclusions.length > 0
        ? view.exclusions.map((e) => e.reason).join(', ')
        : 'No promoted model';
      const headline = el('div', 'stat-headline');
      headline.append(
        el('strong', 'stat-figure', 'Withheld'),
        el('span', 'stat-unit', 'unpromoted')
      );
      card.append(
        headline,
        el('h2', 'card-action', 'Production landing withheld'),
        el('p', 'card-caption', `${exclusionReasons}. Utility origins are not substituted for impact predictions.`)
      );
    }

    const drawerBtn = el('button', 'btn-disclosure', 'Impact and Rehearsal');
    drawerBtn.type = 'button';
    drawerBtn.dataset.focusId = 'card-impact-rehearsal';
    drawerBtn.setAttribute('aria-expanded', String(state.inspectOpen));
    drawerBtn.addEventListener('click', () => toggleInspect(true, 'rehearsal', drawerBtn));
    card.append(drawerBtn);
  }

  function renderWeaponPanel(card, state, view, scene = null) {
    card.classList.add('is-panel-mode');
    const isFiction = state.mode === 'fiction';
    const weaponChoices = isFiction
      ? [
          { id: 'long-rifle', label: 'Long Rifle (Op)' },
          { id: 'heavy-lmg', label: 'Heavy LMG (Odin)' },
        ]
      : [
          { id: 'operator', label: 'Operator' },
          { id: 'odin', label: 'Odin' },
        ];
    const activeWeaponId = state.query.weapons[0] || weaponChoices[0].id;
    // §4.2: Strictly find exact matching weapon profile; never silently substitute another weapon's profile
    const profile = view.profiles.find((p) => p.id === activeWeaponId) ?? null;

    card.append(createPanelHeader('Operator & Odin'));

    // Weapon switcher
    const wRow = el('div', 'seg-row');
    wRow.setAttribute('role', 'group');
    wRow.setAttribute('aria-label', 'Select weapon');
    for (const w of weaponChoices) {
      const active = activeWeaponId === w.id;
      const btn = el('button', active ? 'seg-pill is-active' : 'seg-pill', w.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(active));
      btn.addEventListener('click', () => {
        void store.updateQuery({ layer: 'hold', phase: null, weapons: [w.id] });
      });
      wRow.append(btn);
    }
    card.append(wRow);

    // Sub-view switcher inside panel (Windows / $4,700+ / Carriers)
    const subRow = el('div', 'seg-row');
    subRow.setAttribute('role', 'group');
    subRow.setAttribute('aria-label', 'Weapon view mode');
    const subItems = [
      { id: 'windows', label: 'Windows' },
      { id: 'threshold', label: activeWeaponId === 'heavy-lmg' || activeWeaponId === 'odin' ? 'Credits' : '$4,700+' },
      { id: 'carriers', label: 'Carriers' },
    ];
    for (const s of subItems) {
      const active = ui.subView === s.id;
      const btn = el('button', active ? 'seg-pill is-active' : 'seg-pill', s.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(active));
      btn.addEventListener('click', () => {
        ui.subView = s.id;
        store.setLocalUi({ uiSubView: s.id }, 'subview');
      });
      subRow.append(btn);
    }
    card.append(subRow);

    if (!profile) {
      card.append(el('p', 'card-caption', `No telemetry profile for ${activeWeaponId} in current filter.`));
      return;
    }

    if (ui.subView === 'threshold') {
      const isOp = profile.id === 'operator' || profile.id === 'long-rifle';
      const svgWrap = el('div', 'step-curve-wrap');
      svgWrap.append(
        buildCreditStepCurveSvg(profile.creditBins, {
          showOpThreshold: isOp,
          budgetSlider: state.budgetSlider,
        })
      );
      card.append(svgWrap);

      if (isOp) {
        const richRate = profile.rich.eligible > 0 ? `${Math.round((100 * profile.rich.hits) / profile.rich.eligible)}%` : 'N=0';
        const lowRate = profile.low.eligible > 0 ? `${Math.round((100 * profile.low.hits) / profile.low.eligible)}%` : 'N=0';
        card.append(
          el('p', 'card-caption', `\u2265 $4,700: ${profile.rich.hits}/${profile.rich.eligible} (${richRate}) \u00B7 < $4,700: ${profile.low.hits}/${profile.low.eligible} (${lowRate})`),
          el('p', 'card-caption', `Saved: ${profile.saved.hits}/${profile.saved.eligible} \u00B7 carries excluded, purchase/drop unknown.`)
        );

        const budgetWrap = el('div', 'control-group');
        const bLabel = el('label', 'control-label', `Budget marker: $${state.budgetSlider}`);
        bLabel.htmlFor = 'panel-slider-budget';
        const bInput = document.createElement('input');
        bInput.id = 'panel-slider-budget';
        bInput.type = 'range';
        bInput.min = '2000';
        bInput.max = '9000';
        bInput.step = '100';
        bInput.value = String(state.budgetSlider);
        bInput.addEventListener('input', () => {
          store.setLocalUi({ budgetSlider: Number(bInput.value) }, 'budget');
        });
        budgetWrap.append(bLabel, bInput);
        card.append(budgetWrap);
      } else {
        card.append(
          el('p', 'card-caption', '500-credit new-at-barrier bins (carries excluded; $4,700 threshold hidden for Odin).')
        );
      }

      if (state.query.weapons.length > 0) {
        const allEligBtn = el('button', 'btn-secondary', 'All eligible');
        allEligBtn.type = 'button';
        allEligBtn.addEventListener('click', () => {
          void store.updateQuery({ weapons: [] });
        });
        card.append(
          el('p', 'card-caption', 'Denominator narrowed by active weapon filter.'),
          allEligBtn
        );
      }
      return;
    }

    if (ui.subView === 'carriers') {
      const list = el('ul', 'carrier-list');
      const contacts = Array.isArray(profile.contacts) ? profile.contacts : [];
      if (profile.carriers.length === 0) {
        list.append(el('li', 'carrier-static', 'No opening carriers observed in filter.'));
      } else {
        for (const c of profile.carriers) {
          const ref = contacts.find((ct) => ct.subject === c.player) ?? null;
          const label = `${shortActorName(c.player, state.mode)} (${c.agent}) \u00B7 ${c.n} rounds`;
          const li = document.createElement('li');
          if (ref && ref.round) {
            const btn = el('button', 'carrier-btn', `${label} \u00B7 ${formatElapsedMs(ref.ms)}`);
            btn.type = 'button';
            btn.addEventListener('click', async () => {
              await store.selectRound(ref.round, { asCompare: false });
              if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
              cursor.pause();
              cursor.seek(ref.ms);
              store.setFocus?.(c.player, null);
              access.announce(`Opened ${shortActorName(c.player, state.mode)} at ${formatElapsedMs(ref.ms)}.`);
            });
            li.append(btn);
          } else {
            li.className = 'carrier-static';
            li.textContent = label;
          }
          list.append(li);
        }
      }
      for (const s of profile.shifts ?? []) {
        const li = document.createElement('li');
        li.className = 'carrier-static';
        const fromName = shortActorName(s.from, state.mode);
        const toName = shortActorName(s.to, state.mode);
        const kindLabel = s.kind === 'between'
          ? 'next round'
          : s.kind === 'pickup'
            ? (s.from ? 'pickup' : 'Source unknown')
            : (s.kind || 'Source unknown');
        li.textContent = `${fromName || 'Source unknown'} \u2192 ${toName} \u00B7 ${kindLabel} (${s.n}x)`;
        list.append(li);
      }
      card.append(list);
      return;
    }

    // Default Windows view: clickable 0-20s / 20-40s / 40+s bins
    const grid = el('div', 'bin-grid');
    for (const w of profile.windows) {
      const isSelectedBin = state.query.bin === w.bin;
      const btn = el('button', isSelectedBin ? 'bin-btn is-active' : 'bin-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(isSelectedBin));
      const label = w.bin === '40+' ? '40+ s' : `${w.bin.replace('-', '–')} s`;
      btn.append(
        el('span', 'bin-label', label),
        el('strong', 'bin-ratio', `${w.forward}/${w.observable}`)
      );
      btn.addEventListener('click', async () => {
        const nextBin = state.query.bin === w.bin ? 'all' : w.bin;
        await store.updateQuery({ layer: 'hold', phase: null, weapons: [profile.id], bin: nextBin });
        if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
        const nextMark = store.getSelectedMark();
        if (nextMark?.evidence?.[0] && Number.isFinite(nextMark.evidence[0].ms)) {
          cursor.seek(nextMark.evidence[0].ms);
        }
      });
      grid.append(btn);
    }
    card.append(grid);

    const activeBinObj = profile.windows.find((w) => w.bin === state.query.bin) ?? profile.windows[0];
    if (activeBinObj) {
      const medLabel = activeBinObj.medianContactMs != null ? formatElapsedMs(activeBinObj.medianContactMs) : '—';
      card.append(
        el(
          'p',
          'card-caption',
          `${activeBinObj.start} start \u2192 ${activeBinObj.atRisk} at risk \u2192 ${activeBinObj.observable} obs \u00B7 deep ${activeBinObj.deep}, mixed ${activeBinObj.mixed}, pixel ${activeBinObj.pixel}`
        ),
        el(
          'p',
          'card-caption',
          `First contacts: ${activeBinObj.firstContact} (med ${medLabel}) \u00B7 no contact ${profile.neverContact}`
        )
      );
    }

    if (canCompareScene(scene)) {
      card.append(createCompareButton(state));
    }

    const drawerBtn = el('button', 'btn-disclosure', 'Evidence and Economy');
    drawerBtn.type = 'button';
    drawerBtn.dataset.focusId = 'card-evidence-economy';
    drawerBtn.setAttribute('aria-expanded', String(state.inspectOpen));
    drawerBtn.addEventListener('click', () => toggleInspect(true, 'economy', drawerBtn));
    card.append(drawerBtn);
  }

  function renderReplayPanel(card, state, scene) {
    card.classList.add('is-panel-mode');
    const isFiction = state.mode === 'fiction';

    card.append(createPanelHeader('Round Replay + Compare'));

    // Source toggle (5v5 drill A / B hidden completely in local mode!)
    if (isFiction && scene?.drillEligible) {
      const srcRow = el('div', 'seg-row');
      srcRow.setAttribute('role', 'group');
      srcRow.setAttribute('aria-label', 'Replay clip source');
      const items = [
        { id: 'drill-a', label: '5v5 drill A', active: scene.source === 'drill' && state.drillVariant !== 'b' },
        { id: 'drill-b', label: '5v5 drill B', active: scene.source === 'drill' && state.drillVariant === 'b' },
        { id: 'evidence', label: 'Evidence', active: scene.source === 'evidence' },
      ];
      for (const item of items) {
        const btn = el('button', item.active ? 'seg-pill is-active' : 'seg-pill', item.label);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(item.active));
        btn.addEventListener('click', () => {
          if (item.id === 'evidence') {
            store.setSource?.('evidence');
          } else {
            store.setSource?.('drill');
            store.setDrillVariant?.(item.id === 'drill-b' ? 'b' : 'a');
          }
        });
        srcRow.append(btn);
      }
      card.append(srcRow);
    }

    const hasCompare = canCompareScene(scene);
    const pairDesc = scene?.source === 'drill'
      ? 'Pair: 5v5 drill A (Open lane) vs B (Screened entry)'
      : hasCompare
        ? `Pair: Evidence R${scene.primaryRound.number} vs R${scene.pairedRound.number}`
        : 'No comparable exception in this filter';

    card.append(
      el('p', 'card-caption', `${scene?.clipLabel || 'No clip'} \u00B7 ${scene?.aggregateLabel || ''}`),
      el('p', 'card-caption', pairDesc)
    );

    if (hasCompare) {
      card.append(createCompareButton(state));
    }
  }

  function renderRehearsePanel(card, state, view, scene) {
    card.classList.add('is-panel-mode');
    const isFiction = state.mode === 'fiction';
    const isDrill = isFiction && scene?.source === 'drill';

    card.append(createPanelHeader('Anti-Strat Rehearsal'));

    const flashSpec = isDrill ? scene?.primary?.cues?.flashSpec : null;
    const contactMs = isDrill && Number.isFinite(scene?.primary?.cues?.contactMs)
      ? scene.primary.cues.contactMs
      : (view.profiles?.[0]?.windows?.[0]?.medianContactMs ?? (scene?.primaryRound ? 12400 : null));
    const effectiveLeadMs = Number.isFinite(state.draftLeadMs) ? state.draftLeadMs : state.query.leadMs;

    // Lead slider (0-6s, 0.5s step) + rAF preview + single commit on change
    const leadWrap = el('div', 'control-group');
    const leadLabel = el('label', 'control-label', `Lead before contact: ${(effectiveLeadMs / 1000).toFixed(1)} s`);
    leadLabel.htmlFor = 'panel-slider-lead';
    const leadInput = document.createElement('input');
    leadInput.id = 'panel-slider-lead';
    leadInput.type = 'range';
    leadInput.min = '0';
    leadInput.max = '6000';
    leadInput.step = '500';
    leadInput.value = String(effectiveLeadMs);

    leadInput.addEventListener('pointerdown', () => {
      ui.preDragLeadMs = state.query.leadMs;
    });
    leadInput.addEventListener('input', () => {
      const val = Number(leadInput.value);
      leadLabel.textContent = `Lead before contact: ${(val / 1000).toFixed(1)} s`;
      ui.pendingLeadMs = val;
      if (ui.leadRafId == null) {
        ui.leadRafId = requestAnimationFrame(() => {
          ui.leadRafId = null;
          if (ui.pendingLeadMs != null) {
            store.setDraftLeadMs?.(ui.pendingLeadMs);
          }
        });
      }
    });
    leadInput.addEventListener('change', () => {
      const val = Number(leadInput.value);
      ui.pendingLeadMs = null;
      ui.preDragLeadMs = null;
      void (store.commitLeadMs ? store.commitLeadMs(val) : store.updateQuery({ leadMs: val }));
    });
    leadInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ui.pendingLeadMs = null;
        store.setDraftLeadMs?.(null);
        if (ui.preDragLeadMs != null) {
          leadInput.value = String(ui.preDragLeadMs);
          ui.preDragLeadMs = null;
        }
      }
    });
    leadWrap.append(leadLabel, leadInput);
    card.append(leadWrap);

    // Stepper row: -0.5s / +0.5s / Align
    const stepRow = el('div', 'rehearse-stepper');
    const minusBtn = el('button', 'btn-mini', '-0.5 s');
    minusBtn.type = 'button';
    minusBtn.addEventListener('click', () => {
      const next = Math.max(0, state.query.leadMs - 500);
      void (store.commitLeadMs ? store.commitLeadMs(next) : store.updateQuery({ leadMs: next }));
    });
    const plusBtn = el('button', 'btn-mini', '+0.5 s');
    plusBtn.type = 'button';
    plusBtn.addEventListener('click', () => {
      const next = Math.min(6000, state.query.leadMs + 500);
      void (store.commitLeadMs ? store.commitLeadMs(next) : store.updateQuery({ leadMs: next }));
    });
    const alignBtn = el('button', 'btn-mini', 'Align');
    alignBtn.type = 'button';
    const alignedVal = flashSpec
      ? alignLeadMs(contactMs, flashSpec.delayMs, flashSpec.durationMs)
      : null;
    alignBtn.disabled = alignedVal == null;
    alignBtn.addEventListener('click', () => {
      if (alignedVal != null) {
        void (store.commitLeadMs ? store.commitLeadMs(alignedVal) : store.updateQuery({ leadMs: alignedVal }));
      }
    });
    stepRow.append(minusBtn, plusBtn, alignBtn);
    card.append(stepRow);

    // Plan window readout (strictly via planWindow from scene.mjs)
    if (isFiction && flashSpec && Number.isFinite(contactMs)) {
      const win = planWindow(contactMs, effectiveLeadMs, flashSpec.delayMs, flashSpec.durationMs);
      let statusLine;
      if (win.status === 'overlaps') {
        statusLine = `Timing overlaps \u00B7 ${(win.remainingMs / 1000).toFixed(1)} s left at contact (cast ${formatElapsedMs(win.startMs)}, window ${formatElapsedMs(win.effectStartMs)}–${formatElapsedMs(win.effectEndMs)})`;
      } else if (win.status === 'early') {
        statusLine = `Ended ${(win.earlyByMs / 1000).toFixed(1)} s early (cast ${formatElapsedMs(win.startMs)}, window ${formatElapsedMs(win.effectStartMs)}–${formatElapsedMs(win.effectEndMs)})`;
      } else if (win.status === 'late') {
        statusLine = `Starts ${(win.lateByMs / 1000).toFixed(1)} s late (cast ${formatElapsedMs(win.startMs)}, window ${formatElapsedMs(win.effectStartMs)}–${formatElapsedMs(win.effectEndMs)})`;
      } else {
        statusLine = 'Unplanned';
      }
      card.append(
        el('p', win.status === 'overlaps' ? 'rehearse-status is-overlap' : 'rehearse-status', statusLine)
      );
    } else {
      const win = planWindow(contactMs, effectiveLeadMs, null, null);
      const localLine = view.call?.ms != null
        ? `Clip call cue: ${formatElapsedMs(view.call.ms)} (user lead bracket only)`
        : `Clip only \u00B7 manual timing (cast ${win.startMs != null ? formatElapsedMs(win.startMs) : 'n/a'}).`;
      card.append(el('p', 'rehearse-status', localLine));
    }

    // Attack comp selector (catalog.comps -> rehearsalCompId, independent of opponent q.comp)
    const comps = adapter.catalog?.comps ?? [];
    if (comps.length > 0) {
      const compWrap = el('div', 'control-group');
      const compLabel = el('label', 'control-label', 'Attack comp');
      compLabel.htmlFor = 'panel-rehearsal-comp';
      const compSel = document.createElement('select');
      compSel.id = 'panel-rehearsal-comp';
      setOptions(compSel, comps.map((c) => ({ value: c.id, label: c.label })), state.rehearsalCompId);
      compSel.addEventListener('change', () => {
        const nextComp = comps.find((c) => c.id === compSel.value);
        const tools = nextComp?.counterAbilities ?? [];
        store.setPlanTool?.(tools.length > 0 ? tools[0] : null);
        void (store.setRehearsalComp ? store.setRehearsalComp(compSel.value) : store.refresh('comp'));
      });
      compWrap.append(compLabel, compSel);
      card.append(compWrap);

      const activeComp = comps.find((c) => c.id === state.rehearsalCompId) ?? comps[0];
      const allowedTools = activeComp?.counterAbilities ?? [];
      if (allowedTools.length === 0) {
        card.append(el('p', 'card-caption', 'No matching utility in this comp'));
      } else {
        const toolRow = el('div', 'tool-toggle-row');
        for (const toolId of allowedTools) {
          const active = state.planTool === toolId;
          const tBtn = el('button', active ? 'btn-mini is-active' : 'btn-mini', ABILITY_SHORT_LABELS[toolId] ?? toolId);
          tBtn.type = 'button';
          tBtn.setAttribute('aria-pressed', String(active));
          tBtn.addEventListener('click', () => {
            store.setPlanTool?.(active ? null : toolId);
          });
          toolRow.append(tBtn);
        }
        card.append(toolRow);
      }
    }

    // Search corridor width (0-8 m, 0.5 m step)
    const corrWrap = el('div', 'control-group');
    const corrLabel = el('label', 'control-label', `Corridor width: ${state.corridorWidthM} m`);
    corrLabel.htmlFor = 'panel-slider-corridor';
    const corrInput = document.createElement('input');
    corrInput.id = 'panel-slider-corridor';
    corrInput.type = 'range';
    corrInput.min = '0';
    corrInput.max = '8';
    corrInput.step = '0.5';
    corrInput.value = String(state.corridorWidthM);
    corrInput.addEventListener('input', () => {
      store.setLocalUi({ corridorWidthM: Number(corrInput.value) }, 'corridor');
    });
    corrWrap.append(corrLabel, corrInput);
    card.append(corrWrap);

    const effReasons = view.call?.effect?.reasons?.join(', ') ?? 'insufficient support';
    card.append(el('p', 'card-caption', `Effect unknown (${effReasons}).`));
  }

  function renderVetoPanel(card, state, view) {
    card.classList.add('is-panel-mode');
    card.append(createPanelHeader('Bo3 / Bo5 Map Prep'));

    // Format toggle (Bo3 / Bo5)
    const fmtRow = el('div', 'seg-row');
    fmtRow.setAttribute('role', 'group');
    fmtRow.setAttribute('aria-label', 'Series format');
    for (const fmt of [{ id: 'bo3', label: 'Bo3 (3)' }, { id: 'bo5', label: 'Bo5 (5)' }]) {
      const active = state.vetoFormat === fmt.id;
      const btn = el('button', active ? 'seg-pill is-active' : 'seg-pill', fmt.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(active));
      btn.addEventListener('click', () => store.setVetoFormat?.(fmt.id));
      fmtRow.append(btn);
    }
    card.append(fmtRow);

    const slotCount = state.vetoFormat === 'bo5' ? 5 : 3;
    const order = Array.isArray(state.vetoOrder) ? state.vetoOrder : [];
    const filledCount = order.filter(Boolean).length;
    const openCount = Math.max(0, slotCount - filledCount);
    const vetoByMap = new Map((view.veto ?? []).map((r) => [r.map, r]));
    const pinnedSet = new Set(state.vetoPinned ?? []);

    card.append(
      el(
        'p',
        'card-caption',
        openCount > 0
          ? `${filledCount}/${slotCount} available \u00B7 ${openCount} open (team pool scope)`
          : `${filledCount}/${slotCount} slots filled (team pool scope)`
      )
    );

    const list = el('ol', 'veto-slot-list');
    for (let idx = 0; idx < slotCount; idx += 1) {
      const mapId = order[idx] ?? null;
      const li = el('li', mapId ? 'veto-slot-row' : 'veto-slot-row is-open');
      if (!mapId) {
        const info = el('div', 'veto-slot-info');
        info.append(
          el('span', 'veto-slot-name', `#${idx + 1} Open`),
          el('span', 'veto-slot-meta', '—')
        );
        li.append(info);
        const unassigned = (state.vetoPool ?? []).filter((id) => !order.includes(id));
        if (unassigned.length > 0) {
          const pickSel = document.createElement('select');
          pickSel.setAttribute('aria-label', `Assign map to slot ${idx + 1}`);
          setOptions(
            pickSel,
            unassigned.map((id) => ({ value: id, label: displayMapName(state.mode, id) })),
            '',
            { includeAll: true, allLabel: 'Assign' }
          );
          pickSel.addEventListener('change', () => {
            if (!pickSel.value) return;
            const nextOrder = [...order];
            nextOrder[idx] = pickSel.value;
            store.setVetoOrder?.(nextOrder);
          });
          li.append(pickSel);
        }
        list.append(li);
        continue;
      }

      const row = vetoByMap.get(mapId);
      const pinned = pinnedSet.has(mapId);
      const nameLabel = `${idx + 1}. ${displayMapName(state.mode, mapId)}${pinned ? ' (pin)' : ''}`;
      const gw = row ? `G/W ${row.gameN}/${row.wins}` : '—';
      const setup = row ? `Setup ${row.setup.hits}/${row.setup.eligible}` : '';
      const pb = row ? `P/B ${formatNullable(row.picks)}/${formatNullable(row.bans)}` : 'P/B —/—';
      const patch = row?.patch ? `v${row.patch}` : '';

      const info = el('div', 'veto-slot-info');
      info.append(
        el('span', 'veto-slot-name', nameLabel),
        el('span', 'veto-slot-meta', [gw, setup, pb, patch].filter(Boolean).join(' \u00B7 '))
      );

      const acts = el('div', 'veto-slot-actions');
      const upBtn = el('button', 'btn-mini', '\u2191');
      upBtn.type = 'button';
      upBtn.setAttribute('aria-label', `Move ${displayMapName(state.mode, mapId)} up`);
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => {
        const nextOrder = [...order];
        const tmp = nextOrder[idx - 1];
        nextOrder[idx - 1] = nextOrder[idx];
        nextOrder[idx] = tmp;
        store.setVetoOrder?.(nextOrder);
      });

      const downBtn = el('button', 'btn-mini', '\u2193');
      downBtn.type = 'button';
      downBtn.setAttribute('aria-label', `Move ${displayMapName(state.mode, mapId)} down`);
      downBtn.disabled = idx >= slotCount - 1;
      downBtn.addEventListener('click', () => {
        const nextOrder = [...order];
        const tmp = nextOrder[idx + 1];
        nextOrder[idx + 1] = nextOrder[idx];
        nextOrder[idx] = tmp;
        store.setVetoOrder?.(nextOrder);
      });

      const pinBtn = el('button', 'btn-mini', pinned ? 'Unpin' : 'Pin');
      pinBtn.type = 'button';
      pinBtn.addEventListener('click', () => store.toggleVetoPin(mapId));

      const dropBtn = el('button', 'btn-mini', 'Drop');
      dropBtn.type = 'button';
      dropBtn.addEventListener('click', () => store.removeVetoMap(mapId));

      acts.append(upBtn, downBtn, pinBtn, dropBtn);
      li.append(info, acts);
      list.append(li);
    }
    card.append(list);

    const footerRow = el('div', 'card-subactions');
    const restoreBtn = el('button', 'btn-subtle', 'Restore');
    restoreBtn.type = 'button';
    restoreBtn.addEventListener('click', () => store.restoreVetoPool());
    const printBtn = el('button', 'btn-primary', 'Print brief');
    printBtn.type = 'button';
    printBtn.addEventListener('click', () => {
      renderPrintBrief(dom.printBrief, store.state, ui.lastScene);
      window.print();
    });
    footerRow.append(restoreBtn, printBtn);
    card.append(footerRow);
  }

  function renderInspectorCard(state, scene = null) {
    const card = dom.inspectorCard;
    if (!card) return;
    if (ui.noticeTimerId != null && typeof clearTimeout !== 'undefined') {
      clearTimeout(ui.noticeTimerId);
      ui.noticeTimerId = null;
    }
    ui.lastNoticeText = '';
    releaseDynamicCompareTriggers();
    card.replaceChildren();
    card.classList.remove('is-panel-mode', 'is-sheet-open');

    if (state.error) {
      card.classList.add('is-panel-mode');
      const isExpired = state.error.code === 'EXPIRED';
      card.append(
        el('h2', 'card-action', isExpired ? 'Local license expired (EXPIRED)' : `Error (${state.error.code})`),
        el(
          'p',
          'card-caption',
          isExpired
            ? 'Local licensed session ended. Volatile views, replays, filters, and print brief were cleared.'
            : 'Query did not complete. Retry or reset filters.'
        )
      );
      if (!isExpired) {
        const retryBtn = el('button', 'btn-primary', 'Retry query');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', () => {
          void store.refresh('retry');
        });
        card.append(retryBtn);
      }
      return;
    }

    const view = state.view;
    if (!view) {
      card.append(el('p', 'card-caption', state.mode === 'local' ? 'Loading local session...' : 'Loading synthetic fixture...'));
      return;
    }

    const activeScene = getActiveScene(state, scene);
    const mark = store.getSelectedMark();
    const lens = state.lens || 'atlas';

    if (lens === 'prep') {
      if (ui.subView === 'veto') {
        renderVetoPanel(card, state, view);
      } else {
        renderRehearsePanel(card, state, view, activeScene);
      }
      return;
    }
    if (lens === 'replay') {
      renderReplayPanel(card, state, activeScene);
      return;
    }
    if (lens === 'weapon' || (lens === 'atlas' && state.query.layer === 'hold')) {
      renderWeaponPanel(card, state, view, activeScene);
      return;
    }
    if (ui.subView === 'impact-qa' || state.query.layer === 'estimate') {
      renderImpactQaPanel(card, state, view);
      return;
    }

    renderAtlasCallout(card, state, view, mark);
  }

  // =========================================================================
  // Right Borderless 3-Row Scrollable Event Feed (zero per-frame DOM rebuild)
  // =========================================================================
  function buildEventFeed(state, scene, currentMs) {
    if (!dom.eventFeed || !dom.eventFeedList) return;
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    if (isExpired || !scene || scene.status !== 'ready') {
      ui.lastFeedKey = '';
      ui.feedEntries = [];
      ui.feedRows = [];
      ui.lastActiveFeedIdx = -2;
      ui.lastFeedEnded = null;
      dom.eventFeed.hidden = true;
      dom.eventFeedList.replaceChildren();
      if (dom.eventFeedSummary) {
        dom.eventFeedSummary.hidden = true;
        dom.eventFeedSummary.replaceChildren();
      }
      return;
    }

    dom.eventFeed.hidden = false;
    const feedKey = `${scene.source}|${scene.primaryRound?.key ?? ''}|${scene.drillVariant ?? ''}|${state.mode}`;
    if (feedKey !== ui.lastFeedKey) {
      ui.lastFeedKey = feedKey;
      ui.feedWindowOffset = 0;
      ui.lastActiveFeedIdx = -2;
      ui.lastFeedEnded = null;
      ui.feedEntries = buildFeedEntries(scene);
      ui.feedRows = [];
      dom.eventFeedList.replaceChildren();

      if (dom.eventFeedSource) {
        dom.eventFeedSource.textContent = scene.clipLabel || '';
      }

      for (const entry of ui.feedEntries) {
        const li = el('li', 'event-feed-item');
        const btn = el('button', 'event-row-btn');
        btn.type = 'button';
        btn.dataset.beatKey = entry.key;

        const timeSpan = el(
          'span',
          'event-row-time',
          formatElapsedMs(entry.ms, { precisionMs: entry.precisionMs }).replace(/\s+s$/, '')
        );
        const labelSpan = el('span', 'event-row-label', entry.fullLabel);
        btn.append(timeSpan, labelSpan);

        btn.addEventListener('click', () => {
          if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
          cursor.pause();
          store.setFocus?.(entry.subject, entry.key);
          cursor.seek(entry.ms);
          access.announce(`${formatElapsedMs(entry.ms, { precisionMs: entry.precisionMs })} ${entry.fullLabel}`);
        });

        li.append(btn);
        dom.eventFeedList.append(li);
        ui.feedRows.push({ li, btn, labelSpan, entry, isFuture: null });
      }

      // Prepare post-end summary nodes once (visibility flipped only when round ends)
      if (dom.eventFeedSummary) {
        dom.eventFeedSummary.replaceChildren();
        dom.eventFeedSummary.hidden = true;
        if (scene.source === 'drill') {
          const isB = scene.drillVariant === 'b';
          const phrases = isB
            ? [
                { label: 'Screen held', ms: 12400 },
                { label: 'entry survived', ms: 15600 },
                { label: 'retake stopped', ms: 44000 },
              ]
            : [
                { label: 'Open lane', ms: 12200 },
                { label: 'entry lost', ms: 12400 },
                { label: 'defuse', ms: 50000 },
              ];
          const beatRow = el('div', 'summary-beat-row');
          phrases.forEach((p, idx) => {
            if (idx > 0) beatRow.append(el('span', null, '\u2192'));
            const pBtn = el('button', 'summary-beat-btn', p.label);
            pBtn.type = 'button';
            pBtn.addEventListener('click', () => {
              cursor.pause();
              cursor.seek(p.ms);
            });
            beatRow.append(pBtn);
          });
          const calloutCopy = resolveCalloutCopy(state, state.view);
          const condLine = el(
            'p',
            'summary-note',
            isB
              ? calloutCopy.drillSummaryB
              : 'Observed sequence: forward hold on open lane (scripted pair).'
          );
          dom.eventFeedSummary.append(beatRow, condLine);
        }
      }
    }

    updateEventFeedHighlight(state, scene, currentMs);
  }

  function applyEventFeedWindow(activeIdx) {
    const total = ui.feedRows.length;
    if (total === 0) return;
    const maxStart = Math.max(0, total - 3);
    const baseStart = activeIdx >= 0 ? Math.max(0, Math.min(maxStart, activeIdx - 2)) : 0;
    const winStart = Math.max(0, Math.min(maxStart, baseStart + ui.feedWindowOffset));
    const winEnd = Math.min(total - 1, winStart + 2);
    for (let i = 0; i < total; i += 1) {
      ui.feedRows[i].li.hidden = i < winStart || i > winEnd;
    }
  }

  function updateEventFeedHighlight(state, scene, currentMs) {
    if (!ui.feedRows.length) return;
    let activeIdx = -1;
    const selKey = state.selectedBeatKey;

    for (let i = 0; i < ui.feedRows.length; i += 1) {
      const row = ui.feedRows[i];
      const isFuture = row.entry.ms > currentMs;
      if (row.isFuture !== isFuture) {
        row.isFuture = isFuture;
        row.btn.classList.toggle('is-future', isFuture);
        row.labelSpan.textContent = isFuture ? row.entry.futureLabel : row.entry.fullLabel;
      }
      if (!isFuture) activeIdx = i;
      if (selKey && row.entry.key === selKey && !isFuture) {
        activeIdx = i;
      }
    }

    if (activeIdx !== ui.lastActiveFeedIdx) {
      if (ui.lastActiveFeedIdx >= 0 && ui.feedRows[ui.lastActiveFeedIdx]) {
        ui.feedRows[ui.lastActiveFeedIdx].btn.classList.remove('is-active');
        ui.feedRows[ui.lastActiveFeedIdx].btn.removeAttribute('aria-current');
      }
      ui.lastActiveFeedIdx = activeIdx;
      ui.feedWindowOffset = 0;
      if (activeIdx >= 0 && ui.feedRows[activeIdx]) {
        const activeRow = ui.feedRows[activeIdx];
        activeRow.btn.classList.add('is-active');
        activeRow.btn.setAttribute('aria-current', 'true');
      }
      applyEventFeedWindow(activeIdx);
    }

    // Show 2-line post-end summary ONLY after drill reaches endMs
    if (dom.eventFeedSummary && scene?.source === 'drill') {
      const endMs = scene.primaryEvents?.endMs ?? scene.primaryRound?.end ?? 50000;
      const ended = currentMs >= endMs;
      if (ended !== ui.lastFeedEnded) {
        ui.lastFeedEnded = ended;
        dom.eventFeedSummary.hidden = !ended;
      }
    }
  }

  // =========================================================================
  // On-Demand Inspect Drawer (Evidence / Economy / Rehearsal / Veto + A11y List)
  // =========================================================================
  function renderInspectDrawer(state, scene = null) {
    const expired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    dom.inspectDrawer.hidden = !state.inspectOpen || expired;
    dom.inspectBtn.setAttribute('aria-expanded', String(state.inspectOpen && !expired));

    for (const tab of dom.inspectTabs) {
      const active = tab.dataset.inspectTab === state.inspectTab;
      tab.setAttribute('aria-selected', String(active));
      tab.classList.toggle('is-active', active);
    }

    const body = dom.inspectBody;
    if (!state.inspectOpen || !state.view || expired) {
      body.replaceChildren();
      return;
    }
    body.replaceChildren();

    const view = state.view;
    const mark = store.getSelectedMark();
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const activeWeaponId = state.query.weapons[0] || defaultWeapon;
    const weapon = view.profiles.find((p) => p.id === activeWeaponId) ?? view.profiles[0] ?? null;

    if (state.inspectTab === 'evidence') {
      if (!mark) {
        body.append(el('p', 'drawer-note', 'No eligible rounds in current filter.'));
        const clearBtn = el('button', 'btn-primary', 'Clear most restrictive filter');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', () => {
          void store.clearMostRestrictiveFilter();
        });
        body.append(clearBtn);
        return;
      }

      body.append(
        el(
          'p',
          'drawer-note',
          `Denominator: ${mark.stat.hits} positive of ${mark.stat.eligible} eligible rounds (${mark.stat.observed} observed, ${mark.stat.unknown} unknown) across ${mark.stat.series} series.`
        )
      );

      body.append(el('h3', 'drawer-subhead', `Supporting rounds (${mark.evidence.length})`));
      const supList = el('ul', 'round-list');
      mark.evidence.forEach((ref, idx) => {
        const li = document.createElement('li');
        const isCurrent = state.selectedRoundKey === ref.round;
        const btn = el(
          'button',
          isCurrent ? 'round-row is-active' : 'round-row',
          `Support #${idx + 1} (${formatElapsedMs(ref.ms)})`
        );
        btn.type = 'button';
        btn.dataset.roundKey = ref.round;
        if (adapter.mode === 'fiction') {
          adapter.getReplay(ref, view.revision, view.digest).then((rep) => {
            if (rep?.round) {
              btn.textContent = `Round ${rep.round.number} (${rep.round.patch}) at ${formatElapsedMs(ref.ms)}`;
            }
          }).catch(() => {});
        }
        btn.addEventListener('click', async () => {
          await store.selectRound(ref.round, { asCompare: false });
          if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
          const cue = Math.max(-15000, ref.ms - 3000);
          cursor.seek(state.query.layer === 'hold' ? ref.ms : cue);
          access.announce(`Loaded supporting round at ${formatElapsedMs(ref.ms)}.`);
        });
        li.append(btn);
        supList.append(li);
      });
      body.append(supList);

      body.append(el('h3', 'drawer-subhead', `Comparable exceptions (${mark.exceptions.length})`));
      if (mark.exceptions.length === 0) {
        body.append(el('p', 'drawer-note', 'No comparable exception in this filter.'));
      } else {
        const excList = el('ul', 'round-list');
        mark.exceptions.forEach((ref, idx) => {
          const li = document.createElement('li');
          const isComp = state.compareReplay?.round?.key === ref.round;
          const btn = el(
            'button',
            isComp ? 'round-row is-compare' : 'round-row',
            `Exception #${idx + 1} (${formatElapsedMs(ref.ms)})`
          );
          btn.type = 'button';
          if (adapter.mode === 'fiction') {
            adapter.getReplay(ref, view.revision, view.digest).then((rep) => {
              if (rep?.round) {
                btn.textContent = `Exception Round ${rep.round.number} (${rep.round.patch}) at ${formatElapsedMs(ref.ms)}`;
              }
            }).catch(() => {});
          }
          btn.addEventListener('click', async () => {
            await store.selectRound(ref.round, { asCompare: true });
            if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
            if (!compare.isActive()) compare.toggleLatch();
            access.announce('Paired exception round for comparison.');
          });
          li.append(btn);
          excList.append(li);
        });
        body.append(excList);
      }

      // Keyboard-accessible actors list equivalent to canvas (§7)
      const activeScene = getActiveScene(state, scene);
      const actors = activeScene?.primaryRound?.actors ?? [];
      if (actors.length > 0) {
        body.append(el('h3', 'drawer-subhead', `Players in active clip (${actors.length})`));
        const actorList = el('ul', 'round-list');
        for (const a of actors) {
          const li = document.createElement('li');
          const isFocused = state.focalId === a.id;
          const aBtn = el(
            'button',
            isFocused ? 'round-row is-active' : 'round-row',
            `${shortActorName(a.id, state.mode)} (${a.agent}, ${a.side})`
          );
          aBtn.type = 'button';
          aBtn.addEventListener('click', () => {
            store.setFocus?.(a.id, state.selectedBeatKey);
            access.announce(`Focused ${shortActorName(a.id, state.mode)}.`);
          });
          li.append(aBtn);
          actorList.append(li);
        }
        body.append(actorList);
      }
      return;
    }

    if (state.inspectTab === 'economy') {
      if (!weapon) {
        body.append(el('p', 'drawer-note', 'No weapon telemetry in current cohort.'));
        return;
      }

      const isOperatorThreshold = weapon.id === 'operator' || weapon.id === 'long-rifle';
      body.append(
        el(
          'h3',
          'drawer-subhead',
          isOperatorThreshold
            ? `Possession and $4,700 Operator Threshold (${weapon.id})`
            : `Possession and 500-Credit Affordability Bins (${weapon.id})`
        ),
        el(
          'p',
          'drawer-note',
          `Team barrier rounds: ${weapon.team.hits}/${weapon.team.eligible} (Wins with: ${weapon.withWin.hits}/${weapon.withWin.eligible}, without: ${weapon.withoutWin.hits}/${weapon.withoutWin.eligible}).`
        )
      );

      if (isOperatorThreshold) {
        const econTable = el('table', 'data-table');
        const cap = document.createElement('caption');
        cap.textContent = 'New at barrier (source unknown) by starting credits (carries excluded)';
        econTable.append(cap);

        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (const h of ['Cohort', 'New at barrier', 'Rate']) {
          const th = el('th', null, h);
          th.scope = 'col';
          htr.append(th);
        }
        thead.append(htr);
        const tbody = document.createElement('tbody');
        const rows = [
          ['Credits >= $4,700', `${weapon.rich.hits}/${weapon.rich.eligible}`, weapon.rich.eligible > 0 ? `${((100 * weapon.rich.hits) / weapon.rich.eligible).toFixed(1)}%` : 'N=0 (no eligible)'],
          ['Credits < $4,700 (source unknown)', `${weapon.low.hits}/${weapon.low.eligible}`, weapon.low.eligible > 0 ? `${((100 * weapon.low.hits) / weapon.low.eligible).toFixed(1)}%` : 'N=0 (no eligible)'],
          ['Saved into range', `${weapon.saved.hits}/${weapon.saved.eligible}`, weapon.saved.eligible > 0 ? `${((100 * weapon.saved.hits) / weapon.saved.eligible).toFixed(1)}%` : 'N=0 (no eligible)'],
        ];
        for (const r of rows) {
          const tr = document.createElement('tr');
          const th = el('th', null, r[0]);
          th.scope = 'row';
          tr.append(th, el('td', 'num', r[1]), el('td', 'num', r[2]));
          tbody.append(tr);
        }
        econTable.append(thead, tbody);
        body.append(econTable);

        const budgetWrap = el('div', 'control-group');
        const budgetLabel = el('label', 'control-label', `Hypothetical opponent budget: $${state.budgetSlider}`);
        budgetLabel.htmlFor = 'slider-budget';
        const budgetInput = document.createElement('input');
        budgetInput.id = 'slider-budget';
        budgetInput.type = 'range';
        budgetInput.min = '2000';
        budgetInput.max = '9000';
        budgetInput.step = '100';
        budgetInput.value = String(state.budgetSlider);
        budgetInput.addEventListener('input', () => {
          store.setLocalUi({ budgetSlider: Number(budgetInput.value) }, 'budget');
        });
        let conditionalNote;
        if (state.budgetSlider >= 4700) {
          conditionalNote = weapon.rich.eligible === 0
            ? 'Above $4,700 threshold: N=0 eligible player-rounds observed.'
            : `Above $4,700 threshold: ${weapon.rich.hits}/${weapon.rich.eligible} (${((100 * weapon.rich.hits) / weapon.rich.eligible).toFixed(1)}%) new at barrier (source unknown without purchase events).`;
        } else if (weapon.low.eligible === 0) {
          conditionalNote = 'Below $4,700 threshold: N=0 eligible player-rounds observed.';
        } else if (weapon.low.hits === 0) {
          conditionalNote = `Below $4,700 threshold: 0/${weapon.low.eligible} new at barrier (0 observed; source unknown without purchase events).`;
        } else {
          conditionalNote = `Below $4,700 threshold: ${weapon.low.hits}/${weapon.low.eligible} new at barrier (source unknown; purchase or drop events not recorded).`;
        }
        budgetWrap.append(budgetLabel, budgetInput, el('p', 'drawer-note', conditionalNote));
        body.append(budgetWrap);
      } else {
        const bins = Array.isArray(weapon.creditBins) ? weapon.creditBins : [];
        if (bins.length === 0) {
          body.append(el('p', 'drawer-note', 'No eligible player-rounds with starting credits observed (N=0).'));
        } else {
          const binTable = el('table', 'data-table');
          const cap = document.createElement('caption');
          cap.textContent = 'New at barrier (source unknown) by 500-credit bin (carries excluded)';
          binTable.append(cap);
          const thead = document.createElement('thead');
          const htr = document.createElement('tr');
          for (const h of ['Starting credits', 'New at barrier', 'Rate']) {
            const th = el('th', null, h);
            th.scope = 'col';
            htr.append(th);
          }
          thead.append(htr);
          const tbody = document.createElement('tbody');
          for (const b of bins) {
            const tr = document.createElement('tr');
            const th = el('th', null, `$${b.binStart}–$${b.binStart + 499}`);
            th.scope = 'row';
            const rate = b.eligible > 0 ? `${((100 * b.hits) / b.eligible).toFixed(1)}%` : 'N=0';
            tr.append(th, el('td', 'num', `${b.hits}/${b.eligible}`), el('td', 'num', rate));
            tbody.append(tr);
          }
          binTable.append(thead, tbody);
          body.append(binTable);
        }
      }

      body.append(el('h3', 'drawer-subhead', 'Opening carriers and shifts'));
      const carrierList = el('ul', 'compact-list');
      for (const c of weapon.carriers) {
        carrierList.append(el('li', null, `${shortActorName(c.player, state.mode)} (${c.agent}): ${c.n} barrier rounds`));
      }
      for (const s of weapon.shifts) {
        const kindLabel = s.kind === 'between' ? 'next round' : s.kind;
        carrierList.append(
          el('li', null, `Shift (${kindLabel}): ${shortActorName(s.from, state.mode)} to ${shortActorName(s.to, state.mode)} (${s.n}x)`)
        );
      }
      body.append(carrierList);

      body.append(el('h3', 'drawer-subhead', 'First recorded contact by window'));
      const fcList = el('ul', 'compact-list');
      for (const w of weapon.windows) {
        fcList.append(
          el('li', null, `${w.bin} s: ${w.firstContact} first contacts, ${w.forward}/${w.observable} forward (${w.atRisk} at risk)`)
        );
      }
      fcList.append(el('li', null, `No recorded contact: ${weapon.neverContact} opening holder rounds`));
      body.append(fcList);
      return;
    }

    if (state.inspectTab === 'rehearsal') {
      const selfWrap = el('div', 'control-group');
      const selfToggle = el(
        'button',
        state.selfScout ? 'btn-secondary is-active' : 'btn-secondary',
        state.selfScout ? 'Mode: Self-Scout (vary own habit)' : 'Mode: Opponent Prep (switch to Self-Scout)'
      );
      selfToggle.type = 'button';
      selfToggle.addEventListener('click', () => {
        void (store.setSelfScout ? store.setSelfScout(!state.selfScout) : store.refresh('self-scout'));
      });
      selfWrap.append(selfToggle);
      body.append(selfWrap);

      const compWrap = el('div', 'control-group');
      const compLabel = el('label', 'control-label', 'Attack composition (utility constraint)');
      compLabel.htmlFor = 'select-rehearsal-comp';
      const compSelect = document.createElement('select');
      compSelect.id = 'select-rehearsal-comp';
      const comps = adapter.catalog?.comps ?? [];
      setOptions(compSelect, comps.map((c) => ({ value: c.id, label: c.label })), state.rehearsalCompId);
      compSelect.addEventListener('change', () => {
        void (store.setRehearsalComp ? store.setRehearsalComp(compSelect.value) : store.refresh('comp'));
      });
      compWrap.append(compLabel, compSelect);
      body.append(compWrap);

      const corrWrap = el('div', 'control-group');
      const corrLabel = el('label', 'control-label', `Search corridor width: ${state.corridorWidthM} m (0 to 8 m)`);
      corrLabel.htmlFor = 'slider-corridor';
      const corrInput = document.createElement('input');
      corrInput.id = 'slider-corridor';
      corrInput.type = 'range';
      corrInput.min = '0';
      corrInput.max = '8';
      corrInput.step = '0.5';
      corrInput.value = String(state.corridorWidthM);
      corrInput.addEventListener('input', () => {
        store.setLocalUi({ corridorWidthM: Number(corrInput.value) }, 'corridor');
      });
      corrWrap.append(corrLabel, corrInput);
      body.append(corrWrap);

      const leadWrap = el('div', 'control-group');
      const leadSec = (state.query.leadMs / 1000).toFixed(1);
      const leadLabel = el('label', 'control-label', `Rehearsal lead before contact: ${leadSec} s`);
      leadLabel.htmlFor = 'slider-lead';
      const leadInput = document.createElement('input');
      leadInput.id = 'slider-lead';
      leadInput.type = 'range';
      leadInput.min = '0';
      leadInput.max = '6000';
      leadInput.step = '500';
      leadInput.value = String(state.query.leadMs);
      leadInput.addEventListener('change', () => {
        void (store.commitLeadMs ? store.commitLeadMs(Number(leadInput.value)) : store.updateQuery({ leadMs: Number(leadInput.value) }));
      });
      leadWrap.append(leadLabel, leadInput);
      body.append(leadWrap);

      body.append(el('h3', 'drawer-subhead', 'Deterministic rule call'));
      const callMs = view.call?.ms != null ? `+${(view.call.ms / 1000).toFixed(1)} s` : 'n/a';
      const calloutCopy = resolveCalloutCopy(state, view, mark);
      body.append(
        el('p', 'drawer-callout', view.call ? calloutCopy.action : 'No call in empty cohort'),
        el('p', 'drawer-note', `Rule: ${view.call?.rule ?? 'none'} | Drill time: ${callMs}`)
      );

      body.append(
        el('h3', 'drawer-subhead', 'Calibrated impact and causal status'),
        el('p', 'drawer-note', 'Projectile landing calibration: Production landing withheld (no promoted model; Geometry QA is analytical only).'),
        el('p', 'drawer-note', `Counter-utility win delta: Effect unknown (${view.call?.effect?.reasons?.join(', ') ?? 'insufficient support'}).`)
      );
      return;
    }

    if (state.inspectTab === 'veto') {
      body.append(
        el('h3', 'drawer-subhead', 'Bo3 and Bo5 map prep table'),
        el('p', 'drawer-note', 'Team map pool scope only (independent of cell filters). Null counts show —; observed zero shows 0.')
      );

      const table = el('table', 'data-table');
      const cap = document.createElement('caption');
      cap.textContent = state.mode === 'fiction' ? 'Synthetic map pool statistics' : 'Licensed team map pool statistics';
      table.append(cap);
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const h of ['Map', 'G/W', 'Setup', 'P/B', 'Pool']) {
        const th = el('th', null, h);
        th.scope = 'col';
        htr.append(th);
      }
      thead.append(htr);
      const tbody = document.createElement('tbody');
      const rows = view.veto.filter((r) => state.vetoPool.includes(r.map));
      for (const row of rows) {
        const tr = document.createElement('tr');
        const pinned = state.vetoPinned.includes(row.map);
        const label = displayMapName(state.mode, row.map);
        const th = el('th', null, pinned ? `${label} (pin)` : label);
        th.scope = 'row';
        const gw = el('td', 'num', `${row.gameN}/${row.wins}`);
        const setup = el('td', 'num', `${row.setup.hits}/${row.setup.eligible}`);
        const pb = el('td', 'num', `${formatNullable(row.picks)}/${formatNullable(row.bans)}`);
        const act = document.createElement('td');
        const pinBtn = el('button', 'btn-mini', pinned ? 'Unpin' : 'Pin');
        pinBtn.type = 'button';
        pinBtn.addEventListener('click', () => store.toggleVetoPin(row.map));
        const remBtn = el('button', 'btn-mini', 'Drop');
        remBtn.type = 'button';
        remBtn.addEventListener('click', () => store.removeVetoMap(row.map));
        act.append(pinBtn, remBtn);
        tr.append(th, gw, setup, pb, act);
        tbody.append(tr);
      }
      table.append(thead, tbody);
      body.append(table);

      const poolActions = el('div', 'drawer-actions');
      const restoreBtn = el('button', 'btn-secondary', 'Restore full pool');
      restoreBtn.type = 'button';
      restoreBtn.addEventListener('click', () => store.restoreVetoPool());

      const printActionBtn = el('button', 'btn-primary', 'Print 1-page brief');
      printActionBtn.type = 'button';
      printActionBtn.addEventListener('click', () => {
        renderPrintBrief(dom.printBrief, store.state, ui.lastScene);
        window.print();
      });
      poolActions.append(restoreBtn, printActionBtn);
      body.append(poolActions);
    }
  }

  // =========================================================================
  // 60fps Timeline Rail (zero per-frame replaceChildren)
  // =========================================================================
  function ensureScrubberTrack(state, cursorState, scene) {
    const startMs = cursorState.startMs;
    const endMs = cursorState.endMs;
    const span = Math.max(1, endMs - startMs);
    const pct = (ms) => Math.min(100, Math.max(0, ((ms - startMs) / span) * 100));
    const gapSig = cursorState.gapRanges.map((g) => `${g.startMs}:${g.endMs}`).join(',');
    const planLead = state.lens === 'prep' && ui.subView === 'rehearse'
      ? (Number.isFinite(state.draftLeadMs) ? state.draftLeadMs : state.query.leadMs)
      : '';
    const trackKey = `${scene?.primaryRound?.key ?? ''}|${startMs}|${endMs}|${gapSig}|${planLead}`;

    if (trackKey === ui.lastTrackKey && ui.fillEl) return;
    ui.lastTrackKey = trackKey;
    dom.scrubberVisual.replaceChildren();

    const fill = el('div', 'rail-fill');
    ui.fillEl = fill;
    dom.scrubberVisual.append(fill);

    const barrierInRange = startMs <= 0 && endMs >= 0;
    const barrierPct = pct(0);
    if (barrierInRange) {
      const barrierTick = el('div', 'rail-barrier');
      barrierTick.dataset.barrierTick = 'true';
      barrierTick.style.left = `${barrierPct.toFixed(4)}%`;
      barrierTick.title = '0:00 Barrier';
      dom.scrubberVisual.append(barrierTick);
    }

    if (dom.barrierLabel) {
      dom.barrierLabel.hidden = !barrierInRange;
      if (barrierInRange) {
        const clampedPct = Math.max(8, Math.min(92, barrierPct));
        dom.barrierLabel.style.left = `${clampedPct.toFixed(2)}%`;
      }
    }

    for (const tick of scene?.primaryEvents?.ticks ?? []) {
      const marker = el(
        'div',
        tick.kinds.includes('kill') || tick.kinds.includes('damage')
          ? 'rail-event-tick is-combat'
          : 'rail-event-tick'
      );
      marker.style.left = `${pct(tick.ms)}%`;
      dom.scrubberVisual.append(marker);
    }

    for (const g of cursorState.gapRanges) {
      const gapBar = el('div', 'rail-gap');
      const left = pct(g.startMs);
      const right = pct(g.endMs);
      gapBar.style.left = `${left}%`;
      gapBar.style.width = `${Math.max(1, right - left)}%`;
      gapBar.title = 'Telemetry gap';
      dom.scrubberVisual.append(gapBar);
    }

    if (planLead !== '' && scene?.source === 'drill') {
      const fs = scene.primary?.cues?.flashSpec;
      const contactMs = scene.primary?.cues?.contactMs;
      if (fs && Number.isFinite(contactMs)) {
        const win = planWindow(contactMs, Number(planLead), fs.delayMs, fs.durationMs);
        if (win.valid) {
          const planBar = el('div', 'rail-plan');
          const left = pct(win.effectStartMs);
          const right = pct(win.effectEndMs);
          planBar.style.left = `${left}%`;
          planBar.style.width = `${Math.max(1, right - left)}%`;
          dom.scrubberVisual.append(planBar);
        }
      }
    }
  }

  function renderTimeline(state, cursorState, scene = null) {
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED' || cursorState.locked);
    dom.playBtn.disabled = isExpired;
    dom.prevEventBtn.disabled = isExpired;
    dom.nextEventBtn.disabled = isExpired;
    dom.skipGapsBtn.disabled = isExpired;
    dom.scrubber.disabled = isExpired;
    for (const btn of dom.speedBtns) {
      btn.disabled = isExpired;
    }

    if (isExpired) {
      dom.playBtn.textContent = 'Play';
      dom.playBtn.setAttribute('aria-pressed', 'false');
      dom.skipGapsBtn.classList.remove('is-active');
      dom.skipGapsBtn.setAttribute('aria-pressed', 'false');
      dom.scrubber.min = '0';
      dom.scrubber.max = '0';
      dom.scrubber.value = '0';
      dom.timeReadout.textContent = '--';
      dom.roundReadout.textContent = 'No round';
      dom.scrubberVisual.replaceChildren();
      ui.lastTrackKey = '';
      ui.fillEl = null;
      ui.lastTimeText = '';
      if (dom.sourceToggleBtn) dom.sourceToggleBtn.hidden = true;
      return;
    }

    const activeScene = scene ?? ui.lastScene ?? getActiveScene(state);
    const playText = cursorState.playing ? 'Pause' : 'Play';
    if (dom.playBtn.textContent !== playText) {
      dom.playBtn.textContent = playText;
      dom.playBtn.setAttribute('aria-pressed', String(cursorState.playing));
    }

    for (const btn of dom.speedBtns) {
      const sp = Number(btn.dataset.speedBtn);
      const active = sp === cursorState.speed;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    dom.skipGapsBtn.classList.toggle('is-active', cursorState.skipGaps);
    dom.skipGapsBtn.setAttribute('aria-pressed', String(cursorState.skipGaps));

    const minStr = String(cursorState.startMs);
    const maxStr = String(cursorState.endMs);
    const valStr = String(Math.trunc(cursorState.currentMs));
    if (dom.scrubber.min !== minStr) dom.scrubber.min = minStr;
    if (dom.scrubber.max !== maxStr) dom.scrubber.max = maxStr;
    if (dom.scrubber.value !== valStr) dom.scrubber.value = valStr;

    const timeText = formatElapsedMs(cursorState.currentMs);
    if (timeText !== ui.lastTimeText) {
      ui.lastTimeText = timeText;
      dom.timeReadout.textContent = timeText;
    }

    const clipTag = activeScene?.source === 'drill'
      ? `${activeScene.clipLabel} \u00B7 Drill \u00B7 scripted`
      : activeScene?.primaryRound
        ? `Evidence R${activeScene.primaryRound.number} (${activeScene.primaryRound.patch})`
        : state.activeReplay?.round
          ? `Round ${state.activeReplay.round.number} (${state.activeReplay.round.patch})`
          : 'No round';
    if (dom.roundReadout.textContent !== clipTag) {
      dom.roundReadout.textContent = clipTag;
    }

    ensureScrubberTrack(state, cursorState, activeScene);
    if (ui.fillEl) {
      const span = Math.max(1, cursorState.endMs - cursorState.startMs);
      const ratio = Math.min(1, Math.max(0, (cursorState.currentMs - cursorState.startMs) / span));
      ui.fillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }

    // Update feed highlight and zero-spoiler masking without rebuilding DOM
    updateEventFeedHighlight(state, activeScene, cursorState.currentMs);

    // Update compare banner status dynamically as clock moves across shorter paired rounds
    if (state.compareActive && canCompareScene(activeScene)) {
      const pairedRound = activeScene?.pairedRound ?? null;
      const status = compare.getCompareStatus(pairedRound, cursorState.currentMs, {
        clipLabel: activeScene?.pairedClipLabel ?? undefined,
      });
      const nextText = status.ended
        ? status.label
        : `Compare active \u00B7 ${status.label}`;
      if (nextText !== ui.lastCompareText) {
        ui.lastCompareText = nextText;
        dom.compareBanner.hidden = false;
        dom.compareBanner.textContent = nextText;
      }
    }
  }

  function syncLensHighlights(state, scene = null) {
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    const activeScene = isExpired ? null : (scene ?? ui.lastScene);
    const hasComparePair = canCompareScene(activeScene);
    const activeLens = state.lens === 'atlas' && state.query.layer === 'hold'
      ? 'weapon'
      : (state.lens || 'atlas');

    for (const cell of dom.lensCells) {
      cell.classList.toggle('is-active', !isExpired && cell.dataset.lensCell === activeLens);
    }
    for (const btn of dom.lensBtns) {
      const active = !isExpired && btn.dataset.lensBtn === activeLens;
      btn.disabled = isExpired;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of dom.subBtns) {
      const sub = btn.dataset.subBtn;
      const isDrillBtn = sub === 'drill-5v5';
      // Hide 5v5 drill shortcut in local mode
      if (isDrillBtn) {
        btn.hidden = state.mode !== 'fiction';
      } else if (sub === 'hold-space') {
        btn.hidden = isExpired || !hasComparePair;
      }
      btn.disabled = isExpired || (sub === 'hold-space' && !hasComparePair);
      const active = !isExpired && (
        (sub === 'impact-qa' && activeLens === 'atlas' && (state.query.layer === 'estimate' || ui.subView === 'impact-qa'))
        || (sub === 'heatmap' && activeLens === 'atlas' && state.query.layer === 'origin' && ui.subView === 'heatmap')
        || (sub === 'hold-space' && hasComparePair && state.compareActive)
        || (sub === 'drill-5v5' && state.source === 'drill' && activeLens === 'replay')
        || (sub === ui.subView && sub !== 'heatmap' && sub !== 'impact-qa' && sub !== 'drill-5v5' && sub !== 'hold-space')
      );
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function toggleInspect(open, tab = null, triggerEl = null) {
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    const next = open == null ? !store.state.inspectOpen : open;
    if (next) {
      access.rememberFocus(triggerEl || dom.inspectBtn);
      store.setLocalUi({
        inspectOpen: true,
        inspectTab: tab || store.state.inspectTab,
        filtersOpen: false,
      }, 'inspect-open');
      access.focusFirst(dom.inspectDrawer);
    } else {
      store.setLocalUi({ inspectOpen: false }, 'inspect-close');
      access.restoreFocus();
    }
  }

  function toggleFilters(open, triggerEl = null) {
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    const next = open == null ? !store.state.filtersOpen : open;
    if (next) {
      access.rememberFocus(triggerEl || dom.filtersBtn);
      store.setLocalUi({ filtersOpen: true, inspectOpen: false }, 'filters-open');
      access.focusFirst(dom.filtersPanel);
    } else {
      store.setLocalUi({ filtersOpen: false }, 'filters-close');
      access.restoreFocus();
    }
  }

  function purge() {
    if (ui.leadRafId != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(ui.leadRafId);
      ui.leadRafId = null;
    }
    resetLocalUi();
    ui.pendingLeadMs = null;
    ui.preDragLeadMs = null;
    ui.lastScene = null;
    ui.lastTrackKey = '';
    ui.fillEl = null;
    ui.lastFeedKey = '';
    ui.feedEntries = [];
    ui.feedRows = [];
    ui.lastActiveFeedIdx = -2;
    ui.lastFeedEnded = null;
    ui.lastTimeText = '';
    ui.lastCompareText = '';
    if (ui.noticeTimerId != null && typeof clearTimeout !== 'undefined') {
      clearTimeout(ui.noticeTimerId);
      ui.noticeTimerId = null;
    }
    ui.lastNoticeText = '';
    releaseDynamicCompareTriggers();
    clearFilterSelects();
    dom.eventFeedList?.replaceChildren();
    dom.eventFeedSummary?.replaceChildren();
    if (dom.eventFeed) dom.eventFeed.hidden = true;
    dom.scrubberVisual?.replaceChildren();
    dom.inspectBody?.replaceChildren();
    dom.printBrief?.replaceChildren();
    if (dom.noticeBanner) {
      dom.noticeBanner.hidden = true;
      dom.noticeBanner.textContent = '';
    }
    if (dom.compareBanner) {
      dom.compareBanner.hidden = true;
      dom.compareBanner.textContent = '';
    }
  }

  function getReservedRects() {
    if (!dom.stage) return [];
    const stageRect = dom.stage.getBoundingClientRect();
    const candidates = [
      { id: 'inspector-card', el: dom.inspectorCard },
      { id: 'event-feed', el: dom.eventFeed },
      { id: 'filters-panel', el: dom.filtersPanel },
      { id: 'inspect-drawer', el: dom.inspectDrawer },
    ];
    const out = [];
    for (const c of candidates) {
      if (!c.el || c.el.hidden) continue;
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(c.el) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue;
      const r = c.el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.push({
        id: c.id,
        x: r.left - stageRect.left,
        y: r.top - stageRect.top,
        w: r.width,
        h: r.height,
      });
    }
    return out;
  }

  function bindEvents() {
    // Command strip direct map / team / side / Self-Scout controls
    dom.cmdMap?.addEventListener('change', () => {
      void store.updateQuery({ map: dom.cmdMap.value });
      camera.fit();
      canvasApi.invalidateBase();
    });
    dom.cmdTeam?.addEventListener('change', () => {
      void store.updateQuery({ team: dom.cmdTeam.value });
    });
    dom.cmdSide?.addEventListener('click', () => {
      const curr = store.state.query.sides[0] ?? 'defender';
      const next = curr === 'defender' ? 'attacker' : 'defender';
      void store.updateQuery({ sides: [next] });
    });
    dom.selfScoutBtn?.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      if (typeof store.setSelfScout === 'function') {
        void store.setSelfScout(!store.state.selfScout);
      } else {
        store.setLocalUi({ selfScout: !store.state.selfScout }, 'self-scout');
        void store.refresh('self-scout');
      }
    });

    // 4-lens primary buttons
    for (const btn of dom.lensBtns) {
      btn.addEventListener('click', () => {
        void activateLens(btn.dataset.lensBtn);
      });
    }

    // Sibling sub-links
    for (const btn of dom.subBtns) {
      const sub = btn.dataset.subBtn;
      if (sub === 'hold-space') {
        if (typeof compare.bindTrigger === 'function') {
          compare.bindTrigger(btn);
        } else {
          btn.addEventListener('click', () => compare.toggleLatch?.());
        }
        continue;
      }
      btn.addEventListener('click', () => {
        if (sub === 'heatmap') void activateLens('atlas', 'heatmap');
        else if (sub === 'impact-qa') void activateLens('atlas', 'impact-qa');
        else if (sub === 'threshold') void activateLens('weapon', 'threshold');
        else if (sub === 'carriers') void activateLens('weapon', 'carriers');
        else if (sub === 'drill-5v5') void activateLens('replay', 'drill-5v5');
        else if (sub === 'rehearse') void activateLens('prep', 'rehearse');
        else if (sub === 'veto') void activateLens('prep', 'veto');
      });
    }

    dom.filtersBtn.addEventListener('click', () => toggleFilters(null, dom.filtersBtn));
    dom.filtersClose.addEventListener('click', () => toggleFilters(false));
    dom.inspectBtn.addEventListener('click', () => toggleInspect(null, null, dom.inspectBtn));
    dom.inspectClose.addEventListener('click', () => toggleInspect(false));

    for (const tab of dom.inspectTabs) {
      tab.addEventListener('click', () => {
        store.setLocalUi({ inspectTab: tab.dataset.inspectTab }, 'inspect-tab');
      });
    }

    dom.undoBtn.addEventListener('click', () => {
      void store.undo();
    });
    dom.resetBtn.addEventListener('click', () => {
      resetLocalUi();
      void store.resetAll();
    });
    dom.fClearBtn.addEventListener('click', () => {
      resetLocalUi();
      void store.resetAll();
    });
    dom.fitBtn.addEventListener('click', () => {
      camera.fit();
      canvasApi.invalidateBase();
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
        access.announce('Map zoom reset to fit.');
      }
    });
    dom.printBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      renderPrintBrief(dom.printBrief, store.state, ui.lastScene);
      window.print();
    });

    // §4.7: Re-verify state & clear if expired right before print
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeprint', () => {
        renderPrintBrief(dom.printBrief, store.state, ui.lastScene);
      });
    }

    // Timeline transport controls
    dom.playBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.togglePlay();
    });
    dom.prevEventBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.stepEvent(-1);
    });
    dom.nextEventBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.stepEvent(1);
    });
    for (const btn of dom.speedBtns) {
      btn.addEventListener('click', () => {
        if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
        cursor.setSpeed(Number(btn.dataset.speedBtn));
      });
    }
    dom.skipGapsBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      const next = !cursor.getState().skipGaps;
      cursor.setSkipGaps(next);
      store.setLocalUi({ skipGaps: next }, 'skip-gaps');
    });
    dom.scrubber.addEventListener('input', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.pause();
      cursor.seek(Number(dom.scrubber.value));
    });
    dom.sourceToggleBtn?.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      if (store.state.mode !== 'fiction') return;
      const nextSource = store.state.source === 'drill' ? 'evidence' : 'drill';
      store.setSource?.(nextSource);
    });

    // Filter popover selects
    dom.fTeam.addEventListener('change', () => {
      void store.updateQuery({ team: dom.fTeam.value });
    });
    dom.fLeague?.addEventListener('change', () => {
      if (store.state.mode === 'fiction') return;
      void store.updateQuery({ leagues: dom.fLeague.value ? [dom.fLeague.value] : [] });
    });
    dom.fMap.addEventListener('change', () => {
      void store.updateQuery({ map: dom.fMap.value });
      camera.fit();
      canvasApi.invalidateBase();
    });
    dom.fOpponent.addEventListener('change', () => {
      void store.updateQuery({ opponents: dom.fOpponent.value ? [dom.fOpponent.value] : [] });
    });
    dom.fPatch.addEventListener('change', () => {
      void store.updateQuery({ patches: dom.fPatch.value ? [dom.fPatch.value] : [] });
    });
    dom.fSide.addEventListener('change', () => {
      void store.updateQuery({ sides: [dom.fSide.value] });
    });
    dom.fPlayer.addEventListener('change', () => {
      void store.updateQuery({ players: dom.fPlayer.value ? [dom.fPlayer.value] : [] });
    });
    dom.fAgent.addEventListener('change', () => {
      void store.updateQuery({ agents: dom.fAgent.value ? [dom.fAgent.value] : [] });
    });
    dom.fWeapon.addEventListener('change', () => {
      void store.updateQuery({ weapons: dom.fWeapon.value ? [dom.fWeapon.value] : [] });
    });
    dom.fWeaponScope.addEventListener('change', () => {
      void store.updateQuery({ weaponScope: dom.fWeaponScope.value });
    });
    dom.fAbility.addEventListener('change', () => {
      void store.updateQuery({ abilities: dom.fAbility.value ? [dom.fAbility.value] : [] });
    });
    dom.fSamePlayer.addEventListener('change', () => {
      void store.updateQuery({ samePlayer: dom.fSamePlayer.checked });
    });
    dom.fObservedOnly.addEventListener('change', () => {
      store.setLocalUi({ observedOnly: dom.fObservedOnly.checked }, 'observed-only');
    });

    // Wheel scrolling across the 3-row event feed window (zero native scrollbar clutter)
    dom.eventFeed?.addEventListener('wheel', (ev) => {
      if (ui.feedRows.length <= 3) return;
      ev.preventDefault();
      const step = ev.deltaY > 0 ? 1 : -1;
      const maxStart = Math.max(0, ui.feedRows.length - 3);
      const baseStart = ui.lastActiveFeedIdx >= 0 ? Math.max(0, Math.min(maxStart, ui.lastActiveFeedIdx - 2)) : 0;
      const nextStart = Math.max(0, Math.min(maxStart, baseStart + ui.feedWindowOffset + step));
      ui.feedWindowOffset = nextStart - baseStart;
      applyEventFeedWindow(ui.lastActiveFeedIdx);
    }, { passive: false });

    // Register atomic purge & reset handlers with store
    store.registerPurgeHandler?.(() => {
      purge();
    });
    store.subscribe?.((nextState, reason) => {
      if (reason === 'reset' && !nextState.expired) {
        resetLocalUi();
      }
    });
  }

  function sync(state, cursorState, scene = null) {
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    ui.subView = isExpired ? 'heatmap' : reconcileSubView(state, state.uiSubView ?? ui.subView);
    const activeScene = isExpired ? null : getActiveScene(state, scene);

    const showCompare = !isExpired && Boolean(state.compareActive) && canCompareScene(activeScene);
    if (dom.stage) {
      dom.stage.classList.toggle('is-compare', showCompare);
    }

    syncLensHighlights(state, activeScene);

    // Top bar states
    const activeFilterCount = isExpired ? 0 : countActiveDetailFilters(state.query, state.observedOnly);
    dom.filtersBtn.textContent = activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters';
    dom.filtersBtn.disabled = isExpired;
    dom.filtersPanel.hidden = isExpired || !state.filtersOpen;
    dom.filtersBtn.setAttribute('aria-expanded', String(!isExpired && state.filtersOpen));

    if (dom.cmdMap) dom.cmdMap.disabled = isExpired;
    if (dom.cmdTeam) dom.cmdTeam.disabled = isExpired;
    if (dom.cmdSide) dom.cmdSide.disabled = isExpired;
    if (dom.selfScoutBtn) {
      dom.selfScoutBtn.disabled = isExpired;
      dom.selfScoutBtn.classList.toggle('is-active', !isExpired && Boolean(state.selfScout));
      dom.selfScoutBtn.setAttribute('aria-pressed', String(!isExpired && Boolean(state.selfScout)));
    }

    dom.undoBtn.disabled = isExpired || state.undoStack.length === 0;
    dom.resetBtn.disabled = isExpired;
    dom.fitBtn.disabled = isExpired;
    dom.inspectBtn.disabled = isExpired;
    dom.printBtn.disabled = isExpired;

    const localScope = state.view?.scope ?? adapter.scope;
    dom.provenancePill.textContent =
      state.mode === 'fiction'
        ? 'Synthetic example'
        : isExpired
          ? 'Local expired'
          : localScope === 'partial'
            ? 'Local licensed (partial)'
            : 'Local licensed';

    if (!isExpired && state.notice) {
      dom.noticeBanner.hidden = false;
      dom.noticeBanner.textContent = state.notice;
      if (state.notice !== ui.lastNoticeText) {
        ui.lastNoticeText = state.notice;
        if (ui.noticeTimerId != null && typeof clearTimeout !== 'undefined') {
          clearTimeout(ui.noticeTimerId);
          ui.noticeTimerId = null;
        }
        if (state.notice === 'Filters and rehearsal reset.' || state.notice === 'Restored previous state.') {
          ui.noticeTimerId = setTimeout(() => {
            ui.noticeTimerId = null;
            if (store.state.notice === ui.lastNoticeText) {
              dom.noticeBanner.hidden = true;
            }
          }, 2400);
        }
      }
    } else {
      ui.lastNoticeText = '';
      if (ui.noticeTimerId != null && typeof clearTimeout !== 'undefined') {
        clearTimeout(ui.noticeTimerId);
        ui.noticeTimerId = null;
      }
      dom.noticeBanner.hidden = true;
      dom.noticeBanner.textContent = '';
    }

    // Center compare pill
    if (showCompare) {
      const pairedRound = activeScene?.pairedRound ?? null;
      const status = compare.getCompareStatus(pairedRound, cursorState.currentMs, {
        clipLabel: activeScene?.pairedClipLabel ?? undefined,
      });
      const text = status.ended ? status.label : `Compare active \u00B7 ${status.label}`;
      ui.lastCompareText = text;
      dom.compareBanner.hidden = false;
      dom.compareBanner.textContent = text;
    } else {
      ui.lastCompareText = '';
      dom.compareBanner.hidden = true;
      dom.compareBanner.textContent = '';
    }

    // Source toggle button on rail (hidden completely in local mode!)
    if (dom.sourceToggleBtn) {
      const showToggle = !isExpired && state.mode === 'fiction' && Boolean(activeScene?.drillEligible);
      dom.sourceToggleBtn.hidden = !showToggle;
      if (showToggle) {
        const isDrill = activeScene.source === 'drill';
        const drillLabel = state.drillVariant === 'b' ? '5v5 drill B' : '5v5 drill A';
        dom.sourceToggleBtn.textContent = isDrill
          ? `${drillLabel} \u21C4 Evidence`
          : `Evidence \u21C4 ${drillLabel}`;
        dom.sourceToggleBtn.classList.toggle('is-active', isDrill);
        dom.sourceToggleBtn.setAttribute('aria-pressed', String(isDrill));
      }
    }

    populateFilterSelects(state);
    renderInspectorCard(state, activeScene);
    buildEventFeed(state, activeScene, cursorState.currentMs);
    renderInspectDrawer(state, activeScene);
    renderTimeline(state, cursorState, activeScene);
    renderPrintBrief(dom.printBrief, state, activeScene);
  }

  function getRenderOptions(scene = null) {
    const state = store.state;
    if (state.expired || state.error?.code === 'EXPIRED') {
      return { impactMode: null, calibrationDemo: null, planOverlay: null };
    }
    const activeScene = scene ?? ui.lastScene;
    const subView = reconcileSubView(state, state.uiSubView ?? ui.subView);
    const isImpact = subView === 'impact-qa' || state.query.layer === 'estimate';
    let impactMode = null;
    if (isImpact) {
      if (state.mode === 'local') {
        impactMode = 'withheld';
      } else if (ui.impactMode === 'calibrated') {
        impactMode = 'calibrated-demo';
      } else {
        impactMode = ui.impactMode;
      }
    }

    let planOverlay = null;
    if (state.lens === 'prep' && subView === 'rehearse' && state.planTool && activeScene?.source === 'drill') {
      const flashSpec = activeScene.primary?.cues?.flashSpec;
      const contactMs = activeScene.primary?.cues?.contactMs;
      if (flashSpec && Array.isArray(flashSpec.targetCm) && Number.isFinite(contactMs)) {
        const effectiveLeadMs = Number.isFinite(state.draftLeadMs) ? state.draftLeadMs : state.query.leadMs;
        const win = planWindow(contactMs, effectiveLeadMs, flashSpec.delayMs, flashSpec.durationMs);
        let statusLabel = '';
        if (win.status === 'overlaps') {
          statusLabel = `Timing overlaps · ${(win.remainingMs / 1000).toFixed(1)} s left`;
        } else if (win.status === 'early') {
          statusLabel = `Ended ${(win.earlyByMs / 1000).toFixed(1)} s early`;
        } else if (win.status === 'late') {
          statusLabel = `Starts ${(win.lateByMs / 1000).toFixed(1)} s late`;
        }
        planOverlay = {
          targetCm: flashSpec.targetCm,
          radiusCm: 260,
          statusLabel,
          clearValid: win.status === 'overlaps',
        };
      }
    }

    return {
      impactMode,
      calibrationDemo: impactMode === 'calibrated-demo' ? (state.calibrationDemo ?? adapter.getCalibrationDemo?.(ui.calibrationN) ?? null) : null,
      planOverlay,
    };
  }

  bindEvents();

  return {
    sync,
    renderTimeline,
    toggleInspect,
    toggleFilters,
    purge,
    getReservedRects,
    getRenderOptions,
  };
}
