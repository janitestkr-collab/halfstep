/**
 * Full DOM control wiring for Halfstep workbench (§7, §9, §10).
 * Strict textContent usage everywhere (zero innerHTML with dynamic data).
 */

import { formatElapsedMs } from './cursor.mjs';
import { renderPrintBrief } from './brief.mjs';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function setOptions(selectEl, items, currentValue, { includeAll = false, allLabel = 'All' } = {}) {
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
    layerBtns: [...document.querySelectorAll('[data-layer-btn]')],
    filtersBtn: document.getElementById('btn-filters'),
    filtersPanel: document.getElementById('filters-panel'),
    filtersClose: document.getElementById('btn-filters-close'),
    undoBtn: document.getElementById('btn-undo'),
    resetBtn: document.getElementById('btn-reset'),
    fitBtn: document.getElementById('btn-fit'),
    inspectBtn: document.getElementById('btn-inspect'),
    printBtn: document.getElementById('btn-print'),
    compareBanner: document.getElementById('compare-banner'),
    provenancePill: document.getElementById('provenance-pill'),
    noticeBanner: document.getElementById('notice-banner'),
    inspectorCard: document.getElementById('inspector-card'),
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
    timeReadout: document.getElementById('time-readout'),
    roundReadout: document.getElementById('round-readout'),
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

  function clearFilterSelects() {
    const selects = [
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
    if (state.error?.code === 'EXPIRED' || !adapter.catalog) {
      clearFilterSelects();
      return;
    }
    const cat = adapter.catalog;

    const currentTeam = cat.teams.find((t) => t.id === state.query.team) ?? cat.teams[0];
    setOptions(dom.fTeam, cat.teams.map((t) => ({ value: t.id, label: t.name })), state.query.team);
    if (dom.fLeague) {
      const teamLeagueIds = Array.isArray(currentTeam?.leagues) && currentTeam.leagues.length > 0
        ? currentTeam.leagues
        : (cat.leagues ?? []).map((l) => (typeof l === 'string' ? l : l.id));
      const leagueItems = teamLeagueIds.map((id) => {
        const found = (cat.leagues ?? []).find((l) => (typeof l === 'string' ? l === id : l.id === id));
        return { value: id, label: typeof found === 'string' ? found : (found?.label ?? id) };
      });
      setOptions(
        dom.fLeague,
        leagueItems,
        state.query.leagues[0] ?? '',
        { includeAll: true, allLabel: 'All leagues' }
      );
    }
    setOptions(dom.fMap, cat.maps.map((m) => ({ value: m.id, label: m.name })), state.query.map);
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
    dom.fWeaponScope.value = state.query.weaponScope;
    setOptions(
      dom.fAbility,
      cat.abilities.map((a) => ({ value: a.id, label: a.label })),
      state.query.abilities[0] ?? '',
      { includeAll: true, allLabel: 'All abilities' }
    );
    dom.fSamePlayer.checked = state.query.samePlayer;
    dom.fObservedOnly.checked = state.observedOnly;
  }

  async function switchLayer(layer) {
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const defaultAbilities = adapter.mode === 'local' ? (adapter.initialQuery?.abilities ?? []) : ['wire-anchor'];
    if (layer === 'hold') {
      await store.updateQuery({ layer: 'hold', phase: null, weapons: [defaultWeapon] });
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') cursor.seek(12400);
    } else if (layer === 'estimate') {
      await store.updateQuery({ layer: 'estimate', phase: null, weapons: [] });
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') cursor.seek(14800);
    } else {
      await store.updateQuery({ layer: 'origin', phase: 'prep', weapons: [], abilities: defaultAbilities });
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') cursor.seek(-3500);
    }
  }

  function createMobileLayerBar(state) {
    const bar = el('div', 'mobile-layer-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Mobile view switcher');
    const items = [
      { layer: 'origin', label: 'Origins' },
      { layer: 'hold', label: 'Holds' },
      { layer: 'estimate', label: 'QA' },
    ];
    for (const item of items) {
      const active = state.query.layer === item.layer;
      const btn = el('button', active ? 'mobile-layer-btn is-active' : 'mobile-layer-btn', item.label);
      btn.type = 'button';
      btn.dataset.mobileLayerBtn = item.layer;
      btn.setAttribute('aria-pressed', String(active));
      btn.addEventListener('click', async () => {
        await switchLayer(item.layer);
        if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
          access.announce(`Switched view to ${item.label}.`);
        }
      });
      bar.append(btn);
    }
    const resetBtn = el('button', 'mobile-layer-btn', 'Reset');
    resetBtn.type = 'button';
    resetBtn.dataset.mobileResetBtn = 'true';
    resetBtn.addEventListener('click', () => store.resetAll());
    bar.append(resetBtn);
    return bar;
  }

  function renderInspectorCard(state) {
    const card = dom.inspectorCard;
    card.replaceChildren();
    const view = state.view;

    if (state.error) {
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
        retryBtn.addEventListener('click', () => store.refresh('retry'));
        card.append(retryBtn);
      }
      return;
    }

    if (!view) {
      card.append(el('p', 'card-caption', state.mode === 'local' ? 'Loading local session...' : 'Loading synthetic fixture...'));
      return;
    }

    card.append(createMobileLayerBar(state));

    const mark = store.getSelectedMark();
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const primaryWeapon = view.profiles.find((p) => p.id === (state.query.weapons[0] || defaultWeapon)) ?? view.profiles[0];
    const hasHoldWindows = Boolean(primaryWeapon && primaryWeapon.windows.some((w) => w.start > 0));

    if (state.query.layer === 'hold' && primaryWeapon && (mark || hasHoldWindows)) {
      // View B: The Exception (8/10, 1/10, 2/8)
      const grid = el('div', 'bin-grid');
      for (const w of primaryWeapon.windows) {
        const col = el('div', 'bin-col');
        const label = w.bin === '40+' ? '40s+' : `${w.bin}s`;
        col.append(
          el('span', 'bin-label', label),
          el('strong', 'bin-ratio', `${w.forward}/${w.observable}`)
        );
        grid.append(col);
      }
      card.append(
        grid,
        el('p', 'card-caption', 'Forward holds in observable rounds')
      );

      // Compare interactive trigger (Hold Space + pointer hold + click latch!)
      const compareRow = el('div', 'compare-row');
      const cmpBtn = el(
        'button',
        state.compareActive ? 'btn-compare is-active' : 'btn-compare',
        state.compareLatched ? 'Comparing (release latch)' : 'Hold Space to compare'
      );
      cmpBtn.type = 'button';
      cmpBtn.dataset.focusId = 'card-compare';
      cmpBtn.setAttribute('data-compare-trigger', 'true');
      cmpBtn.setAttribute('aria-pressed', String(state.compareActive));
      cmpBtn.addEventListener('pointerdown', () => compare.setPointerHold(true));
      cmpBtn.addEventListener('pointerup', () => compare.setPointerHold(false));
      cmpBtn.addEventListener('pointerleave', () => compare.setPointerHold(false));
      cmpBtn.addEventListener('click', () => compare.toggleLatch());
      compareRow.append(cmpBtn);
      card.append(compareRow);

      const drawerBtn = el('button', 'btn-disclosure', 'Evidence and Economy');
      drawerBtn.type = 'button';
      drawerBtn.dataset.focusId = 'card-evidence-economy';
      drawerBtn.setAttribute('aria-expanded', String(state.inspectOpen));
      drawerBtn.addEventListener('click', () => toggleInspect(true, 'economy', drawerBtn));
      card.append(drawerBtn);
      return;
    }

    if (state.query.layer === 'estimate') {
      const isFictionQa = state.mode === 'fiction' && view.marks.some((m) => m.kind === 'estimate');
      const headline = el('div', 'stat-headline');
      headline.append(
        el('strong', 'stat-figure', isFictionQa ? '10.0 m' : 'Withheld'),
        el('span', 'stat-unit', isFictionQa ? 'analytical QA' : 'unpromoted')
      );
      card.append(
        headline,
        el('h2', 'card-action', 'Production landing withheld'),
        el(
          'p',
          'card-caption',
          isFictionQa
            ? 'Illustrative free-fall geometry check (T = 0.50 s). Not empirical validation.'
            : 'No promoted calibrated impact model under current filters; utility origins are not substituted.'
        )
      );
      const drawerBtn = el('button', 'btn-disclosure', 'Impact and Rehearsal');
      drawerBtn.type = 'button';
      drawerBtn.dataset.focusId = 'card-impact-rehearsal';
      drawerBtn.setAttribute('aria-expanded', String(state.inspectOpen));
      drawerBtn.addEventListener('click', () => toggleInspect(true, 'rehearsal', drawerBtn));
      card.append(drawerBtn);
      return;
    }

    // Empty state (§7.1)
    if (!mark) {
      card.append(
        el('h2', 'card-action', 'No eligible rounds'),
        el('p', 'card-caption', 'No rounds matched this combination of filters.')
      );
      const clearBtn = el('button', 'btn-primary', 'Clear most restrictive filter');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', () => store.clearMostRestrictiveFilter());
      card.append(clearBtn);
      return;
    }

    // View A: The Decision (14/20 rounds, Clear West before entry, Watch round)
    const headline = el('div', 'stat-headline');
    headline.append(
      el('strong', 'stat-figure', `${mark.stat.hits}/${mark.stat.eligible}`),
      el('span', 'stat-unit', 'rounds')
    );

    const callText = view.call?.action ?? 'Clear West before entry';
    const metaText = `Setup origins (${mark.stat.series} matches)`;

    const watchBtn = el('button', 'btn-primary', 'Watch round');
    watchBtn.type = 'button';
    watchBtn.id = 'btn-watch-round';
    watchBtn.dataset.focusId = 'card-watch-round';
    watchBtn.addEventListener('click', async () => {
      await store.updateQuery({ layer: 'hold', phase: null, weapons: [defaultWeapon] });
      cursor.seek(12400);
      access.announce('Opened synced round replay at +12.4 seconds.');
    });

    const footerActions = el('div', 'card-subactions');
    const cmpBtn = el(
      'button',
      state.compareActive ? 'btn-subtle is-active' : 'btn-subtle',
      state.compareLatched ? 'Comparing R15' : 'Compare (Space)'
    );
    cmpBtn.type = 'button';
    cmpBtn.dataset.focusId = 'card-compare';
    cmpBtn.setAttribute('data-compare-trigger', 'true');
    cmpBtn.setAttribute('aria-pressed', String(state.compareActive));
    cmpBtn.addEventListener('click', () => compare.toggleLatch());

    const evBtn = el('button', 'btn-subtle', 'Evidence');
    evBtn.type = 'button';
    evBtn.dataset.focusId = 'card-evidence';
    evBtn.addEventListener('click', () => toggleInspect(true, 'evidence', evBtn));
    footerActions.append(cmpBtn, evBtn);

    card.append(
      headline,
      el('h2', 'card-action', callText),
      el('p', 'card-caption', metaText),
      watchBtn,
      footerActions
    );
  }

  function renderInspectDrawer(state) {
    const expired = state.error?.code === 'EXPIRED';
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
    const weapon = view.profiles.find((p) => p.id === (state.query.weapons[0] || defaultWeapon)) ?? view.profiles[0];

    if (state.inspectTab === 'evidence') {
      if (!mark) {
        body.append(el('p', 'drawer-note', 'No eligible rounds in current filter.'));
        const clearBtn = el('button', 'btn-primary', 'Clear most restrictive filter');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', () => store.clearMostRestrictiveFilter());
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

      // Supporting rounds list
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

      // Observable exceptions list
      body.append(el('h3', 'drawer-subhead', `Comparable exceptions (${mark.exceptions.length})`));
      if (mark.exceptions.length === 0) {
        body.append(el('p', 'drawer-note', 'No comparable exception round observed in this filter.'));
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

        // Hypothetical opponent budget slider (§5.1)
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

      // Carriers & between-round shifts
      body.append(el('h3', 'drawer-subhead', 'Opening carriers and shifts'));
      const carrierList = el('ul', 'compact-list');
      for (const c of weapon.carriers) {
        carrierList.append(el('li', null, `${c.player} (${c.agent}): ${c.n} barrier rounds`));
      }
      if (weapon.shifts.length > 0) {
        for (const s of weapon.shifts) {
          carrierList.append(el('li', null, `Shift (${s.kind}): ${s.from} to ${s.to} (${s.n}x)`));
        }
      }
      body.append(carrierList);

      // First contact summary
      body.append(el('h3', 'drawer-subhead', 'First recorded contact by window'));
      const fcList = el('ul', 'compact-list');
      for (const w of weapon.windows) {
        fcList.append(
          el(
            'li',
            null,
            `${w.bin}s: ${w.firstContact} first contacts, ${w.forward}/${w.observable} forward (${w.atRisk} at risk)`
          )
        );
      }
      fcList.append(el('li', null, `No recorded contact: ${weapon.neverContact} opening holder rounds`));
      body.append(fcList);
      return;
    }

    if (state.inspectTab === 'rehearsal') {
      // Self-scout toggle
      const selfWrap = el('div', 'control-group');
      const selfToggle = el(
        'button',
        state.selfScout ? 'btn-secondary is-active' : 'btn-secondary',
        state.selfScout ? 'Mode: Self-Scout (vary own habit)' : 'Mode: Opponent Prep (switch to Self-Scout)'
      );
      selfToggle.type = 'button';
      selfToggle.addEventListener('click', () => {
        store.setLocalUi({ selfScout: !state.selfScout }, 'rehearsal');
        store.refresh('self-scout');
      });
      selfWrap.append(selfToggle);
      body.append(selfWrap);

      // Rehearsal comp switcher
      const compWrap = el('div', 'control-group');
      const compLabel = el('label', 'control-label', 'Attack composition (utility constraint)');
      compLabel.htmlFor = 'select-rehearsal-comp';
      const compSelect = document.createElement('select');
      compSelect.id = 'select-rehearsal-comp';
      const comps = adapter.catalog?.comps ?? [];
      setOptions(compSelect, comps.map((c) => ({ value: c.id, label: c.label })), state.rehearsalCompId);
      compSelect.addEventListener('change', () => {
        store.setLocalUi({ rehearsalCompId: compSelect.value }, 'rehearsal');
        store.refresh('comp');
      });
      compWrap.append(compLabel, compSelect);
      body.append(compWrap);

      // Inspection corridor width (0-8m, §4.1)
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

      // Entry rehearsal lead slider (§6.1)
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
        void store.updateQuery({ leadMs: Number(leadInput.value) });
      });
      leadWrap.append(leadLabel, leadInput);
      body.append(leadWrap);

      // Side-by-side deterministic call output (§6.1)
      body.append(el('h3', 'drawer-subhead', 'Deterministic rule call'));
      const callMs = view.call?.ms != null ? `+${(view.call.ms / 1000).toFixed(1)} s` : 'n/a';
      body.append(
        el('p', 'drawer-callout', view.call?.action ?? 'No call in empty cohort'),
        el('p', 'drawer-note', `Rule: ${view.call?.rule ?? 'none'} | Drill time: ${callMs}`)
      );

      // Calibrated Impact vs Withheld (§4.3 & §6.2)
      body.append(
        el('h3', 'drawer-subhead', 'Calibrated impact and causal status'),
        el('p', 'drawer-note', 'Projectile landing calibration: Withheld in production (zero precision-certified landing classes; illustrative analytical QA is geometry check only).'),
        el('p', 'drawer-note', `Counter-utility win delta: Effect unknown (${view.call?.effect?.reasons?.join(', ') ?? 'insufficient support'}).`)
      );
      return;
    }

    if (state.inspectTab === 'veto') {
      body.append(
        el('h3', 'drawer-subhead', 'Bo3 and Bo5 map prep table'),
        el('p', 'drawer-note', 'User-selected pool only. Pin or remove maps to plan bans; Undo restores previous pool. No automatic veto rule.')
      );

      const table = el('table', 'data-table');
      const cap = document.createElement('caption');
      cap.textContent = 'Synthetic map pool statistics';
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
        const th = el('th', null, pinned ? `${row.map} (pin)` : row.map);
        th.scope = 'row';
        const gw = el('td', 'num', `${row.gameN}/${row.wins}`);
        const setup = el('td', 'num', `${row.setup.hits}/${row.setup.eligible}`);
        const pb = el('td', 'num', `${row.picks ?? 0}/${row.bans ?? 0}`);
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
        renderPrintBrief(dom.printBrief, store.state);
        window.print();
      });
      poolActions.append(restoreBtn, printActionBtn);
      body.append(poolActions);

      body.append(
        el('h3', 'drawer-subhead', 'Authorized local mode'),
        el('p', 'drawer-note', 'Public demo runs strictly on Seed 2627 synthetic fixtures. To analyze licensed local data, run the Halfstep loopback CLI on your own authorized starter checkout.')
      );
    }
  }

  function renderTimeline(state, cursorState) {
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
      return;
    }

    dom.playBtn.textContent = cursorState.playing ? 'Pause' : 'Play';
    dom.playBtn.setAttribute('aria-pressed', String(cursorState.playing));

    for (const btn of dom.speedBtns) {
      const sp = Number(btn.dataset.speedBtn);
      const active = sp === cursorState.speed;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    dom.skipGapsBtn.classList.toggle('is-active', cursorState.skipGaps);
    dom.skipGapsBtn.setAttribute('aria-pressed', String(cursorState.skipGaps));

    dom.scrubber.min = String(cursorState.startMs);
    dom.scrubber.max = String(cursorState.endMs);
    dom.scrubber.value = String(Math.round(cursorState.currentMs));
    dom.timeReadout.textContent = formatElapsedMs(cursorState.currentMs);

    const round = state.activeReplay?.round;
    dom.roundReadout.textContent = round
      ? `Round ${round.number} (${round.patch})`
      : 'No round';

    // Render barrier tick, progress fill, and explicit hollow gap spans on the visual track
    const span = Math.max(1, cursorState.endMs - cursorState.startMs);
    const pct = (ms) => Math.min(100, Math.max(0, ((ms - cursorState.startMs) / span) * 100));
    dom.scrubberVisual.replaceChildren();

    const fill = el('div', 'rail-fill');
    fill.style.width = `${pct(cursorState.currentMs)}%`;
    dom.scrubberVisual.append(fill);

    const barrierTick = el('div', 'rail-barrier');
    barrierTick.style.left = `${pct(0)}%`;
    barrierTick.title = '0:00 Barrier';
    dom.scrubberVisual.append(barrierTick);

    for (const g of cursorState.gapRanges) {
      const gapBar = el('div', 'rail-gap');
      const left = pct(g.startMs);
      const right = pct(g.endMs);
      gapBar.style.left = `${left}%`;
      gapBar.style.width = `${Math.max(1, right - left)}%`;
      gapBar.title = 'Telemetry gap';
      dom.scrubberVisual.append(gapBar);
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

  function bindEvents() {
    // Top layer switcher
    for (const btn of dom.layerBtns) {
      btn.addEventListener('click', async () => {
        await switchLayer(btn.dataset.layerBtn);
        if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
          access.announce(`Switched view to ${btn.textContent}.`);
        }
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

    dom.undoBtn.addEventListener('click', () => store.undo());
    dom.resetBtn.addEventListener('click', () => store.resetAll());
    dom.fClearBtn.addEventListener('click', () => store.resetAll());
    dom.fitBtn.addEventListener('click', () => {
      camera.fit();
      canvasApi.invalidateBase();
      if (!store.state.expired && store.state.error?.code !== 'EXPIRED') {
        access.announce('Map zoom reset to fit.');
      }
    });
    dom.printBtn.addEventListener('click', () => {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      renderPrintBrief(dom.printBrief, store.state);
      window.print();
    });

    // Timeline controls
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

    // Filter selects
    dom.fTeam.addEventListener('change', () => store.updateQuery({ team: dom.fTeam.value }));
    if (dom.fLeague) {
      dom.fLeague.addEventListener('change', () => {
        void store.updateQuery({ leagues: dom.fLeague.value ? [dom.fLeague.value] : [] });
      });
    }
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
  }

  function sync(state, cursorState) {
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    // Top bar states
    for (const btn of dom.layerBtns) {
      const active = !isExpired && btn.dataset.layerBtn === state.query.layer;
      btn.disabled = isExpired;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    dom.undoBtn.disabled = isExpired || state.undoStack.length === 0;
    dom.resetBtn.disabled = isExpired;
    dom.filtersBtn.disabled = isExpired;
    dom.inspectBtn.disabled = isExpired;
    dom.printBtn.disabled = isExpired;
    dom.filtersPanel.hidden = isExpired || !state.filtersOpen;
    dom.filtersBtn.setAttribute('aria-expanded', String(!isExpired && state.filtersOpen));

    const localScope = state.view?.scope ?? adapter.scope;
    dom.provenancePill.textContent =
      state.mode === 'fiction'
        ? 'Synthetic example'
        : state.error?.code === 'EXPIRED'
          ? 'Local expired'
          : localScope === 'partial'
            ? 'Local licensed (partial)'
            : 'Local licensed';

    if (state.notice) {
      dom.noticeBanner.hidden = false;
      dom.noticeBanner.textContent = state.notice;
    } else {
      dom.noticeBanner.hidden = true;
      dom.noticeBanner.textContent = '';
    }

    // Center compare chip
    if (state.compareActive) {
      const status = compare.getCompareStatus(state.compareReplay?.round, cursorState.currentMs);
      dom.compareBanner.hidden = false;
      dom.compareBanner.textContent = status.ended
        ? status.label
        : `Compare active (${status.label})`;
    } else {
      dom.compareBanner.hidden = true;
      dom.compareBanner.textContent = '';
    }

    populateFilterSelects(state);
    renderInspectorCard(state);
    renderInspectDrawer(state);
    renderTimeline(state, cursorState);
    renderPrintBrief(dom.printBrief, state);
  }

  bindEvents();

  return {
    sync,
    renderTimeline,
    toggleInspect,
    toggleFilters,
  };
}
