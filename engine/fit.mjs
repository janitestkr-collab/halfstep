// Ballistic/ray hybrid impact-zone model, 360-grid fit, and chronological series splitting (§4.2, §4.3).

export const REFERENCE_DROP_H_M = 1.5;
export const MAX_FLIGHT_TIME_S = 2.5;

export const GRID_S = Object.freeze([10, 15, 20, 25, 30, 35]);
export const GRID_G = Object.freeze([10, 20, 30, 40]);
export const GRID_ALPHA = Object.freeze([0, 0.5, 1]);
export const GRID_LAMBDA = Object.freeze([0, 0.25, 0.5, 0.75, 1]);

/**
 * Compute horizontal unit aim vector u = v_xy / ||v_xy||.
 * @param {{ x: number, y: number, z?: number }} v
 * @returns {{ x: number, y: number } | null}
 */
export function horizontalUnitAim(v) {
  if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
  const h = Math.hypot(v.x, v.y);
  if (!Number.isFinite(h) || h < 1e-12) return null;
  return { x: v.x / h, y: v.y / h };
}

/**
 * Compute numerically stable flight time T solving z(T) - z_release = b*T - g*T^2/2 = -h (§4.2).
 * Uses `2h / (sqrt(b^2 + 2gh) - b)` when `b < 0` to avoid catastrophic cancellation.
 * Caps at `MAX_FLIGHT_TIME_S` (2.5 s).
 *
 * @param {number} b - initial vertical velocity (m/s)
 * @param {number} g - effective gravity (m/s^2), > 0
 * @param {number} [h=1.5] - drop to reference plane (m), > 0
 * @returns {number}
 */
export function computeFlightTime(b, g, h = REFERENCE_DROP_H_M) {
  if (!Number.isFinite(b) || !Number.isFinite(g) || !Number.isFinite(h) || g <= 0 || h <= 0) {
    return NaN;
  }
  const disc = Math.sqrt(b * b + 2 * g * h);
  const tRaw = b < 0 ? (2 * h) / (disc - b) : (b + disc) / g;
  return Math.min(MAX_FLIGHT_TIME_S, tRaw);
}

/**
 * Predict impact XY in metres for a single observation using ray, ballistic, or hybrid parameters (§4.2).
 *
 * @param {{ p: { x: number, y: number }, v: { x: number, y: number, z: number }, w: { x: number, y: number, z: number } }} obs
 * @param {{ s: number, g: number, alpha: number, lambda: number, d: number, h?: number }} params
 */
export function predictHybridPoint(obs, params) {
  const { p, v, w } = obs;
  const { s, g, alpha, lambda, d } = params;
  const h = params.h ?? REFERENCE_DROP_H_M;

  if (
    !p ||
    !v ||
    !w ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) ||
    !Number.isFinite(v.x) ||
    !Number.isFinite(v.y) ||
    !Number.isFinite(v.z) ||
    !Number.isFinite(w.x) ||
    !Number.isFinite(w.y) ||
    !Number.isFinite(w.z)
  ) {
    return null;
  }

  const u = horizontalUnitAim(v);
  if (!u) return null;

  const rayX = p.x + d * u.x;
  const rayY = p.y + d * u.y;

  const b = s * v.z + alpha * w.z;
  const T = computeFlightTime(b, g, h);
  if (!Number.isFinite(T)) return null;

  const ballX = p.x + (s * v.x + alpha * w.x) * T;
  const ballY = p.y + (s * v.y + alpha * w.y) * T;

  const predX = (1 - lambda) * ballX + lambda * rayX;
  const predY = (1 - lambda) * ballY + lambda * rayY;

  if (!Number.isFinite(predX) || !Number.isFinite(predY)) return null;
  return {
    x: predX,
    y: predY,
    ray: { x: rayX, y: rayY },
    ballistic: { x: ballX, y: ballY },
    flightTimeS: T
  };
}

/**
 * Predict constant-range ray point `p + d*u`.
 * @param {{ p: { x: number, y: number }, v: { x: number, y: number } }} obs
 * @param {number} d
 */
