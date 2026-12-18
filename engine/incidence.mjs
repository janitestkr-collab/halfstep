// Canonical grid incidence, distinct-round bitsets, polygon override, cosmetic KDE,
// supporting/exception pairing, and empirical movement footprint (§2.2, §7.1, §7.2).

import { cmToMm, compareCodeUnits } from '../contracts/canonical.mjs';

export const DEFAULT_CELL_SIZE_CM = 800; // 8 m square (§2.2, §7.1)
export const FOOTPRINT_BIN_SIZE_CM = 200; // 2 m bin (§7.2)
export const FOOTPRINT_MIN_ROUNDS = 3; // threshold at 3 distinct rounds (§7.2)

/**
 * Map a world coordinate (cm) to its canonical integer grid cell [cx, cy].
 * Grid starts at `bounds.min`, half-open [min + c*cellSize, min + (c+1)*cellSize),
 * closing the final boundary at `bounds.max` (§2.2, §7.1).
 * Returns null if outside bounds or non-finite.
 *
 * @param {{ x: number, y: number }} xyCm
 * @param {{ min: { x: number, y: number }, max: { x: number, y: number } }} bounds
 * @param {number} [cellSizeCm=800]
 * @returns {[number, number] | null}
 */
export function pointToCell(xyCm, bounds, cellSizeCm = DEFAULT_CELL_SIZE_CM) {
  if (!xyCm || !bounds?.min || !bounds?.max) return null;
  const { x, y } = xyCm;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < bounds.min.x || x > bounds.max.x || y < bounds.min.y || y > bounds.max.y) return null;

  const maxCx = Math.max(0, Math.ceil((bounds.max.x - bounds.min.x) / cellSizeCm) - 1);
  const maxCy = Math.max(0, Math.ceil((bounds.max.y - bounds.min.y) / cellSizeCm) - 1);

  let cx = Math.floor((x - bounds.min.x) / cellSizeCm);
  let cy = Math.floor((y - bounds.min.y) / cellSizeCm);
  // Close the exact max boundary onto the last cell
  if (x === bounds.max.x && cx > maxCx) cx = maxCx;
  if (y === bounds.max.y && cy > maxCy) cy = maxCy;

  return [cx, cy];
}

/**
 * Return the world-space cm rectangle and center of a canonical cell [cx, cy].
 * @param {[number, number]} cell
 * @param {{ min: { x: number, y: number }, max: { x: number, y: number } }} bounds
 * @param {number} [cellSizeCm=800]
 */
export function cellBoundsCm(cell, bounds, cellSizeCm = DEFAULT_CELL_SIZE_CM) {
  const [cx, cy] = cell;
  const x0 = bounds.min.x + cx * cellSizeCm;
  const y0 = bounds.min.y + cy * cellSizeCm;
  const x1 = x0 + cellSizeCm;
  const y1 = y0 + cellSizeCm;
  return {
    x0,
    y0,
    x1,
    y1,
    center: { x: x0 + cellSizeCm / 2, y: y0 + cellSizeCm / 2 }
  };
}

/**
 * Ray-casting point-in-polygon test in 2D. Points on an edge are treated as inside.
 * @param {{ x: number, y: number }} pt
 * @param {Array<[number, number]>} polygon - vertices in same units as `pt`
 * @returns {boolean}
 */
export function pointInPolygon(pt, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  const px = pt.x;
  const py = pt.y;
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];

    // Check exact edge colinearity
    const cross = (px - xi) * (yj - yi) - (py - yi) * (xj - xi);
    if (
      Math.abs(cross) < 1e-9 &&
      px >= Math.min(xi, xj) - 1e-9 &&
      px <= Math.max(xi, xj) + 1e-9 &&
      py >= Math.min(yi, yj) - 1e-9 &&
      py <= Math.max(yi, yj) + 1e-9
    ) {
      return true;
    }

    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Compute cell incidence across eligible rounds with strictly ONE bit/hit per distinct round per cell (§2.2, §7.1).
 * A round may hit multiple distinct cells, never double-counted in the same cell.
 * Nonempty `polygonMm` overrides cells (evaluated in cm = mm / 10).
 *
 * @param {{
 *   eligibleRounds: Array<{
 *     key: string,
 *     seriesId: string,
 *     gameId: string,
 *     patch?: string,
 *     scheduledStart?: string,
 *     teamLoadout?: number | null,
 *     winnerTeamId?: string | null,
 *     focalTeamId?: string,
 *     bounds: { min: { x: number, y: number }, max: { x: number, y: number } },
 *     qualifyingCasts: Array<{
 *       eventId: string,
 *       actorId: string,
 *       ability: string,
 *       tMs: number,
 *       ordinal: number,
 *       xyCm: { x: number, y: number } | null,
 *       eligibleSpatial: boolean
 *     }>
 *   }>,
 *   cellSizeCm?: number,
 *   polygonMm?: Array<[number, number]>
 * }} params
 */
