/**
 * Original fictional architectural floor plans for public synthetic fixtures.
 * Zero real-game geometry, zero external assets, world coordinates in cm.
 * Shared identically by View A (Setup Origins) and View B (Exception / Holds).
 */

export const CELL_SIZE_CM = 800;
export const CELL_SIZE_MM = 8000;

/**
 * Quarry: original fictional tactical CAD plan.
 * Bounds: [0, 0] to [11200, 9600] cm (112 m x 96 m, 14 x 12 cells of 8 m).
 * Features:
 * - Long West Cut corridor on the left (x: 1500..2600, y: 1200..8000)
 * - Offset North Fork at top (x: 4200..6200, y: 7400..9000)
 * - Central Islands mid-arena (x: 4000..6600, y: 3400..6200)
 * - A Site upper-right (x: 7400..9800, y: 5600..7800)
 * - B Site lower-right (x: 7400..9800, y: 1800..4200)
 */
export const QUARRY_MAP = Object.freeze({
  id: 'quarry',
  name: 'Quarry',
  boundsCm: Object.freeze({
    min: Object.freeze({ x: 0, y: 0 }),
    max: Object.freeze({ x: 11200, y: 9600 }),
  }),
  boundsMm: Object.freeze([
    Object.freeze([0, 0]),
    Object.freeze([112000, 96000]),
  ]),
  wallThicknessCm: 160,
  // Outer architectural perimeter polygon (double-lined CAD silhouette)
  outerShell: Object.freeze([
    [1300, 1200],
    [1300, 4200],
    [1100, 4200],
    [1100, 7400],
    [1700, 7400],
    [1700, 8200],
    [4500, 8200],
    [4500, 9100],
    [6100, 9100],
    [6100, 8100],
    [9400, 8100],
    [10100, 7400],
    [10100, 5600],
    [9600, 5600],
    [9600, 4400],
    [10100, 4400],
    [10100, 2100],
    [9300, 1400],
    [7200, 1400],
    [7200, 1000],
    [4800, 1000],
    [4800, 600],
    [3500, 600],
    [3500, 1200],
  ]),
  // Interior structural wall blocks (closed polygons filled with light CAD graphite)
  interiorBlocks: Object.freeze([
    // West Cut east partition wall (separates West Cut from Central Islands)
    [
      [2700, 5400],
      [3500, 5400],
      [3500, 6900],
      [2700, 6900],
    ],
    // Lower West Cut partition
    [
      [2700, 2100],
      [3600, 2100],
      [3600, 3800],
      [2700, 3800],
    ],
    // North Central baffle separating North Fork from A Link
    [
      [5700, 6600],
      [6900, 6600],
      [6900, 7400],
      [5700, 7400],
    ],
    // Central Island north cover block
    [
      [4800, 5200],
      [5300, 5200],
      [5300, 5800],
      [4800, 5800],
    ],
    // Central Island south-east cover block
    [
      [5400, 3900],
      [6000, 3900],
      [6000, 4400],
      [5400, 4400],
    ],
    // A/B Site spine divider
    [
      [6900, 4600],
      [8400, 4600],
      [8400, 5300],
      [6900, 5300],
    ],
    // South-mid connector block
    [
      [4300, 1800],
      [5100, 1800],
      [5100, 2800],
      [4300, 2800],
    ],
    // B Site pillar cover
    [
      [8300, 2600],
      [8900, 2600],
      [8900, 3200],
      [8300, 3200],
    ],
    // A Site corner cover
    [
      [8400, 6600],
      [9000, 6600],
      [9000, 7200],
      [8400, 7200],
    ],
  ]),
  // Subtle architectural detail lines (steps, thresholds, site outlines)
  details: Object.freeze([
    // West Cut barrier threshold line
    { kind: 'dashed', from: [1400, 3900], to: [2700, 3900] },
    // North Fork steps
    { kind: 'steps', from: [4600, 8250], to: [6000, 8250], count: 4, dir: [0, 110] },
    // South entry steps
    { kind: 'steps', from: [5100, 1250], to: [6900, 1250], count: 4, dir: [0, 100] },
    // A Site subtle floor plate
    { kind: 'plate', rect: [7500, 5800, 2100, 1800] },
    // B Site subtle floor plate
    { kind: 'plate', rect: [7500, 1900, 2100, 2000] },
    // Central Islands floor ring
    { kind: 'plate', rect: [4200, 3600, 2300, 2500] },
  ]),
  // Tactical lane highlight definitions (used when a cell or lane is focused)
  lanes: Object.freeze({
    west_cut: Object.freeze({
      id: 'west_cut',
      label: 'West Cut',
      rectCm: Object.freeze([1600, 3900, 800, 2700]),
      primaryCell: Object.freeze([2, 5]),
      centerCm: Object.freeze([2000, 4400]),
    }),
    a_site: Object.freeze({
      id: 'a_site',
      label: 'A Site',
      rectCm: Object.freeze([7600, 5800, 1600, 1600]),
      primaryCell: Object.freeze([10, 7]),
      centerCm: Object.freeze([8400, 6400]),
    }),
    b_site: Object.freeze({
      id: 'b_site',
      label: 'B Site',
      rectCm: Object.freeze([7600, 2000, 1600, 1600]),
      primaryCell: Object.freeze([10, 3]),
      centerCm: Object.freeze([8400, 2800]),
    }),
  }),
  // Architectural callout labels (subtle, calm, zero clutter)
  labels: Object.freeze([
    { text: 'Quarry', x: 3200, y: 8650, role: 'title' },
    { text: 'West Cut', x: 640, y: 4700, role: 'zone' },
    { text: 'Central Islands', x: 5350, y: 4850, role: 'zone' },
    { text: 'A Site', x: 8550, y: 6350, role: 'site' },
    { text: 'B Site', x: 8550, y: 2450, role: 'site' },
  ]),
});