export function predictRayPoint(obs, d) {
  const u = horizontalUnitAim(obs.v);
  if (!u || !obs.p || !Number.isFinite(obs.p.x) || !Number.isFinite(obs.p.y)) return null;
  return { x: obs.p.x + d * u.x, y: obs.p.y + d * u.y };
}

/**
 * Fit the unweighted constant-range ray parameter `d = max(0, mean_train[u · (y - p)])` (§4.2).
 * @param {Array<{ p: { x: number, y: number }, v: { x: number, y: number }, y: { x: number, y: number } }>} trainRows
 * @returns {number}
 */
export function fitRayDistance(trainRows) {
  if (!trainRows || trainRows.length === 0) return 0;
  let sum = 0;
  let n = 0;
  for (const row of trainRows) {
    const u = horizontalUnitAim(row.v);
    if (!u) continue;
    const proj = u.x * (row.y.x - row.p.x) + u.y * (row.y.y - row.p.y);
    if (Number.isFinite(proj)) {
      sum += proj;
      n++;
    }
  }
  return n > 0 ? Math.max(0, sum / n) : 0;
}

/**
 * Fit the hybrid model over the 360-point grid in exact ascending nested order:
 * s in {10,15,20,25,30,35}, g in {10,20,30,40}, alpha in {0,0.5,1}, lambda in {0,0.25,0.5,0.75,1}.
 * Keeps unweighted `d` fixed for the weighted hybrid search (`J = sum(w_i ||yhat-y||^2) / sum(w_i)`).
 * Chooses the FIRST strict minimum among 360 candidates (§4.2).
 *
 * @param {any[]} trainRows
 * @param {{ weighted?: boolean }} [opts]
 */
export function fitHybridModel(trainRows, opts = {}) {
  const weighted = opts.weighted ?? true;
  if (!trainRows || trainRows.length === 0) {
    return null;
  }

  const d = fitRayDistance(trainRows);
  let totalWeight = 0;
  const prepared = [];
  for (const row of trainRows) {
    const u = horizontalUnitAim(row.v);
    if (!u) continue;
    const wt = weighted ? 1 + (row.k ? 1 : 0) : 1;
    totalWeight += wt;
    prepared.push({
      row,
      u,
      wt,
      rayX: row.p.x + d * u.x,
      rayY: row.p.y + d * u.y
    });
  }
  if (prepared.length === 0 || totalWeight <= 0) return null;

  let bestLoss = Infinity;
  let bestParams = null;

  for (const s of GRID_S) {
    for (const g of GRID_G) {
      for (const alpha of GRID_ALPHA) {
        // Precompute ballistic points for (s, g, alpha) across training rows
        const bx = new Float64Array(prepared.length);
        const by = new Float64Array(prepared.length);
        for (let i = 0; i < prepared.length; i++) {
          const { row } = prepared[i];
          const b = s * row.v.z + alpha * row.w.z;
          const T = computeFlightTime(b, g, REFERENCE_DROP_H_M);
          bx[i] = row.p.x + (s * row.v.x + alpha * row.w.x) * T;
          by[i] = row.p.y + (s * row.v.y + alpha * row.w.y) * T;
        }

        for (const lambda of GRID_LAMBDA) {
          const oneMinusL = 1 - lambda;
          let sumSq = 0;
          for (let i = 0; i < prepared.length; i++) {
            const { row, wt, rayX, rayY } = prepared[i];
            const px = oneMinusL * bx[i] + lambda * rayX;
            const py = oneMinusL * by[i] + lambda * rayY;
            const dx = px - row.y.x;
            const dy = py - row.y.y;
            sumSq += wt * (dx * dx + dy * dy);
          }
          const loss = sumSq / totalWeight;
          // Strictly less (<) guarantees choosing first strict minimum in nested order
          if (loss < bestLoss) {
            bestLoss = loss;
            bestParams = { s, g, alpha, lambda, d, trainObjective: loss, nFit: prepared.length };
          }
        }
      }
    }
  }

  return bestParams;
}