export function computeCellIncidence(params) {
  const { eligibleRounds } = params;
  const cellSizeCm = params.cellSizeCm ?? DEFAULT_CELL_SIZE_CM;
  const polygonCm =
    Array.isArray(params.polygonMm) && params.polygonMm.length >= 3
      ? params.polygonMm.map(([x, y]) => [x / 10, y / 10])
      : null;

  const eligibleCount = eligibleRounds.length;
  const trackedRoundKeys = new Set();
  const cellMap = new Map(); // cellKey -> { cell, bounds, roundHits: Map<roundKey, bestCast>, series: Set, games: Set, wins: number }
  const roundToBestCastOutside = new Map();

  for (const round of eligibleRounds) {
    let roundHasTrackedOk = false;
    const hitCellsInRound = new Map(); // cellKey -> best cast closest to center

    for (const c of round.qualifyingCasts) {
      if (!c.eligibleSpatial || !c.xyCm) continue;
      roundHasTrackedOk = true;

      if (polygonCm) {
        if (!pointInPolygon(c.xyCm, polygonCm)) continue;
        const cKey = 'poly:0,0';
        if (!hitCellsInRound.has(cKey)) {
          const centroid = polygonCm.reduce(
            (acc, [px, py]) => ({ x: acc.x + px / polygonCm.length, y: acc.y + py / polygonCm.length }),
            { x: 0, y: 0 }
          );
          hitCellsInRound.set(cKey, { cell: [0, 0], center: centroid, cast: c, dist: Math.hypot(c.xyCm.x - centroid.x, c.xyCm.y - centroid.y) });
        }
        continue;
      }

      const cell = pointToCell(c.xyCm, round.bounds, cellSizeCm);
      if (!cell) continue;
      const cKey = `${cell[0]},${cell[1]}`;
      const cb = cellBoundsCm(cell, round.bounds, cellSizeCm);
      const dist = Math.hypot(c.xyCm.x - cb.center.x, c.xyCm.y - cb.center.y);
      const prev = hitCellsInRound.get(cKey);
      if (!prev || dist < prev.dist || (dist === prev.dist && c.ordinal < prev.cast.ordinal)) {
        hitCellsInRound.set(cKey, { cell, center: cb.center, cast: c, dist });
      }
    }

    if (roundHasTrackedOk) {
      trackedRoundKeys.add(round.key);
      roundToBestCastOutside.set(round.key, round.qualifyingCasts.filter((c) => c.eligibleSpatial && c.xyCm));
    }

    for (const [cKey, hit] of hitCellsInRound.entries()) {
      let bucket = cellMap.get(cKey);
      if (!bucket) {
        bucket = {
          key: cKey,
          cell: hit.cell,
          centerCm: hit.center,
          roundHits: new Map(),
          series: new Set(),
          games: new Set(),
          wins: 0
        };
        cellMap.set(cKey, bucket);
      }
      if (!bucket.roundHits.has(round.key)) {
        bucket.roundHits.set(round.key, { round, cast: hit.cast, dist: hit.dist });
        bucket.series.add(round.seriesId);
        bucket.games.add(round.gameId);
        if (round.focalTeamId && round.winnerTeamId === round.focalTeamId) {
          bucket.wins++;
        }
      }
    }
  }

  const observedCount = trackedRoundKeys.size;
  const unknownCount = eligibleCount - observedCount;
  const cells = [];

  for (const bucket of cellMap.values()) {
    // Supporting examples sorted closest to cell center, ties by canonical round key (§2.2.4)
    const supportEntries = Array.from(bucket.roundHits.values()).sort((a, b) => {
      if (a.dist !== b.dist) return a.dist - b.dist;
      return compareCodeUnits(a.round.key, b.round.key);
    });
    const firstSupport = supportEntries[0];

    // Comparable exceptions: tracked outside the cell with no inside hit (§2.2.4).
    // Prefer same patch, then closest starting team loadout, then nearest date, then canonical key.
    const exceptionCandidates = [];
    const refPatch = firstSupport?.round.patch ?? null;
    const refLoadout = firstSupport?.round.teamLoadout ?? null;
    const refDateMs = firstSupport?.round.scheduledStart ? Date.parse(firstSupport.round.scheduledStart) : NaN;

    for (const round of eligibleRounds) {
      if (bucket.roundHits.has(round.key)) continue;
      const outsideCasts = roundToBestCastOutside.get(round.key);
      if (!outsideCasts || outsideCasts.length === 0) continue; // Exclude untracked rounds!
      const samePatch = refPatch != null && round.patch === refPatch ? 0 : 1;
      const loadoutDiff =
        refLoadout != null && round.teamLoadout != null
          ? Math.abs(round.teamLoadout - refLoadout)
          : Number.POSITIVE_INFINITY;
      const dateMs = round.scheduledStart ? Date.parse(round.scheduledStart) : NaN;
      const dateDiff =
        Number.isFinite(refDateMs) && Number.isFinite(dateMs)
          ? Math.abs(dateMs - refDateMs)
          : Number.POSITIVE_INFINITY;
      exceptionCandidates.push({
        round,
        cast: outsideCasts[0],
        samePatch,
        loadoutDiff,
        dateDiff
      });
    }

    exceptionCandidates.sort((a, b) => {
      if (a.samePatch !== b.samePatch) return a.samePatch - b.samePatch;
      if (a.loadoutDiff !== b.loadoutDiff) return a.loadoutDiff - b.loadoutDiff;
      if (a.dateDiff !== b.dateDiff) return a.dateDiff - b.dateDiff;
      return compareCodeUnits(a.round.key, b.round.key);
    });

    cells.push({
      key: bucket.key,
      cell: bucket.cell,
      centerCm: bucket.centerCm,
      atMm: [cmToMm(bucket.centerCm.x), cmToMm(bucket.centerCm.y)],
      stat: {
        unit: 'round',
        hits: bucket.roundHits.size,
        eligible: eligibleCount,
        observed: observedCount,
        series: bucket.series.size,
        games: bucket.games.size,
        unknown: unknownCount,
        win: bucket.wins,
        lowBp: null,
        highBp: null
      },
      evidence: supportEntries.map(({ round, cast }) => ({
        round: round.key,
        subject: cast.actorId || null,
        event: cast.eventId || null,
        ms: Math.trunc(cast.tMs),
        ordinal: cast.ordinal
      })),
      exceptions: exceptionCandidates.map(({ round, cast }) => ({
        round: round.key,
        subject: cast.actorId || null,
        event: cast.eventId || null,
        ms: Math.trunc(cast.tMs),
        ordinal: cast.ordinal
      }))
    });
  }

  cells.sort((a, b) => {
    if (a.stat.hits !== b.stat.hits) return b.stat.hits - a.stat.hits;
    if (a.stat.series !== b.stat.series) return b.stat.series - a.stat.series;
    return compareCodeUnits(a.key, b.key);
  });

  return {
    eligible: eligibleCount,
    observed: observedCount,
    unknown: unknownCount,
    cells
  };
}

