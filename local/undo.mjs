// Typed reversible event journal with ambiguous-inverse quarantine (§3.1, §12.2).

/**
 * Detect whether a GRID event type/action is an inverse (`!`) event and derive its base type.
 * Examples:
 * - `player-!used-ability` -> baseType `player-used-ability`
 * - `series-!started-game` -> baseType `series-started-game`
 * - `game-!started-round` -> baseType `game-started-round`
 * - `player-!pickedUp-item` -> baseType `player-pickedUp-item`
 * - `player-!dropped-item` -> baseType `player-dropped-item`
 * - `player-!killed-player` -> baseType `player-killed-player`
 *
 * @param {{ type?: string, action?: string }} ev
 * @returns {{ isInverse: boolean, baseType: string, baseAction: string }}
 */
export function parseInverseEvent(ev) {
  const type = String(ev?.type ?? '');
  const action = String(ev?.action ?? '');
  const bangInType = type.includes('-!');
  const bangInAction = action.startsWith('!');
  if (!bangInType && !bangInAction) {
    return { isInverse: false, baseType: type, baseAction: action };
  }
  const baseType = bangInType ? type.replace('-!', '-') : type;
  const baseAction = bangInAction ? action.slice(1) : action;
  return { isInverse: true, baseType, baseAction };
}

const STRUCTURAL_START_TYPES = new Set([
  'series-started-game',
  'game-started-round',
  'round-started-freezetime',
  'team-won-round',
  'game-ended-round'
]);

/**
 * Session-scoped reversible event journal.
 * Keyed by (scope, correlationId, baseType, actorId, targetId) with occurrence ordinal.
 */
export class UndoJournal {
  constructor() {
    /** @type {Array<{
     *   entryId: number,
     *   scopeKey: string,
     *   correlationId: string,
     *   baseType: string,
     *   actorId: string,
     *   targetId: string,
     *   ordinal: number,
     *   factId: string | null,
     *   payload: any,
     *   reversed: boolean,
     *   reversedByOrdinal: number | null
     * }>} */
    this.entries = [];
    this.nextEntryId = 1;
    /** @type {Array<{ ordinal: number, snapshot: any }>} */
    this.checkpoints = [];
    /** @type {Array<{ ordinal: number, baseType: string, scopeKey: string, correlationId: string, reason: string, candidateCount: number }>} */
    this.anomalies = [];
    /** @type {Set<string>} */
    this.quarantinedScopes = new Set();
    /** @type {boolean} */
    this.suppressedUntilSnapshot = false;
  }

  /**
   * Reset all journal state on a new `grid-started-feed` session boundary.
   */
  reset() {
    this.entries = [];
    this.nextEntryId = 1;
    this.checkpoints = [];
    this.anomalies = [];
    this.quarantinedScopes.clear();
    this.suppressedUntilSnapshot = false;
  }

  /**
   * Save a checkpoint on a reliable full-state snapshot; lifts transient suppression.
   * @param {number} ordinal
   * @param {any} snapshot
   */
  recordCheckpoint(ordinal, snapshot) {
    this.checkpoints.push({ ordinal, snapshot });
    if (this.checkpoints.length > 8) {
      this.checkpoints.shift();
    }
    this.suppressedUntilSnapshot = false;
  }

  /**
   * Return the most recent checkpoint at or before a given ordinal.
   * @param {number} ordinal
   */
  latestCheckpointBefore(ordinal) {
    for (let i = this.checkpoints.length - 1; i >= 0; i--) {
      if (this.checkpoints[i].ordinal <= ordinal) return this.checkpoints[i];
    }
    return null;
  }

