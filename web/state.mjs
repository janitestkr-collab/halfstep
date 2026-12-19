/**
 * Atomic workbench state, v2 UI state, revision/options race guard, and full purge manager (§2, §7).
 * - Single query, single selection, strict guard against stale async responses across
 *   (revision, viewSeq, replaySeq, digest, source, optionsKey).
 * - Full Undo / Reset history covering v1 + v2 UI state.
 * - Safe URL preset fragment in fiction mode only (canonical 'canal', never persists local state).
 * - Atomic purge() clears ALL v1+v2 state, focus, plan, veto, undo, and invokes cleanup handlers.
 */

import { normalizeQuery } from './adapters/fiction.mjs';
import {
  normalizeMapInput,
  isQueryCompatibleForDrill,
  checkDrillCompatibility,
  resolveScene,
  getMarkRoundRole,
  resolveEvidencePair,
  selectLayerMark,
} from './scene.mjs';

const VALID_LENSES = new Set(['atlas', 'weapon', 'replay', 'prep']);
const VALID_VETO_FORMATS = new Set(['bo3', 'bo5']);
const WEAPON_SUBVIEWS = new Set(['windows', 'threshold', 'carriers']);
const PREP_SUBVIEWS = new Set(['rehearse', 'veto']);
const VALID_UI_SUBVIEWS = new Set([
  'heatmap',
  'impact-qa',
  'windows',
  'threshold',
  'carriers',
  'playback',
  'drill-5v5',
  'rehearse',
  'veto',
]);

export function reconcileSubView(state, candidateSubView = state?.uiSubView) {
  const lens = state?.lens || 'atlas';
  const layer = state?.query?.layer;
  const effectiveLens = lens === 'atlas' && layer === 'hold' ? 'weapon' : lens;

  if (effectiveLens === 'atlas') {
    return layer === 'estimate' ? 'impact-qa' : 'heatmap';
  }
  if (effectiveLens === 'weapon') {
    return WEAPON_SUBVIEWS.has(candidateSubView) ? candidateSubView : 'windows';
  }
  if (effectiveLens === 'replay') {
    return candidateSubView === 'drill-5v5' && state?.mode === 'fiction' ? 'drill-5v5' : 'playback';
  }
  if (effectiveLens === 'prep') {
    return PREP_SUBVIEWS.has(candidateSubView) ? candidateSubView : 'rehearse';
  }
  return 'heatmap';
}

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

export const MAX_SETTIMEOUT_MS = 2147483647;

export function createPurgedQuery() {
  return {
    team: '',
    opponents: [],
    map: '',
    leagues: [],
    players: [],
    agents: [],
    comp: [],
    patches: [],
    sides: [],
    weapons: [],
    abilities: [],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'all',
    phase: null,
    layer: 'origin',
    cell: null,
    polygon: [],
    leadMs: 2000,
    model: null,
  };
}

/**
 * Chained expiry timer supporting delays > 2,147,483,647 ms (~24.8 days)
 * plus immediate re-check on visibilitychange / window focus.
 */
export function createExpiryMonitor({
  expiresAt,
  onExpire,
  nowFn = () => Date.now(),
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  maxDelayMs = MAX_SETTIMEOUT_MS,
} = {}) {
  const expiresAtMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt ?? '');
  let timerId = null;
  let fired = false;

  function stop() {
    if (timerId != null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function check() {
    stop();
    if (fired) return true;
    const remainingMs = expiresAtMs - nowFn();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
      fired = true;
      onExpire?.();
      return true;
    }
    const delay = Math.min(remainingMs, maxDelayMs);
    timerId = setTimeoutFn(() => {
      timerId = null;
      check();
    }, delay);
    return false;
  }

  function attach(win, doc) {
    const onVis = () => {
      if (!doc || doc.visibilityState === 'visible') check();
    };
    const onFocus = () => {
      check();
    };
    doc?.addEventListener?.('visibilitychange', onVis);
    win?.addEventListener?.('focus', onFocus);
    return () => {
      stop();
      doc?.removeEventListener?.('visibilitychange', onVis);
      win?.removeEventListener?.('focus', onFocus);
    };
  }

  return { check, stop, attach, isFired: () => fired };
}

