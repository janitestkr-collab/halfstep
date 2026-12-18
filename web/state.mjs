/**
 * Atomic workbench state and revision manager (§7.1).
 * - Single query, single selection, revision guard against stale async responses.
 * - Full Undo / Reset history.
 * - Safe URL preset fragment in fiction mode only (never persists local state in URLs).
 */

import { normalizeQuery } from './adapters/fiction.mjs';

export function createInitialQuery() {
  return normalizeQuery({
    team: 'northline',
    opponents: [],
    map: 'quarry',
    leagues: ['circuit-alpha'],
    players: [],
    agents: [],
    comp: [],
    patches: [],
    sides: ['defender'],
    weapons: [],
    abilities: ['wire-anchor'],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'all',
    phase: 'prep',
    layer: 'origin',
    cell: [2, 5],
    polygon: [],
    leadMs: 2000,
    model: null,
  });
}

export function createWorkbenchState(adapter) {
  const listeners = new Set();
  let revision = 0;
  let replaySeq = 0;
  let activeAbort = null;

  const baseInitialQuery = () => (adapter.initialQuery ? normalizeQuery(adapter.initialQuery) : createInitialQuery());
  const defaultVetoPool = () => (
    adapter.mode === 'local' && Array.isArray(adapter.catalog?.maps) && adapter.catalog.maps.length > 0
      ? adapter.catalog.maps.map((m) => m.id)
      : ['quarry', 'foundry', 'canal']
  );

  const state = {
    mode: adapter.mode,
    revision: 0,
    loading: false,
    error: null,
    notice: null,
    query: baseInitialQuery(),
    view: null,
    selectedMarkKey: null,
    selectedRoundKey: null,
    activeReplay: null,
    compareReplay: null,
    compareActive: false,
    compareLatched: false,
    corridorWidthM: 4,
    selfScout: false,
    rehearsalCompId: 'comp-recon-flash',
    budgetSlider: 4700,
    inspectOpen: false,
    inspectTab: 'evidence',
    filtersOpen: false,
    vetoPool: defaultVetoPool(),
    vetoPinned: [defaultVetoPool()[0]].filter(Boolean),
    skipGaps: false,
    observedOnly: false,
    undoStack: [],
  };

  function emit(reason = 'update') {
    for (const fn of listeners) {
      fn(state, reason);
    }
  }

  function snapshotForUndo() {
    return {
      query: structuredClone(state.query),
      selectedMarkKey: state.selectedMarkKey,
      selectedRoundKey: state.selectedRoundKey,
      corridorWidthM: state.corridorWidthM,
      selfScout: state.selfScout,
      rehearsalCompId: state.rehearsalCompId,
      vetoPool: [...state.vetoPool],
      vetoPinned: [...state.vetoPinned],
    };
  }

  function pushUndo() {
    state.undoStack.push(snapshotForUndo());
    if (state.undoStack.length > 30) state.undoStack.shift();
  }

  function syncFictionHash() {
    if (state.mode !== 'fiction' || typeof window === 'undefined') return;
    const params = new URLSearchParams();
    params.set('layer', state.query.layer);
    params.set('map', state.query.map);
    params.set('team', state.query.team);
    if (state.selfScout) params.set('self', '1');
    const nextHash = `#${params.toString()}`;
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }

  function purgeExpiredState(envelope) {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    ++replaySeq;
    adapter.clearVolatileData?.();
    state.loading = false;
    state.error = envelope ?? { v: 1, code: 'EXPIRED', revision, retryable: false };
    state.notice = null;
    state.view = null;
    state.selectedMarkKey = null;
    state.selectedRoundKey = null;
    state.activeReplay = null;
    state.compareReplay = null;
    state.compareActive = false;
    state.compareLatched = false;
    state.inspectOpen = false;
    state.filtersOpen = false;
    state.undoStack = [];
    emit('expired');
  }

  function matchesPreferredLayer(mark, layer) {
    if (!mark) return false;
    if (layer === 'hold') {
      return mark.kind === 'forward' || mark.kind === 'deep' || mark.kind === 'mixed' || mark.kind === 'pixel';
    }
    if (layer === 'contact') return mark.kind === 'contact';
    if (layer === 'estimate') return mark.kind === 'estimate' || mark.kind === 'impact';
    return mark.kind === 'origin' || mark.kind === 'fan';
  }

  async function refresh(reason = 'query') {
    const myRev = ++revision;
    if (activeAbort) activeAbort.abort();
    activeAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;

    state.revision = myRev;
    state.loading = true;
    state.error = null;
    emit('loading');

    try {
      const view = await adapter.queryView(state.query, myRev, {
        selfScout: state.selfScout,
        rehearsalCompId: state.rehearsalCompId,
        signal: activeAbort?.signal,
      });

      // Revision guard: discard stale out-of-order responses (§7.1)
      if (myRev !== revision) return null;

      state.view = view;
      state.loading = false;

      // Pick appropriate mark for current layer
      const existingMark = view.marks.find(
        (m) => m.key === state.selectedMarkKey && matchesPreferredLayer(m, state.query.layer)
      );
      const nextMark = existingMark
        ?? view.marks.find((m) => matchesPreferredLayer(m, state.query.layer))
        ?? view.marks[0]
        ?? null;

      state.selectedMarkKey = nextMark?.key ?? null;

      // Auto-load primary supporting round and paired exception round
      const primaryRef = nextMark?.evidence?.[0] ?? null;
      const exceptionRef = nextMark?.exceptions?.[0] ?? null;

      if (primaryRef) {
        const myReplaySeq = ++replaySeq;
        const currentStillValid = state.selectedRoundKey && (
          nextMark.evidence.some((e) => e.round === state.selectedRoundKey)
          || nextMark.exceptions.some((e) => e.round === state.selectedRoundKey)
        );
        const targetRef = currentStillValid
          ? (nextMark.evidence.find((e) => e.round === state.selectedRoundKey)
            ?? nextMark.exceptions.find((e) => e.round === state.selectedRoundKey))
          : primaryRef;

        const [mainRep, compRep] = await Promise.all([
          adapter.getReplay(targetRef, myRev, view.digest, { signal: activeAbort?.signal }),
          exceptionRef
            ? adapter.getReplay(exceptionRef, myRev, view.digest, { signal: activeAbort?.signal }).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (myRev !== revision) return null;
        // Guard against a manual selectRound/selectMark completing while auto-replay was in flight (P1-12)
        if (myReplaySeq === replaySeq) {
          state.selectedRoundKey = targetRef.round;
          state.activeReplay = mainRep;
          state.compareReplay = compRep;
        }
      } else {
        ++replaySeq;
        state.selectedRoundKey = null;
        state.activeReplay = null;
        state.compareReplay = null;
      }

      syncFictionHash();
      emit(reason);
      return view;
    } catch (err) {
      if (myRev !== revision || err?.name === 'AbortError') return null;
      const envelope = err?.envelope ?? { v: 1, code: 'INCOMPLETE', revision: myRev, retryable: true };
      if (envelope.code === 'EXPIRED') {
        purgeExpiredState(envelope);
        return null;
      }
      state.loading = false;
      state.error = envelope;
      emit('error');
      return null;
    }
  }

  return {
    state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    refresh,
    expireSession(envelope = null) {
      purgeExpiredState(envelope ?? { v: 1, code: 'EXPIRED', revision, retryable: false });
    },

    async updateQuery(patch, { recordUndo = true, notice = null } = {}) {
      if (recordUndo) pushUndo();
      const prevTeam = state.query.team;
      const merged = { ...state.query, ...patch };

      // Switching teams resets incompatible player/opponent/league filters with visible explanation (§3.2)
      if (patch.team && patch.team !== prevTeam) {
        merged.players = [];
        merged.opponents = [];
        merged.patches = [];
        if (patch.leagues === undefined) {
          const teamMeta = adapter.catalog?.teams?.find((t) => t.id === patch.team);
          const validLeagues = Array.isArray(teamMeta?.leagues)
            ? teamMeta.leagues
            : teamMeta?.league
              ? [teamMeta.league]
              : [];
          if (validLeagues.length > 0) {
            const retained = (merged.leagues ?? []).filter((l) => validLeagues.includes(l));
            merged.leagues = retained.length > 0 ? retained : validLeagues.slice(0, 1);
          } else {
            merged.leagues = [];
          }
        }
        state.notice = notice ?? `Switched squad to ${patch.team}; unavailable roster/league filters cleared (Undo available).`;
      } else if (notice !== null) {
        state.notice = notice;
      } else {
        state.notice = null;
      }

      state.query = normalizeQuery(merged);
      return refresh('query');
    },

    async selectMark(markKey) {
      const mark = state.view?.marks.find((m) => m.key === markKey);
      if (!mark) return;
      pushUndo();
      state.selectedMarkKey = mark.key;
      const mySeq = ++replaySeq;
      const viewRev = state.view.revision;
      const primaryRef = mark.evidence[0] ?? null;
      const exceptionRef = mark.exceptions[0] ?? null;
      if (primaryRef) {
        try {
          const [mainRep, compRep] = await Promise.all([
            adapter.getReplay(primaryRef, viewRev, state.view.digest),
            exceptionRef ? adapter.getReplay(exceptionRef, viewRev, state.view.digest).catch(() => null) : Promise.resolve(null),
          ]);
          if (mySeq !== replaySeq || viewRev !== state.view?.revision) return;
          state.selectedRoundKey = primaryRef.round;
          state.activeReplay = mainRep;
          state.compareReplay = compRep;
        } catch (err) {
          if (err?.envelope?.code === 'EXPIRED') {
            purgeExpiredState(err.envelope);
            return;
          }
          throw err;
        }
      }
      emit('mark');
    },

    async selectRound(roundKey, { asCompare = false } = {}) {
      if (!state.view) return;
      const mySeq = ++replaySeq;
      const viewRev = state.view.revision;
      const ref = { round: roundKey, subject: null, event: null, ms: 0, ordinal: 0 };
      let rep;
      try {
        rep = await adapter.getReplay(ref, viewRev, state.view.digest);
      } catch (err) {
        if (err?.envelope?.code === 'EXPIRED') {
          purgeExpiredState(err.envelope);
          return;
        }
        throw err;
      }
      if (mySeq !== replaySeq || viewRev !== state.view?.revision) return;
      if (asCompare) {
        state.compareReplay = rep;
      } else {
        state.selectedRoundKey = roundKey;
        state.activeReplay = rep;
      }
      emit('round');
    },

    async undo() {
      const prev = state.undoStack.pop();
      if (!prev) return;
      state.query = prev.query;
      state.selectedMarkKey = prev.selectedMarkKey;
      state.selectedRoundKey = prev.selectedRoundKey;
      state.corridorWidthM = prev.corridorWidthM;
      state.selfScout = prev.selfScout;
      state.rehearsalCompId = prev.rehearsalCompId;
      state.vetoPool = prev.vetoPool;
      state.vetoPinned = prev.vetoPinned;
      state.notice = 'Restored previous state.';
      await refresh('undo');
    },

    async resetAll() {
      pushUndo();
      state.query = baseInitialQuery();
      state.corridorWidthM = 4;
      state.selfScout = false;
      state.rehearsalCompId = 'comp-recon-flash';
      state.budgetSlider = 4700;
      state.compareActive = false;
      state.compareLatched = false;
      state.vetoPool = defaultVetoPool();
      state.vetoPinned = [state.vetoPool[0]].filter(Boolean);
      state.notice = 'Filters and rehearsal reset.';
      await refresh('reset');
    },

    async clearMostRestrictiveFilter() {
      pushUndo();
      const base = { ...state.query };
      const relaxations = [];
      if (base.samePlayer) relaxations.push({ label: 'same-player', patch: { samePlayer: false } });
      if (base.players.length > 0) relaxations.push({ label: 'player', patch: { players: [] } });
      if (base.agents.length > 0) relaxations.push({ label: 'agent', patch: { agents: [] } });
      if (base.weapons.length > 0) relaxations.push({ label: 'weapon', patch: { weapons: [] } });
      if (base.sides.length > 0 && base.sides[0] !== 'defender') relaxations.push({ label: 'side', patch: { sides: ['defender'] } });
      if (base.patches.length > 0) relaxations.push({ label: 'patch', patch: { patches: [] } });
      if (base.opponents.length > 0) relaxations.push({ label: 'opponent', patch: { opponents: [] } });

      let chosen = null;
      for (const r of relaxations) {
        const candidate = normalizeQuery({ ...base, ...r.patch });
        const probe = await adapter.queryView(candidate, revision, {
          selfScout: state.selfScout,
          rehearsalCompId: state.rehearsalCompId,
        }).catch(() => null);
        if (probe && probe.marks.length > 0) {
          chosen = { query: candidate, label: r.label };
          break;
        }
      }

      state.query = chosen ? chosen.query : baseInitialQuery();
      state.notice = chosen
        ? `Cleared ${chosen.label} filter to restore eligible rounds.`
        : 'Reset filters to restore eligible rounds.';
      await refresh('clear-filter');
    },

    setLocalUi(patch, reason = 'ui') {
      Object.assign(state, patch);
      emit(reason);
    },

    toggleVetoPin(mapId) {
      pushUndo();
      if (state.vetoPinned.includes(mapId)) {
        state.vetoPinned = state.vetoPinned.filter((id) => id !== mapId);
      } else {
        state.vetoPinned = [...state.vetoPinned, mapId];
      }
      emit('veto');
    },

    removeVetoMap(mapId) {
      pushUndo();
      state.vetoPool = state.vetoPool.filter((id) => id !== mapId);
      state.vetoPinned = state.vetoPinned.filter((id) => id !== mapId);
      emit('veto');
    },

    restoreVetoPool() {
      pushUndo();
      state.vetoPool = defaultVetoPool();
      state.vetoPinned = [state.vetoPool[0]].filter(Boolean);
      emit('veto');
    },

    getSelectedMark() {
      return state.view?.marks.find((m) => m.key === state.selectedMarkKey) ?? state.view?.marks[0] ?? null;
    },
  };
}