/**
 * Secondary fictional maps for Bo3 / Bo5 Veto prep table and map switching.
 */
export const FOUNDRY_MAP = Object.freeze({
  id: 'foundry',
  name: 'Foundry',
  boundsCm: Object.freeze({
    min: Object.freeze({ x: 0, y: 0 }),
    max: Object.freeze({ x: 11200, y: 9600 }),
  }),
  boundsMm: Object.freeze([
    Object.freeze([0, 0]),
    Object.freeze([112000, 96000]),
  ]),
  wallThicknessCm: 160,
  outerShell: Object.freeze([
    [1600, 1400],
    [1600, 7800],
    [4800, 8400],
    [9400, 8400],
    [9800, 5200],
    [9200, 1400],
  ]),
  interiorBlocks: Object.freeze([
    [[3400, 3600], [4500, 3600], [4500, 6200], [3400, 6200]],
    [[6200, 2800], [7400, 2800], [7400, 5400], [6200, 5400]],
  ]),
  details: Object.freeze([
    { kind: 'plate', rect: [2100, 5600, 1200, 1800] },
    { kind: 'plate', rect: [7800, 5800, 1400, 1800] },
  ]),
  lanes: Object.freeze({
    west_cut: Object.freeze({
      id: 'west_cut',
      label: 'Kiln Walk',
      rectCm: Object.freeze([2000, 3600, 1000, 2800]),
      primaryCell: Object.freeze([3, 5]),
      centerCm: Object.freeze([2500, 4400]),
    }),
  }),
  labels: Object.freeze([
    { text: 'Foundry', x: 3200, y: 8650, role: 'title' },
    { text: 'Kiln Walk', x: 2500, y: 4900, role: 'zone' },
    { text: 'A Bay', x: 8400, y: 6600, role: 'site' },
  ]),
});