function buildVetoOrderSlots(pool, format, preferredOrder = null) {
  const slotCount = format === 'bo5' ? 5 : 3;
  const available = new Set(pool);
  const result = [];
  const used = new Set();

  if (Array.isArray(preferredOrder)) {
    for (const id of preferredOrder) {
      if (result.length >= slotCount) break;
      if (id != null && available.has(id) && !used.has(id)) {
        result.push(id);
        used.add(id);
      }
    }
  }

  for (const id of pool) {
    if (result.length >= slotCount) break;
    if (!used.has(id)) {
      result.push(id);
      used.add(id);
    }
  }

  while (result.length < slotCount) {
    result.push(null);
  }
  return result;
}

export function createWorkbenchState(adapter) {
  const listeners = new Set();
  const purgeHandlers = new Set();
  let revision = 0;
  let viewSeq = 0;
  let replaySeq = 0;
  let activeAbort = null;
  let expired = false;

  const baseInitialQuery = () => (adapter.initialQuery ? normalizeQuery(adapter.initialQuery) : createInitialQuery());
  const defaultVetoPool = () => (
    adapter.mode === 'local' && Array.isArray(adapter.catalog?.maps) && adapter.catalog.maps.length > 0
      ? adapter.catalog.maps.map((m) => m.id)
      : ['quarry', 'foundry', 'canal']
  );
  const defaultSource = () => (
    adapter.mode === 'fiction' && typeof adapter.getDrillPair === 'function' ? 'drill' : 'evidence'
  );
  const initialPool = defaultVetoPool();

  const state = {
    mode: adapter.mode,
    revision: 0,
    expired: false,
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
    vetoPool: initialPool,
    vetoPinned: [initialPool[0]].filter(Boolean),
    skipGaps: false,
    observedOnly: false,
    undoStack: [],
    // Halfstep v2 UI-only state (never written into closed v1 query/query.layer)
    lens: 'atlas',
    uiSubView: 'heatmap',
    source: defaultSource(),
    drillVariant: 'a',
    focalId: null,
    selectedBeatKey: null,
    draftLeadMs: null,
    planTool: adapter.mode === 'fiction' ? 'flash-arc' : null,
    vetoFormat: 'bo3',
    vetoOrder: buildVetoOrderSlots(initialPool, 'bo3'),
    calibrationDemo: null,
  };

  function computeOptionsKey() {
    return [
      state.mode,
      state.selfScout ? '1' : '0',
      state.rehearsalCompId ?? '',
    ].join('|');
  }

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
      vetoFormat: state.vetoFormat,
      vetoOrder: [...state.vetoOrder],
      lens: state.lens,
      uiSubView: state.uiSubView,
      source: state.source,
      drillVariant: state.drillVariant,
      focalId: state.focalId,
      selectedBeatKey: state.selectedBeatKey,
      planTool: state.planTool,
      observedOnly: state.observedOnly,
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

  function isExpiredError(err) {
    return err?.envelope?.code === 'EXPIRED';
  }

  function isQueryDrillCompatible(q) {
    return (
      state.mode === 'fiction'
      && typeof adapter.getDrillPair === 'function'
      && !state.observedOnly
      && isQueryCompatibleForDrill(q).ok
    );
  }

  /**
   * Atomically purge ALL v1 + v2 state, focus, plan, veto, undo, and volatile adapter caches,
   * and invoke registered cleanup handlers (cursor lock, canvas/offscreen clear, print clear).
   */
  function purgeExpiredState(envelope) {
    const wasExpired = expired && state.error?.code === 'EXPIRED';
    expired = true;
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    ++revision;
    ++viewSeq;
    ++replaySeq;
    adapter.clearVolatileData?.();
    state.revision = revision;
    state.expired = true;
    state.loading = false;
    state.error = wasExpired
      ? state.error
      : (envelope ?? { v: 1, code: 'EXPIRED', revision, retryable: false });
    state.notice = null;
    state.query = createPurgedQuery();
    state.view = null;
    state.selectedMarkKey = null;
    state.selectedRoundKey = null;
    state.activeReplay = null;
    state.compareReplay = null;
    state.compareActive = false;
    state.compareLatched = false;
    state.corridorWidthM = 0;
    state.selfScout = false;
    state.rehearsalCompId = null;
    state.budgetSlider = 0;
    state.inspectOpen = false;
    state.inspectTab = 'evidence';
    state.filtersOpen = false;
    state.vetoPool = [];
    state.vetoPinned = [];
    state.vetoFormat = 'bo3';
    state.vetoOrder = [];
    state.skipGaps = false;
    state.observedOnly = false;
    state.undoStack = [];
    // Clear all v2 UI fields atomically
    state.lens = 'atlas';
    state.uiSubView = 'heatmap';
    state.source = 'evidence';
    state.drillVariant = 'a';
    state.focalId = null;
    state.selectedBeatKey = null;
    state.draftLeadMs = null;
    state.planTool = null;
    state.calibrationDemo = null;

    if (!wasExpired) {
      for (const handler of purgeHandlers) {
        handler(state.error);
      }
      emit('expired');
    }
  }

  if (adapter && typeof adapter === 'object' && Object.isExtensible(adapter)) {
    adapter.onExpired = (envelope) => {
      purgeExpiredState(envelope);
    };
  }

  function applyUiPatch(patch) {
    const next = { ...patch };
    if (next.lens !== undefined && !VALID_LENSES.has(next.lens)) {
      delete next.lens;
    }
    if (next.uiSubView !== undefined && !VALID_UI_SUBVIEWS.has(next.uiSubView)) {
      delete next.uiSubView;
    }
    if (next.vetoFormat !== undefined && !VALID_VETO_FORMATS.has(next.vetoFormat)) {
      delete next.vetoFormat;
    }
    if (next.observedOnly === true && (next.source ?? state.source) === 'drill') {
      next.source = 'evidence';
    }
    if (next.source === 'drill') {
      const candidateState = { ...state, ...next };
      if (!checkDrillCompatibility(candidateState, adapter).eligible) {
        next.source = 'evidence';
      }
    }
    Object.assign(state, next);
  }

  function handleCompareError(err) {
    if (isExpiredError(err)) {
      purgeExpiredState(err.envelope);
      throw err;
    }
    return null;
  }

  async function refresh(reason = 'query') {
    if (expired) return null;
    const myRev = ++revision;
    const myViewSeq = ++viewSeq;
    const myOptionsKey = computeOptionsKey();
    if (activeAbort) activeAbort.abort();
    activeAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const signal = activeAbort?.signal;

    // Never leave previous team/map feed, profiles, or replay lingering while loading a new team/map (§7)
    const prevQuery = state.view?.query;
    if (prevQuery && (prevQuery.team !== state.query.team || prevQuery.map !== state.query.map)) {
      state.view = null;
      state.activeReplay = null;
      state.compareReplay = null;
      state.selectedRoundKey = null;
      state.selectedBeatKey = null;
      state.focalId = null;
    }

    state.revision = myRev;
    state.loading = true;
    state.error = null;
    emit('loading');

    try {
      const view = await adapter.queryView(state.query, myRev, {
        selfScout: state.selfScout,
        rehearsalCompId: state.rehearsalCompId,
        signal,
      });

      // Strict stale/out-of-order guard across revision, viewSeq, and optionsKey (§7)
      if (expired || myRev !== revision || myViewSeq !== viewSeq || myOptionsKey !== computeOptionsKey()) {
        return null;
      }

      const nextMark = selectLayerMark(view, state.selectedMarkKey, state.query.layer);

      const primaryRef = nextMark?.evidence?.[0] ?? null;
      const exceptionRef = nextMark?.exceptions?.[0] ?? null;
      const currentRole = getMarkRoundRole(nextMark, state.selectedRoundKey);
      let targetRef = null;
      let partnerRef = null;

      if (currentRole === 'evidence') {
        targetRef = nextMark.evidence.find((e) => e.round === state.selectedRoundKey) ?? primaryRef;
        partnerRef = nextMark.exceptions.find((e) => e.round !== targetRef?.round) ?? null;
      } else if (currentRole === 'exception') {
        targetRef = nextMark.exceptions.find((e) => e.round === state.selectedRoundKey) ?? exceptionRef;
        partnerRef = nextMark.evidence.find((e) => e.round !== targetRef?.round) ?? null;
      } else if (primaryRef) {
        targetRef = primaryRef;
        partnerRef = nextMark.exceptions.find((e) => e.round !== primaryRef.round) ?? null;
      } else if (exceptionRef) {
        targetRef = exceptionRef;
        partnerRef = null;
      }

      if (targetRef) {
        const myReplaySeq = ++replaySeq;
        const expectedDigest = view.digest;

        state.view = view;
        state.loading = false;
        state.selectedMarkKey = nextMark?.key ?? null;

        const [mainRep, compRep] = await Promise.all([
          adapter.getReplay(targetRef, myRev, expectedDigest, { signal }),
          partnerRef
            ? adapter.getReplay(partnerRef, myRev, expectedDigest, { signal }).catch(handleCompareError)
            : Promise.resolve(null),
        ]);

        if (expired || myRev !== revision || myViewSeq !== viewSeq) return null;
        const replayStillCurrent = (
          myReplaySeq === replaySeq
          && expectedDigest === state.view?.digest
          && myOptionsKey === computeOptionsKey()
          && (!mainRep?.digest || mainRep.digest === expectedDigest)
        );
        if (replayStillCurrent) {
          const pair = resolveEvidencePair(nextMark, mainRep, compRep);
          state.selectedRoundKey = targetRef.round;
          state.activeReplay = mainRep;
          state.compareReplay = pair.hasPair ? compRep : null;
          if (!pair.hasPair && state.source !== 'drill') {
            state.compareActive = false;
            state.compareLatched = false;
          }
        }
      } else {
        state.view = view;
        state.loading = false;
        state.selectedMarkKey = nextMark?.key ?? null;
        ++replaySeq;
        state.selectedRoundKey = null;
        state.activeReplay = null;
        state.compareReplay = null;
        if (state.source !== 'drill') {
          state.compareActive = false;
          state.compareLatched = false;
        }
      }

      if (expired || myRev !== revision || myViewSeq !== viewSeq || myOptionsKey !== computeOptionsKey()) {
        return null;
      }
      syncFictionHash();
      emit(reason);
      return view;
    } catch (err) {
      if (isExpiredError(err)) {
        purgeExpiredState(err.envelope);
        return null;
      }
      if (expired || myRev !== revision || myViewSeq !== viewSeq || err?.name === 'AbortError') return null;
      const envelope = err?.envelope ?? { v: 1, code: 'INCOMPLETE', revision: myRev, retryable: true };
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
    registerPurgeHandler(fn) {
      purgeHandlers.add(fn);
      return () => purgeHandlers.delete(fn);
    },
    refresh,
    purge(envelope = null) {
      purgeExpiredState(envelope ?? { v: 1, code: 'EXPIRED', revision, retryable: false });
    },
    expireSession(envelope = null) {
      purgeExpiredState(envelope ?? { v: 1, code: 'EXPIRED', revision, retryable: false });
    },

    getScene() {
      return resolveScene(state, adapter);
    },

    async updateQuery(patch, { recordUndo = true, notice = null, uiPatch = null } = {}) {
      if (expired) return null;
      if (recordUndo) pushUndo();
      if (uiPatch) applyUiPatch(uiPatch);
      const prevTeam = state.query.team;
      const normalizedPatch = { ...patch };
      if (patch.map !== undefined) {
        const canonicalMap = normalizeMapInput(state.mode, patch.map);
        if (canonicalMap) normalizedPatch.map = canonicalMap;
      }
      const merged = { ...state.query, ...normalizedPatch };

      // Switching teams resets incompatible player/opponent/league filters with visible explanation (§3.2)
      if (normalizedPatch.team && normalizedPatch.team !== prevTeam) {
        merged.players = [];
        merged.opponents = [];
        merged.patches = [];
        if (normalizedPatch.leagues === undefined) {
          const teamMeta = adapter.catalog?.teams?.find((t) => t.id === normalizedPatch.team);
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
        state.notice = notice ?? `Switched squad to ${normalizedPatch.team}; unavailable roster/league filters cleared (Undo available).`;
      } else if (notice !== null) {
        state.notice = notice;
      } else {
        state.notice = null;
      }

      state.query = normalizeQuery(merged);
      state.uiSubView = reconcileSubView(state);
      if (state.source === 'drill' && !isQueryDrillCompatible(state.query)) {
        state.source = 'evidence';
      }
      return refresh('query');
    },

    async selectMark(markKey) {
      if (expired) return;
      const mark = state.view?.marks.find((m) => m.key === markKey);
      if (!mark) return;
      pushUndo();
      state.selectedMarkKey = mark.key;
      // Clicking evidence immediately switches from drill to evidence (§2)
      state.source = 'evidence';
      state.selectedBeatKey = null;

      const mySeq = ++replaySeq;
      const myViewSeq = viewSeq;
      const viewRev = state.view.revision;
      const expectedDigest = state.view.digest;
      const expectedOptionsKey = computeOptionsKey();
      const primaryRef = mark.evidence[0] ?? null;
      const exceptionRef = primaryRef
        ? (mark.exceptions.find((e) => e.round !== primaryRef.round) ?? null)
        : null;
      if (primaryRef) {
        try {
          const [mainRep, compRep] = await Promise.all([
            adapter.getReplay(primaryRef, viewRev, expectedDigest),
            exceptionRef
              ? adapter.getReplay(exceptionRef, viewRev, expectedDigest).catch(handleCompareError)
              : Promise.resolve(null),
          ]);
          const stillValid = (
            !expired
            && mySeq === replaySeq
            && myViewSeq === viewSeq
            && viewRev === state.view?.revision
            && expectedDigest === state.view?.digest
            && expectedOptionsKey === computeOptionsKey()
          );
          if (!stillValid) return;
          const pair = resolveEvidencePair(mark, mainRep, compRep);
          state.selectedRoundKey = primaryRef.round;
          state.activeReplay = mainRep;
          state.compareReplay = pair.hasPair ? compRep : null;
          if (!pair.hasPair) {
            state.compareActive = false;
            state.compareLatched = false;
          }
        } catch (err) {
          if (isExpiredError(err)) {
            purgeExpiredState(err.envelope);
            return;
          }
          if (expired) return;
          throw err;
        }
      }
      if (expired) return;
      emit('mark');
    },

    async selectRound(roundKey, { asCompare = false } = {}) {
      if (expired || !state.view) return;
      state.source = 'evidence';
      const mySeq = ++replaySeq;
      const myViewSeq = viewSeq;
      const viewRev = state.view.revision;
      const expectedDigest = state.view.digest;
      const expectedOptionsKey = computeOptionsKey();
      const mark = selectLayerMark(state.view, state.selectedMarkKey, state.query.layer);
      const pickedRole = getMarkRoundRole(mark, roundKey);
      const ref = { round: roundKey, subject: null, event: null, ms: 0, ordinal: 0 };

      let partnerRef = null;
      let needPartnerFetch = false;
      if (!asCompare) {
        const existingCompKey = state.compareReplay?.round?.key ?? null;
        const existingCompRole = getMarkRoundRole(mark, existingCompKey);
        const keepExistingCompare = Boolean(
          existingCompKey
          && existingCompKey !== roundKey
          && ((pickedRole === 'evidence' && existingCompRole === 'exception')
            || (pickedRole === 'exception' && existingCompRole === 'evidence'))
        );
        if (!keepExistingCompare) {
          needPartnerFetch = true;
          if (pickedRole === 'evidence') {
            partnerRef = mark?.exceptions?.find((e) => e.round !== roundKey) ?? null;
          } else if (pickedRole === 'exception') {
            partnerRef = mark?.evidence?.find((e) => e.round !== roundKey) ?? null;
          }
        }
      } else {
        const existingPrimaryKey = state.activeReplay?.round?.key ?? null;
        const existingPrimaryRole = getMarkRoundRole(mark, existingPrimaryKey);
        if (pickedRole === 'exception' && (existingPrimaryRole !== 'evidence' || existingPrimaryKey === roundKey)) {
          partnerRef = mark?.evidence?.find((e) => e.round !== roundKey) ?? null;
          needPartnerFetch = Boolean(partnerRef);
        }
      }

      let rep;
      let partnerRep = null;
      try {
        [rep, partnerRep] = await Promise.all([
          adapter.getReplay(ref, viewRev, expectedDigest),
          needPartnerFetch && partnerRef
            ? adapter.getReplay(partnerRef, viewRev, expectedDigest).catch(handleCompareError)
            : Promise.resolve(null),
        ]);
      } catch (err) {
        if (isExpiredError(err)) {
          purgeExpiredState(err.envelope);
          return;
        }
        if (expired) return;
        throw err;
      }
      const stillValid = (
        !expired
        && mySeq === replaySeq
        && myViewSeq === viewSeq
        && viewRev === state.view?.revision
        && expectedDigest === state.view?.digest
        && expectedOptionsKey === computeOptionsKey()
      );
      if (!stillValid) return;

      if (asCompare) {
        const nextPrimary = needPartnerFetch && partnerRep ? partnerRep : state.activeReplay;
        const pair = resolveEvidencePair(mark, nextPrimary, rep);
        if (pair.hasPair) {
          state.activeReplay = nextPrimary;
          state.selectedRoundKey = nextPrimary?.round?.key ?? state.selectedRoundKey;
          state.compareReplay = rep;
        } else {
          state.compareReplay = null;
          state.compareActive = false;
          state.compareLatched = false;
        }
      } else {
        state.selectedRoundKey = roundKey;
        state.activeReplay = rep;
        state.selectedBeatKey = null;
        const nextCompare = needPartnerFetch ? partnerRep : state.compareReplay;
        const pair = resolveEvidencePair(mark, rep, nextCompare);
        state.compareReplay = pair.hasPair ? nextCompare : null;
        if (!pair.hasPair) {
          state.compareActive = false;
          state.compareLatched = false;
        }
      }
      emit('round');
    },

    async undo() {
      if (expired) return;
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
      state.vetoFormat = prev.vetoFormat ?? 'bo3';
      state.vetoOrder = Array.isArray(prev.vetoOrder)
        ? prev.vetoOrder
        : buildVetoOrderSlots(state.vetoPool, state.vetoFormat);
      state.lens = prev.lens ?? 'atlas';
      state.uiSubView = reconcileSubView(state, prev.uiSubView ?? 'heatmap');
      state.source = prev.source ?? defaultSource();
      state.drillVariant = prev.drillVariant ?? 'a';
      state.focalId = prev.focalId ?? null;
      state.selectedBeatKey = prev.selectedBeatKey ?? null;
      state.planTool = prev.planTool ?? null;
      state.observedOnly = Boolean(prev.observedOnly);
      state.draftLeadMs = null;
      state.calibrationDemo = null;
      state.notice = 'Restored previous state.';
      await refresh('undo');
    },

    async resetAll() {
      if (expired) return;
      pushUndo();
      const pool = defaultVetoPool();
      state.query = baseInitialQuery();
      state.corridorWidthM = 4;
      state.selfScout = false;
      state.rehearsalCompId = 'comp-recon-flash';
      state.budgetSlider = 4700;
      state.compareActive = false;
      state.compareLatched = false;
      state.vetoPool = pool;
      state.vetoPinned = [pool[0]].filter(Boolean);
      state.vetoFormat = 'bo3';
      state.vetoOrder = buildVetoOrderSlots(pool, 'bo3');
      state.observedOnly = false;
      state.lens = 'atlas';
      state.uiSubView = 'heatmap';
      state.source = defaultSource();
      state.drillVariant = 'a';
      state.focalId = null;
      state.selectedBeatKey = null;
      state.draftLeadMs = null;
      state.planTool = adapter.mode === 'fiction' ? 'flash-arc' : null;
      state.calibrationDemo = null;
      state.inspectTab = 'evidence';
      state.skipGaps = false;
      state.notice = 'Filters and rehearsal reset.';
      await refresh('reset');
    },

    async clearMostRestrictiveFilter() {
      if (expired) return;
      const base = { ...state.query };
      const relaxations = [];
      if (base.bin && base.bin !== 'all') relaxations.push({ label: 'time window', patch: { bin: 'all' } });
      if (base.samePlayer) relaxations.push({ label: 'same-player', patch: { samePlayer: false } });
      if (base.players.length > 0) relaxations.push({ label: 'player', patch: { players: [] } });
      if (base.agents.length > 0) relaxations.push({ label: 'agent', patch: { agents: [] } });
      if (base.abilities.length > 0) relaxations.push({ label: 'ability', patch: { abilities: [] } });
      if (base.weapons.length > 0) relaxations.push({ label: 'weapon', patch: { weapons: [] } });
      if (base.sides.length > 0 && base.sides[0] !== 'defender') relaxations.push({ label: 'side', patch: { sides: ['defender'] } });
      if (base.patches.length > 0) relaxations.push({ label: 'patch', patch: { patches: [] } });
      if (base.opponents.length > 0) relaxations.push({ label: 'opponent', patch: { opponents: [] } });

      let chosen = null;
      for (const r of relaxations) {
        if (expired) return;
        const candidate = normalizeQuery({ ...base, ...r.patch });
        let probe = null;
        try {
          probe = await adapter.queryView(candidate, revision, {
            selfScout: state.selfScout,
            rehearsalCompId: state.rehearsalCompId,
          });
        } catch (err) {
          if (isExpiredError(err)) {
            purgeExpiredState(err.envelope);
            return;
          }
          probe = null;
        }
        if (expired) return;
        if (probe && selectLayerMark(probe, null, candidate.layer)) {
          chosen = { query: candidate, label: r.label };
          break;
        }
      }

      if (expired) return;
      if (chosen) {
        pushUndo();
        state.query = chosen.query;
        state.uiSubView = reconcileSubView(state);
        if (state.source === 'drill' && !isQueryDrillCompatible(state.query)) {
          state.source = 'evidence';
        }
        state.notice = `Cleared ${chosen.label} filter to restore eligible rounds.`;
        await refresh('clear-filter');
        return;
      }

      state.notice = 'No matching observations on this map and layer; use Reset to return to the default view.';
      emit('clear-filter');
    },

    setLocalUi(patch, reason = 'ui') {
      if (expired || !patch) return;
      applyUiPatch(patch);
      state.uiSubView = reconcileSubView(state);
      emit(reason);
    },

    setLens(nextLens) {
      if (expired || !VALID_LENSES.has(nextLens)) return;
      if (state.lens === nextLens) return;
      state.lens = nextLens;
      state.uiSubView = reconcileSubView(state);
      emit('lens');
    },

    setSource(nextSource) {
      if (expired) return;
      if (nextSource === 'drill') {
        const compat = checkDrillCompatibility({ ...state, source: 'drill' }, adapter);
        if (!compat.eligible) {
          state.source = 'evidence';
          emit('source');
          return;
        }
        state.source = 'drill';
      } else {
        state.source = 'evidence';
      }
      state.selectedBeatKey = null;
      emit('source');
    },

    setDrillVariant(variant) {
      if (expired || state.mode !== 'fiction') return;
      const normalized = variant === 'b' ? 'b' : 'a';
      if (state.drillVariant === normalized) return;
      state.drillVariant = normalized;
      state.selectedBeatKey = null;
      emit('drill');
    },

    async setSelfScout(enabled) {
      if (expired) return null;
      const nextVal = Boolean(enabled);
      if (state.selfScout === nextVal) return state.view;
      pushUndo();
      state.selfScout = nextVal;
      return refresh('self-scout');
    },

    async setRehearsalComp(compId) {
      if (expired) return null;
      if (state.rehearsalCompId === compId) return state.view;
      pushUndo();
      state.rehearsalCompId = compId;
      return refresh('rehearsal-comp');
    },

    setDraftLeadMs(ms) {
      if (expired) return;
      state.draftLeadMs = Number.isFinite(ms) ? Math.max(0, Math.min(6000, Math.trunc(Math.round(ms)))) : null;
      emit('plan-draft');
    },

    async commitLeadMs(ms) {
      if (expired || !Number.isFinite(ms)) return null;
      const clamped = Math.max(0, Math.min(6000, Math.trunc(Math.round(ms))));
      state.draftLeadMs = null;
      return this.updateQuery({ leadMs: clamped });
    },

    setPlanTool(tool) {
      if (expired) return;
      state.planTool = tool ?? null;
      emit('plan-tool');
    },

    setFocus(focalId, selectedBeatKey = state.selectedBeatKey) {
      if (expired) return;
      state.focalId = focalId ?? null;
      state.selectedBeatKey = selectedBeatKey ?? null;
      emit('focus');
    },

    setVetoFormat(format) {
      if (expired || !VALID_VETO_FORMATS.has(format)) return;
      pushUndo();
      state.vetoFormat = format;
      state.vetoOrder = buildVetoOrderSlots(state.vetoPool, format, state.vetoOrder);
      emit('veto');
    },

    setVetoOrder(nextOrder) {
      if (expired || !Array.isArray(nextOrder)) return;
      pushUndo();
      const slotCount = state.vetoFormat === 'bo5' ? 5 : 3;
      const available = new Set(state.vetoPool);
      const seen = new Set();
      const cleaned = [];
      for (let i = 0; i < slotCount; i += 1) {
        const val = nextOrder[i] ?? null;
        if (val != null && available.has(val) && !seen.has(val)) {
          cleaned.push(val);
          seen.add(val);
        } else {
          cleaned.push(null);
        }
      }
      state.vetoOrder = cleaned;
      emit('veto');
    },

    toggleVetoPin(mapId) {
      if (expired) return;
      pushUndo();
      if (state.vetoPinned.includes(mapId)) {
        state.vetoPinned = state.vetoPinned.filter((id) => id !== mapId);
      } else {
        state.vetoPinned = [...state.vetoPinned, mapId];
      }
      emit('veto');
    },

    removeVetoMap(mapId) {
      if (expired) return;
      pushUndo();
      state.vetoPool = state.vetoPool.filter((id) => id !== mapId);
      state.vetoPinned = state.vetoPinned.filter((id) => id !== mapId);
      state.vetoOrder = buildVetoOrderSlots(state.vetoPool, state.vetoFormat, state.vetoOrder);
      emit('veto');
    },

    restoreVetoPool() {
      if (expired) return;
      pushUndo();
      const pool = defaultVetoPool();
      state.vetoPool = pool;
      state.vetoPinned = [pool[0]].filter(Boolean);
      state.vetoOrder = buildVetoOrderSlots(pool, state.vetoFormat);
      emit('veto');
    },

    getSelectedMark() {
      return selectLayerMark(state.view, state.selectedMarkKey, state.query.layer);
    },
  };
}