  /**
   * Record a forward reversible action in the journal.
   * @param {{
   *   scopeKey: string,
   *   correlationId: string,
   *   baseType: string,
   *   actorId: string,
   *   targetId: string,
   *   ordinal: number,
   *   factId?: string | null,
   *   payload?: any
   * }} rec
   */
  recordForward(rec) {
    const entry = {
      entryId: this.nextEntryId++,
      scopeKey: String(rec.scopeKey ?? ''),
      correlationId: String(rec.correlationId ?? ''),
      baseType: String(rec.baseType ?? ''),
      actorId: String(rec.actorId ?? ''),
      targetId: String(rec.targetId ?? ''),
      ordinal: rec.ordinal,
      factId: rec.factId ?? null,
      payload: rec.payload ?? null,
      reversed: false,
      reversedByOrdinal: null
    };
    this.entries.push(entry);
    return entry;
  }

  /**
   * Resolve an incoming inverse (`!`) event against unreversed journal entries.
   *
   * Rules (§3.1):
   * - Match by (scopeKey, correlationId, baseType, actorId, targetId).
   * - If exactly 1 unreversed candidate exists => unique inverse, mark reversed and return it.
   * - If >1 unreversed candidates share the same (scopeKey, correlationId, baseType, actorId, targetId)
   *   => ambiguous inverse! Do NOT pick an arbitrary nearest match. Suppress affected scope through
   *   the next reliable snapshot and quarantine `scopeKey`.
   * - For structural starts (`series-!started-game`, `game-!started-round`, etc.) whose inverse may
   *   carry a different correlationId, fall back to unique (scopeKey, baseType, targetId) match.
   *
   * @param {{
   *   scopeKey: string,
   *   correlationId: string,
   *   baseType: string,
   *   actorId: string,
   *   targetId: string,
   *   ordinal: number
   * }} inv
   * @returns {{
   *   status: 'reversed' | 'ambiguous' | 'orphan',
   *   entry: any | null,
   *   candidateCount: number,
   *   reason: string | null
   * }}
   */
  applyInverse(inv) {
    const scopeKey = String(inv.scopeKey ?? '');
    const correlationId = String(inv.correlationId ?? '');
    const baseType = String(inv.baseType ?? '');
    const actorId = String(inv.actorId ?? '');
    const targetId = String(inv.targetId ?? '');

    let candidates = this.entries.filter(
      (e) =>
        !e.reversed &&
        e.scopeKey === scopeKey &&
        e.correlationId === correlationId &&
        e.baseType === baseType &&
        e.actorId === actorId &&
        e.targetId === targetId
    );

    if (candidates.length === 0 && STRUCTURAL_START_TYPES.has(baseType)) {
      candidates = this.entries.filter(
        (e) =>
          !e.reversed &&
          e.scopeKey === scopeKey &&
          e.baseType === baseType &&
          e.targetId === targetId
      );
    }

    if (candidates.length === 1) {
      const target = candidates[0];
      target.reversed = true;
      target.reversedByOrdinal = inv.ordinal;
      return { status: 'reversed', entry: target, candidateCount: 1, reason: null };
    }

    if (candidates.length > 1) {
      this.quarantinedScopes.add(scopeKey);
      this.suppressedUntilSnapshot = true;
      this.anomalies.push({
        ordinal: inv.ordinal,
        baseType,
        scopeKey,
        correlationId,
        reason: 'ambiguous_inverse',
        candidateCount: candidates.length
      });
      return {
        status: 'ambiguous',
        entry: null,
        candidateCount: candidates.length,
        reason: 'ambiguous_inverse'
      };
    }

    // No matching forward entry: flag anomaly without fabricating a reversal
    this.anomalies.push({
      ordinal: inv.ordinal,
      baseType,
      scopeKey,
      correlationId,
      reason: 'orphan_inverse',
      candidateCount: 0
    });
    return {
      status: 'orphan',
      entry: null,
      candidateCount: 0,
      reason: 'orphan_inverse'
    };
  }

  /**
   * Check whether a scope has been quarantined due to ambiguous inverse resolution.
   * @param {string} scopeKey
   * @returns {boolean}
   */
  isScopeQuarantined(scopeKey) {
    return this.quarantinedScopes.has(String(scopeKey ?? ''));
  }
}