export const CANAL_MAP = Object.freeze({
  id: 'canal',
  name: 'Canal',
  boundsCm: Object.freeze({
    min: Object.freeze({ x: 0, y: 0 }),
    max: Object.freeze({ x: 11200, y: 9600 }),
  }),
  boundsMm: Object.freeze([
    Object.freeze([0, 0]),
    Object.freeze([112000, 96000]),
  ]),
  wallThicknessCm: 160,
  outerShell: Object.freeze([
    [1500, 1600],
    [1500, 8000],
    [9500, 8000],
    [9500, 1600],
  ]),
  interiorBlocks: Object.freeze([
    [[3400, 4000], [4900, 4000], [4900, 5600], [3400, 5600]],
    [[6400, 4000], [7800, 4000], [7800, 5600], [6400, 5600]],
  ]),
  details: Object.freeze([
    { kind: 'plate', rect: [2000, 5800, 1600, 1600] },
    { kind: 'plate', rect: [7600, 2200, 1500, 1600] },
  ]),
  lanes: Object.freeze({
    west_cut: Object.freeze({
      id: 'west_cut',
      label: 'Lock Gate',
      rectCm: Object.freeze([1800, 3200, 1000, 3200]),
      primaryCell: Object.freeze([2, 5]),
      centerCm: Object.freeze([2200, 4400]),
    }),
  }),
  labels: Object.freeze([
    { text: 'Canal', x: 3200, y: 8450, role: 'title' },
    { text: 'Lock Gate', x: 2300, y: 4800, role: 'zone' },
    { text: 'South Dock', x: 8300, y: 2900, role: 'site' },
  ]),
});

export const FICTION_MAPS = Object.freeze({
  quarry: QUARRY_MAP,
  foundry: FOUNDRY_MAP,
  canal: CANAL_MAP,
});

export function getFictionMap(mapId) {
  return FICTION_MAPS[mapId] ?? QUARRY_MAP;
}

/**
 * Extract axis-aligned bounding boxes (in cm) for every interior obstacle polygon on a map.
 */
export function getMapObstacleRects(mapDef) {
  const blocks = mapDef?.interiorBlocks;
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  return blocks.map((poly) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of poly) {
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
    return { minX, maxX, minY, maxY };
  });
}

/**
 * Signed Euclidean clearance (in cm) from point (xCm, yCm) to an axis-aligned obstacle rect.
 * Positive outside, 0 on boundary, negative inside.
 */
export function pointRectClearanceCm(xCm, yCm, rect) {
  const dx = Math.max(rect.minX - xCm, 0, xCm - rect.maxX);
  const dy = Math.max(rect.minY - yCm, 0, yCm - rect.maxY);
  if (dx === 0 && dy === 0) {
    return -Math.min(xCm - rect.minX, rect.maxX - xCm, yCm - rect.minY, rect.maxY - yCm);
  }
  return Math.hypot(dx, dy);
}

function segmentRectInterval(x1, y1, dx, dy, rect, padCm) {
  const minX = rect.minX - padCm;
  const maxX = rect.maxX + padCm;
  const minY = rect.minY - padCm;
  const maxY = rect.maxY + padCm;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1 ? [t0, t1] : null;
}

/**
 * Returns true if the closed segment (x1,y1)->(x2,y2) intersects the obstacle rect (optionally padded).
 */
export function segmentIntersectsRectCm(x1, y1, x2, y2, rect, padCm = 0) {
  return segmentRectInterval(x1, y1, x2 - x1, y2 - y1, rect, padCm) !== null;
}

/**
 * Compute maximum fraction t in [0, 1] along ray (x1,y1)+t*(dx,dy) before entering any padded obstacle rect.
 */
export function clipRayAgainstRectsCm(x1, y1, dx, dy, rects, padCm = 20) {
  if (!Array.isArray(rects) || rects.length === 0) return 1;
  let bestT = 1;
  for (const rect of rects) {
    const hit = segmentRectInterval(x1, y1, dx, dy, rect, padCm);
    if (hit && hit[0] < bestT) {
      bestT = hit[0];
    }
  }
  return Math.max(0, bestT);
}