/**
 * Cosmetic Gaussian KDE over true points (sigma = 3 m = 300 cm, cut at 3*sigma = 900 cm, §7.1).
 * Strictly cosmetic: never changes cell hit detection.
 *
 * @param {Array<{ x: number, y: number }>} pointsCm
 * @param {{ x: number, y: number }} evalPtCm
 * @param {number} [sigmaCm=300]
 * @returns {number}
 */
export function evaluateCosmeticKde(pointsCm, evalPtCm, sigmaCm = 300) {
  if (!pointsCm || pointsCm.length === 0) return 0;
  const cutoff2 = (3 * sigmaCm) ** 2;
  const denom = 2 * sigmaCm * sigmaCm;
  let sum = 0;
  for (const p of pointsCm) {
    const dx = evalPtCm.x - p.x;
    const dy = evalPtCm.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= cutoff2) {
      sum += Math.exp(-d2 / denom);
    }
  }
  return sum / (pointsCm.length * 2 * Math.PI * sigmaCm * sigmaCm);
}

/**
 * Compute empirical movement footprint from observed, alive, in-bounds samples (§7.2).
 * One vote per round per 2 m bin; threshold at >= 3 distinct rounds; never closes corridors by interpolation.
 *
 * @param {Array<{ key: string, bounds: { min: { x: number, y: number }, max: { x: number, y: number } }, samples: Array<{ x: number, y: number, alive: boolean }> }>} rounds
 * @param {{ binSizeCm?: number, minRounds?: number }} [opts]
 */
export function buildMovementFootprint(rounds, opts = {}) {
  const binSizeCm = opts.binSizeCm ?? FOOTPRINT_BIN_SIZE_CM;
  const minRounds = opts.minRounds ?? FOOTPRINT_MIN_ROUNDS;
  const binCounts = new Map(); // "bx,by" -> { bx, by, count }

  for (const r of rounds) {
    if (!r.bounds) continue;
    const seenInRound = new Set();
    for (const s of r.samples ?? []) {
      if (s.alive === false) continue;
      const cell = pointToCell(s, r.bounds, binSizeCm);
      if (!cell) continue;
      const k = `${cell[0]},${cell[1]}`;
      if (seenInRound.has(k)) continue;
      seenInRound.add(k);
      let entry = binCounts.get(k);
      if (!entry) {
        entry = { bx: cell[0], by: cell[1], count: 0 };
        binCounts.set(k, entry);
      }
      entry.count++;
    }
  }

  const occupied = [];
  for (const entry of binCounts.values()) {
    if (entry.count >= minRounds) occupied.push(entry);
  }
  occupied.sort((a, b) => (a.bx !== b.bx ? a.bx - b.bx : a.by - b.by));
  return { binSizeCm, minRounds, occupied };
}