/**
 * Evaluate origin, ray, and hybrid predictions on an array of labeled rows (§4.2).
 * Computes unclipped RMSE_m, residuals, k=1 subset RMSE, and production abstention count.
 *
 * @param {any[]} rows
 * @param {{ s: number, g: number, alpha: number, lambda: number, d: number }} model
 */
export function evaluateImpactRows(rows, model) {
  if (!rows || rows.length === 0 || !model) {
    return {
      n: 0,
      originRmseM: null,
      rayRmseM: null,
      hybridRmseM: null,
      medianErrorM: null,
      killN: 0,
      killHybridRmseM: null,
      abstentions: 0,
      residuals: []
    };
  }

  let originSq = 0;
  let raySq = 0;
  let hybridSq = 0;
  let killSq = 0;
  let killN = 0;
  let abstentions = 0;
  const residuals = [];

  for (const row of rows) {
    const oErr = Math.hypot(row.p.x - row.y.x, row.p.y - row.y.y);
    const rPt = predictRayPoint(row, model.d);
    const hPt = predictHybridPoint(row, model);
    if (!rPt || !hPt) {
      abstentions++;
      continue;
    }

    // Record out-of-map abstention status for production gate while still scoring unclipped during eval (§4.2)
    let outOfMap = false;
    if (row.boundsM) {
      if (
        hPt.x < row.boundsM.min.x ||
        hPt.x > row.boundsM.max.x ||
        hPt.y < row.boundsM.min.y ||
        hPt.y > row.boundsM.max.y
      ) {
        outOfMap = true;
        abstentions++;
      }
    }

    const rErr = Math.hypot(rPt.x - row.y.x, rPt.y - row.y.y);
    const hErr = Math.hypot(hPt.x - row.y.x, hPt.y - row.y.y);

    originSq += oErr * oErr;
    raySq += rErr * rErr;
    hybridSq += hErr * hErr;

    if (row.k === 1) {
      killN++;
      killSq += hErr * hErr;
    }

    residuals.push({
      seriesId: row.seriesId,
      roundKey: row.roundKey,
      eventId: row.eventId,
      originErrM: oErr,
      rayErrM: rErr,
      hybridErrM: hErr,
      outOfMap,
      pred: { x: hPt.x, y: hPt.y },
      k: row.k
    });
  }

  const n = residuals.length;
  const sortedErr = residuals.map((r) => r.hybridErrM).sort((a, b) => a - b);
  const mid = sortedErr.length >> 1;
  const medianErrorM =
    sortedErr.length === 0
      ? null
      : sortedErr.length % 2 === 1
        ? sortedErr[mid]
        : (sortedErr[mid - 1] + sortedErr[mid]) / 2;

  return {
    n,
    originRmseM: n > 0 ? Math.sqrt(originSq / n) : null,
    rayRmseM: n > 0 ? Math.sqrt(raySq / n) : null,
    hybridRmseM: n > 0 ? Math.sqrt(hybridSq / n) : null,
    medianErrorM,
    killN,
    killHybridRmseM: killN > 0 ? Math.sqrt(killSq / killN) : null,
    abstentions,
    residuals
  };
}

/**
 * Split ordered series chronologically into fit / calibration / test sets (§4.3).
 * Default 60/20/20 (floor first two counts, remainder test) or explicit counts `[nFit, nCal, nTest]`.
 *
 * @param {string[]} orderedSeriesIds
 * @param {{ counts?: [number, number, number] | null }} [opts]
 */
export function splitSeriesChronologically(orderedSeriesIds, opts = {}) {
  const uniqueIds = [];
  const seen = new Set();
  for (const id of orderedSeriesIds ?? []) {
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  const total = uniqueIds.length;
  let nFit;
  let nCal;
  if (opts.counts && opts.counts.length === 3) {
    [nFit, nCal] = opts.counts;
  } else {
    nFit = Math.floor(total * 0.6);
    nCal = Math.floor(total * 0.2);
  }
  const fitSeries = new Set(uniqueIds.slice(0, nFit));
  const calSeries = new Set(uniqueIds.slice(nFit, nFit + nCal));
  const testSeries = new Set(uniqueIds.slice(nFit + nCal));
  return { fitSeries, calSeries, testSeries };
}
