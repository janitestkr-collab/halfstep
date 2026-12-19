/**
 * Original fictional architectural floor plans and pure 2D CAD geometry helpers
 * for public synthetic fixtures.
 * Zero real-game geometry, zero external assets, world coordinates in cm.
 * Shared identically by Utility Atlas, Weapon Holds, Round Replay + Compare, and Drills.
 */

export const CELL_SIZE_CM = 800;
export const CELL_SIZE_MM = 8000;

const EPSILON = 1e-9;

/**
 * Resolve public display name for a map ID.
 * In fiction mode, internal key `canal` is displayed as `Harbor` without changing its ID.
 * In local mode, returns the raw catalog map name untouched.
 *
 * @param {string} mode
 * @param {string | null | undefined} id
 * @returns {string}
 */
export function displayMapName(mode, id) {
  if (!id) return '';
  if (mode === 'fiction') {
    const key = String(id).toLowerCase();
    if (key === 'canal') return 'Harbor';
    if (key === 'quarry') return 'Quarry';
    if (key === 'foundry') return 'Foundry';
  }
  return String(id);
}

/**
 * Quarry: original fictional tactical CAD plan.
 * Bounds: [0, 0] to [11200, 9600] cm (112 m x 96 m, 14 x 12 cells of 8 m).
 * Preserves all 9 interior structural blocks and all existing evidence coordinates.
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
  interiorBlocks: Object.freeze([
    // 0: West Cut east partition wall
    [
      [2700, 5400],
      [3500, 5400],
      [3500, 6900],
      [2700, 6900],
    ],
    // 1: Lower West Cut partition
    [
      [2700, 2100],
      [3600, 2100],
      [3600, 3800],
      [2700, 3800],
    ],
    // 2: North Central baffle separating North Fork from A Link
    [
      [5700, 6600],
      [6900, 6600],
      [6900, 7400],
      [5700, 7400],
    ],
    // 3: Central Island north cover block
    [
      [4800, 5200],
      [5300, 5200],
      [5300, 5800],
      [4800, 5800],
    ],
    // 4: Central Island south-east cover block
    [
      [5400, 3900],
      [6000, 3900],
      [6000, 4400],
      [5400, 4400],
    ],
    // 5: A/B Site spine divider
    [
      [6900, 4600],
      [8400, 4600],
      [8400, 5300],
      [6900, 5300],
    ],
    // 6: South-mid connector block
    [
      [4300, 1800],
      [5100, 1800],
      [5100, 2800],
      [4300, 2800],
    ],
    // 7: B Site pillar cover
    [
      [8300, 2600],
      [8900, 2600],
      [8900, 3200],
      [8300, 3200],
    ],
    // 8: A Site corner cover
    [
      [8400, 6600],
      [9000, 6600],
      [9000, 7200],
      [8400, 7200],
    ],
  ]),
  details: Object.freeze([
    // Spawn barrier lines (West Cut y=3900, Mid, East Link)
    { kind: 'dashed', role: 'barrier', from: [1400, 3900], to: [2700, 3900] },
    { kind: 'dashed', role: 'barrier', from: [3600, 3700], to: [5400, 3700] },
    { kind: 'dashed', role: 'barrier', from: [8400, 4600], to: [9600, 4600] },
    // Etched quarry floor cut line along West Cut
    { kind: 'groove', from: [2000, 1500], to: [2000, 7400] },
    // Door / choke thresholds
    { kind: 'threshold', from: [6900, 5300], to: [6900, 6600] },
    { kind: 'threshold', from: [3500, 5400], to: [4800, 5400] },
    { kind: 'threshold', from: [6900, 3200], to: [6900, 4600] },
    // North Fork 4 elevation contours + hatch
    { kind: 'steps', from: [4600, 8250], to: [6000, 8250], count: 4, dir: [0, 110] },
    { kind: 'hatch', rect: [4600, 8250, 1400, 520], angleDeg: 45 },
    // South Steps 4 elevation steps + hatch
    { kind: 'steps', from: [5100, 1250], to: [6900, 1250], count: 4, dir: [0, 100] },
    { kind: 'hatch', rect: [5100, 1250, 1800, 420], angleDeg: 45 },
    // A Site floor plate with corner cover cutout
    {
      kind: 'plate',
      role: 'site',
      site: 'A',
      rect: [7500, 5800, 2100, 1800],
      polygon: [
        [7500, 5800],
        [9600, 5800],
        [9600, 7600],
        [7500, 7600],
      ],
      cutout: [8400, 6600, 600, 600],
    },
    // B Site floor plate with pillar cover notch carved out
    {
      kind: 'plate',
      role: 'site',
      site: 'B',
      rect: [7500, 1900, 2100, 2000],
      polygon: [
        [7500, 1900],
        [9600, 1900],
        [9600, 3900],
        [7500, 3900],
      ],
      cutout: [8300, 2600, 600, 600],
    },
    // Central Islands floor ring
    { kind: 'plate', role: 'mid', rect: [4200, 3600, 2300, 2500] },
  ]),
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
  labels: Object.freeze([
    { text: 'Quarry', x: 3200, y: 8650, role: 'title' },
    { text: 'West Cut', x: 420, y: 4700, role: 'zone' },
    { text: 'North Fork', x: 5300, y: 8800, role: 'zone' },
    { text: 'Central Islands', x: 5350, y: 4850, role: 'zone' },
    { text: 'A Link', x: 7300, y: 6950, role: 'zone' },
    { text: 'A Site', x: 8550, y: 6350, role: 'site' },
    { text: 'B Site', x: 8550, y: 2450, role: 'site' },
  ]),
});

/**
 * Foundry: trapezoidal industrial casting hall with staggered twin furnaces,
 * Kiln Walk west corridor, B Furnace NW, A Bay NE, and south tapway return.
 * Preserves both original furnace solids at indices 0 and 1.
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
    [1600, 1200],
    [1600, 6400],
    [1950, 6400],
    [1950, 7450],
    [2300, 7800],
    [4600, 8450],
    [9400, 8450],
    [9750, 7300],
    [9750, 5200],
    [9450, 5200],
    [9450, 3100],
    [9050, 3100],
    [9050, 1900],
    [8300, 1200],
  ]),
  interiorBlocks: Object.freeze([
    // 0: West Furnace (preserved verbatim)
    [
      [3400, 3600],
      [4500, 3600],
      [4500, 6200],
      [3400, 6200],
    ],
    // 1: East Furnace (preserved verbatim)
    [
      [6200, 2800],
      [7400, 2800],
      [7400, 5400],
      [6200, 5400],
    ],
  ]),
  details: Object.freeze([
    // Spawn barrier lines (Kiln Walk & Tapway)
    { kind: 'dashed', role: 'barrier', from: [1650, 3800], to: [3400, 3800] },
    { kind: 'dashed', role: 'barrier', from: [4500, 3500], to: [6200, 3500] },
    { kind: 'dashed', role: 'barrier', from: [7400, 4800], to: [9450, 4800] },
    // Double-skin refractory furnace linings
    { kind: 'lining', rect: [3520, 3720, 860, 2360] },
    { kind: 'lining', rect: [6320, 2920, 960, 2360] },
    // Drainage grating along central tapway
    { kind: 'hatch', rect: [4750, 3750, 1200, 2100], angleDeg: 45 },
    // Crane runway rails & short choke thresholds
    { kind: 'groove', from: [2500, 1700], to: [2500, 7300] },
    { kind: 'groove', from: [5350, 2700], to: [5350, 6900] },
    { kind: 'threshold', from: [4500, 6200], to: [6200, 6200] },
    { kind: 'threshold', from: [3400, 3600], to: [3400, 2500] },
    // Upper bridge & south entry steps
    { kind: 'steps', from: [3500, 7650], to: [4550, 7650], count: 4, dir: [0, 110] },
    { kind: 'steps', from: [4700, 1450], to: [6200, 1450], count: 4, dir: [0, 95] },
    // Site plates
    { kind: 'plate', role: 'site', site: 'B', rect: [2100, 6000, 1200, 1500] },
    { kind: 'plate', role: 'site', site: 'A', rect: [7600, 5800, 1750, 1800] },
  ]),
  lanes: Object.freeze({
    west_cut: Object.freeze({
      id: 'west_cut',
      label: 'Kiln Walk',
      rectCm: Object.freeze([2000, 3600, 1000, 2800]),
      primaryCell: Object.freeze([3, 5]),
      centerCm: Object.freeze([2500, 4400]),
    }),
    a_bay: Object.freeze({
      id: 'a_bay',
      label: 'A Bay',
      rectCm: Object.freeze([7600, 5800, 1750, 1800]),
      primaryCell: Object.freeze([10, 8]),
      centerCm: Object.freeze([8400, 6600]),
    }),
    b_furnace: Object.freeze({
      id: 'b_furnace',
      label: 'B Furnace',
      rectCm: Object.freeze([2100, 6000, 1200, 1500]),
      primaryCell: Object.freeze([3, 8]),
      centerCm: Object.freeze([2600, 6800]),
    }),
  }),
  labels: Object.freeze([
    { text: 'Foundry', x: 3200, y: 8650, role: 'title' },
    { text: 'Kiln Walk', x: 2500, y: 4900, role: 'zone' },
    { text: 'Tapway', x: 5350, y: 4650, role: 'zone' },
    { text: 'Upper Bridge', x: 5500, y: 7900, role: 'zone' },
    { text: 'B Furnace', x: 2700, y: 6750, role: 'site' },
    { text: 'A Bay', x: 8450, y: 6650, role: 'site' },
  ]),
});

/**
 * Harbor (internal key `canal`): stepped mooring quay preserving both dock piers
 * and expanding the south loading apron to y <= 1200 cm strictly outside all 30
 * existing attacker barrier points (y = 1500 cm).
 */
export const CANAL_MAP = Object.freeze({
  id: 'canal',
  name: 'Harbor',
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
    [1400, 1200],
    [1400, 4600],
    [1200, 4600],
    [1200, 7500],
    [1800, 8150],
    [4500, 8150],
    [4500, 8600],
    [6800, 8600],
    [6800, 8150],
    [9200, 8150],
    [9600, 7500],
    [9600, 5500],
    [9200, 5500],
    [9200, 4000],
    [9700, 4000],
    [9700, 1800],
    [9100, 1200],
    [6200, 1200],
    [6200, 950],
    [2700, 950],
    [2700, 1200],
  ]),
  interiorBlocks: Object.freeze([
    // 0: West Dock pier (preserved verbatim)
    [
      [3400, 4000],
      [4900, 4000],
      [4900, 5600],
      [3400, 5600],
    ],
    // 1: East Dock pier (preserved verbatim)
    [
      [6400, 4000],
      [7800, 4000],
      [7800, 5600],
      [6400, 5600],
    ],
  ]),
  details: Object.freeze([
    // Spawn barrier lines (Lock Gate & Central Sluice)
    { kind: 'dashed', role: 'barrier', from: [1450, 3900], to: [3400, 3900] },
    { kind: 'dashed', role: 'barrier', from: [4900, 4000], to: [6400, 4000] },
    { kind: 'dashed', role: 'barrier', from: [7800, 4200], to: [9200, 4200] },
    // Parallel quay edge lines & bridge expansion joints
    { kind: 'groove', from: [1650, 1600], to: [1650, 7300] },
    { kind: 'groove', from: [2800, 1180], to: [6000, 1180] },
    { kind: 'threshold', from: [4900, 4800], to: [6400, 4800] },
    { kind: 'threshold', from: [4900, 5600], to: [6400, 5600] },
    // Pier & Pump Deck steps + elevation hatches
    { kind: 'steps', from: [4700, 8100], to: [6600, 8100], count: 4, dir: [0, 100] },
    { kind: 'hatch', rect: [4700, 8100, 1900, 420], angleDeg: 45 },
    { kind: 'steps', from: [6500, 1500], to: [8800, 1500], count: 4, dir: [0, 95] },
    // Site plates
    { kind: 'plate', role: 'site', site: 'B', rect: [1950, 5800, 1450, 1600] },
    { kind: 'plate', role: 'site', site: 'A', rect: [7500, 2000, 1750, 1800] },
    { kind: 'plate', role: 'mid', rect: [4700, 6800, 1900, 1150] },
  ]),
  lanes: Object.freeze({
    west_cut: Object.freeze({
      id: 'west_cut',
      label: 'Lock Gate',
      rectCm: Object.freeze([1800, 3200, 1000, 3200]),
      primaryCell: Object.freeze([2, 5]),
      centerCm: Object.freeze([2200, 4400]),
    }),
    south_dock: Object.freeze({
      id: 'south_dock',
      label: 'South Dock',
      rectCm: Object.freeze([7500, 2000, 1750, 1800]),
      primaryCell: Object.freeze([10, 3]),
      centerCm: Object.freeze([8300, 2900]),
    }),
    pump_deck: Object.freeze({
      id: 'pump_deck',
      label: 'Pump Deck',
      rectCm: Object.freeze([4700, 6800, 1900, 1150]),
      primaryCell: Object.freeze([7, 9]),
      centerCm: Object.freeze([5650, 7400]),
    }),
  }),
  labels: Object.freeze([
    { text: 'Harbor', x: 3100, y: 8550, role: 'title' },
    { text: 'Lock Gate', x: 2300, y: 4800, role: 'zone' },
    { text: 'Pump Deck', x: 5650, y: 7450, role: 'zone' },
    { text: 'Central Sluice', x: 5650, y: 4800, role: 'zone' },
    { text: 'South Apron', x: 4300, y: 1400, role: 'zone' },
    { text: 'South Dock', x: 8300, y: 2900, role: 'site' },
  ]),
});

export const FICTION_MAPS = Object.freeze({
  quarry: QUARRY_MAP,
  foundry: FOUNDRY_MAP,
  canal: CANAL_MAP,
});

/**
 * Legacy lookup with Quarry fallback (retained for backward compatibility).
 */
export function getFictionMap(mapId) {
  return FICTION_MAPS[mapId] ?? QUARRY_MAP;
}

/**
 * Strict lookup without silent Quarry fallback (use in new v2 code paths).
 */
export function getFictionMapStrict(mapId) {
  if (!mapId || !Object.prototype.hasOwnProperty.call(FICTION_MAPS, mapId)) {
    return null;
  }
  return FICTION_MAPS[mapId];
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

/**
 * Euclidean distance (in cm) from point (px, py) to closed segment (x1,y1)-(x2,y2).
 */
export function pointToSegmentDistanceCm(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPSILON) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Return true if point (xCm, yCm) lies inside or on the boundary of a simple polygon.
 */
export function pointInPolygonCm(xCm, yCm, poly) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (pointToSegmentDistanceCm(xCm, yCm, xj, yj, xi, yi) <= 1e-6) {
      return true;
    }
    const intersects = ((yi > yCm) !== (yj > yCm)) &&
      (xCm < ((xj - xi) * (yCm - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Signed distance (in cm) from (xCm, yCm) to the outerShell polygon boundary.
 * Positive strictly inside, 0 on boundary, negative outside.
 */
export function pointToOuterShellClearanceCm(xCm, yCm, outerShell) {
  if (!Array.isArray(outerShell) || outerShell.length < 3) return Infinity;
  let minDist = Infinity;
  for (let i = 0; i < outerShell.length; i += 1) {
    const a = outerShell[i];
    const b = outerShell[(i + 1) % outerShell.length];
    const d = pointToSegmentDistanceCm(xCm, yCm, a[0], a[1], b[0], b[1]);
    if (d < minDist) minDist = d;
  }
  return pointInPolygonCm(xCm, yCm, outerShell) ? minDist : -minDist;
}

/**
 * Convert a temporary barrier wall segment with thickness into a 4-vertex polygon in cm.
 * Accepts either a pre-built polygon array or `{ fromCm, toCm, thicknessCm }`.
 */
export function barrierToPolygonCm(barrier) {
  if (Array.isArray(barrier)) return barrier;
  const from = barrier.fromCm ?? barrier.from;
  const to = barrier.toCm ?? barrier.to;
  const halfT = (barrier.thicknessCm ?? 40) / 2;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (len <= EPSILON) {
    return [
      [from[0] - halfT, from[1] - halfT],
      [from[0] + halfT, from[1] - halfT],
      [from[0] + halfT, from[1] + halfT],
      [from[0] - halfT, from[1] + halfT],
    ];
  }
  const nx = (-dy / len) * halfT;
  const ny = (dx / len) * halfT;
  return [
    [from[0] + nx, from[1] + ny],
    [to[0] + nx, to[1] + ny],
    [to[0] - nx, to[1] - ny],
    [from[0] - nx, from[1] - ny],
  ];
}

function rectToPolygonCm(rect) {
  return [
    [rect.minX, rect.minY],
    [rect.maxX, rect.minY],
    [rect.maxX, rect.maxY],
    [rect.minX, rect.maxY],
  ];
}

function normalizeObstaclePolygons(obstacles, barriers) {
  const polys = [];
  for (const obs of obstacles ?? []) {
    if (Array.isArray(obs)) {
      if (obs.length >= 3) polys.push({ kind: 'obstacle', poly: obs });
    } else if (obs && typeof obs.minX === 'number') {
      polys.push({ kind: 'obstacle', poly: rectToPolygonCm(obs) });
    }
  }
  for (const bar of barriers ?? []) {
    if (!bar) continue;
    const poly = barrierToPolygonCm(bar);
    if (poly.length >= 3) {
      polys.push({ kind: 'barrier', poly });
    }
  }
  return polys;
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

/**
 * Compute smallest intersection parameter t in [minT, 1] of ray (x1,y1)+t*(dx,dy)
 * against closed segment (ax,ay)-(bx,by). Handles collinear overlap and corner grazing conservatively.
 */
export function raySegmentHitT(x1, y1, dx, dy, ax, ay, bx, by, minT = 0) {
  const sx = bx - ax;
  const sy = by - ay;
  const denom = dx * sy - dy * sx;
  const qpx = ax - x1;
  const qpy = ay - y1;

  if (Math.abs(denom) <= EPSILON) {
    // Parallel: check collinear overlap
    const cross = qpx * dy - qpy * dx;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= EPSILON || Math.abs(cross) > 1e-6 * Math.sqrt(lenSq)) {
      return null;
    }
    const tA = (qpx * dx + qpy * dy) / lenSq;
    const tB = ((bx - x1) * dx + (by - y1) * dy) / lenSq;
    const lo = Math.max(minT, Math.min(tA, tB));
    const hi = Math.min(1, Math.max(tA, tB));
    return lo <= hi ? lo : null;
  }

  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * dy - qpy * dx) / denom;
  if (t >= minT - 1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
    return Math.max(minT, Math.min(1, t));
  }
  return null;
}

/**
 * Compute smallest intersection parameter t in [0, 1] of ray (x1,y1)+t*(dx,dy)
 * against a closed disk (cx, cy, radiusCm). Returns 0 if ray starts inside/on the disk.
 */
export function rayCircleHitT(x1, y1, dx, dy, cx, cy, radiusCm) {
  const fx = x1 - cx;
  const fy = y1 - cy;
  const rSq = radiusCm * radiusCm;
  if (fx * fx + fy * fy <= rSq + 1e-6) {
    return 0;
  }
  const a = dx * dx + dy * dy;
  if (a <= EPSILON) return null;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - rSq;
  const disc = b * b - 4 * a * c;
  if (disc < -1e-6) return null;
  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  if (t1 >= -1e-9 && t1 <= 1 + 1e-9) return Math.max(0, Math.min(1, t1));
  if (t2 >= -1e-9 && t2 <= 1 + 1e-9) return 0;
  return null;
}

/**
 * Return true if closed segment (x1,y1)->(x2,y2) intersects or touches circle (cx, cy, radiusCm).
 */
export function segmentIntersectsCircleCm(x1, y1, x2, y2, cx, cy, radiusCm) {
  return pointToSegmentDistanceCm(cx, cy, x1, y1, x2, y2) <= radiusCm + 1e-6;
}

/**
 * Return true if segment (x1,y1)->(x2,y2) exits the non-convex outerShell polygon.
 */
export function segmentCrossesOuterShellCm(x1, y1, x2, y2, outerShell) {
  if (!Array.isArray(outerShell) || outerShell.length < 3) return false;
  if (!pointInPolygonCm(x1, y1, outerShell) || !pointInPolygonCm(x2, y2, outerShell)) {
    return true;
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const hits = [0, 1];
  for (let i = 0; i < outerShell.length; i += 1) {
    const a = outerShell[i];
    const b = outerShell[(i + 1) % outerShell.length];
    const t = raySegmentHitT(x1, y1, dx, dy, a[0], a[1], b[0], b[1], 0);
    if (t !== null) hits.push(t);
  }
  hits.sort((u, v) => u - v);
  for (let i = 1; i < hits.length; i += 1) {
    const mid = (hits[i - 1] + hits[i]) / 2;
    if (hits[i] - hits[i - 1] > 1e-6) {
      if (!pointInPolygonCm(x1 + mid * dx, y1 + mid * dy, outerShell)) {
        return true;
      }
    }
  }
  return false;
}

function findOriginBlockerKind(ox, oy, outerShell, solids, smokes) {
  if (outerShell && !pointInPolygonCm(ox, oy, outerShell)) {
    return 'shell';
  }
  for (const solid of solids) {
    if (pointInPolygonCm(ox, oy, solid.poly)) {
      return solid.kind;
    }
  }
  for (const s of smokes) {
    const cx = s.centerCm ? s.centerCm[0] : s.x;
    const cy = s.centerCm ? s.centerCm[1] : s.y;
    const r = s.radiusCm ?? s.r ?? 0;
    if (r > 0 && Math.hypot(ox - cx, oy - cy) <= r + 1e-6) {
      return 'smoke';
    }
  }
  return null;
}

/**
 * Clip a single ray (originCm -> originCm + [dx, dy]) against:
 * - non-convex outerShell polygon
 * - interior obstacle rects/polygons
 * - active temporary barrier walls
 * - active smoke circles (if observer is inside any smoke, returns t = 0)
 *
 * @param {[number, number]} originCm
 * @param {number} dx
 * @param {number} dy
 * @param {{
 *   outerShell?: number[][] | null,
 *   obstacles?: Array<{ minX: number, maxX: number, minY: number, maxY: number } | number[][]>,
 *   barriers?: Array<{ fromCm?: number[], toCm?: number[], from?: number[], to?: number[], thicknessCm?: number } | number[][]>,
 *   smokes?: Array<{ centerCm?: number[], x?: number, y?: number, radiusCm?: number, r?: number }>
 * }} [options]
 * @returns {{ t: number, hitKind: string, endCm: [number, number] }}
 */
export function clipRayAgainstWorldCm(originCm, dx, dy, options = {}) {
  const [ox, oy] = originCm;
  const outerShell = options.outerShell ?? null;
  const smokes = options.smokes ?? [];
  const solids = normalizeObstaclePolygons(options.obstacles, options.barriers);

  const originBlocker = findOriginBlockerKind(ox, oy, outerShell, solids, smokes);
  if (originBlocker !== null) {
    return { t: 0, hitKind: originBlocker, endCm: [ox, oy] };
  }

  let bestT = 1;
  let hitKind = 'range';

  // 1) Non-convex outer shell boundary edges
  if (Array.isArray(outerShell) && outerShell.length >= 3) {
    for (let i = 0; i < outerShell.length; i += 1) {
      const a = outerShell[i];
      const b = outerShell[(i + 1) % outerShell.length];
      const t = raySegmentHitT(ox, oy, dx, dy, a[0], a[1], b[0], b[1], 1e-6);
      if (t !== null && t < bestT) {
        bestT = t;
        hitKind = 'shell';
      }
    }
  }

  // 2) Interior obstacle polygons and active temporary barriers (corners/tangents block)
  for (const solid of solids) {
    const poly = solid.poly;
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const t = raySegmentHitT(ox, oy, dx, dy, a[0], a[1], b[0], b[1], 0);
      if (t !== null && t < bestT) {
        bestT = t;
        hitKind = solid.kind;
      }
    }
  }

  // 3) Active smoke circles
  for (const s of smokes) {
    const cx = s.centerCm ? s.centerCm[0] : s.x;
    const cy = s.centerCm ? s.centerCm[1] : s.y;
    const r = s.radiusCm ?? s.r ?? 0;
    if (r <= 0) continue;
    const t = rayCircleHitT(ox, oy, dx, dy, cx, cy, r);
    if (t !== null && t < bestT) {
      bestT = t;
      hitKind = 'smoke';
    }
  }

  const clampedT = Math.max(0, Math.min(1, bestT));
  return {
    t: clampedT,
    hitKind,
    endCm: [ox + dx * clampedT, oy + dy * clampedT],
  };
}

/**
 * Determine whether two world points have unobstructed line-of-sight against
 * non-convex outer shell, interior obstacles, active temporary barriers, and active smokes.
 * Corner tangents are treated conservatively as blocked.
 */
export function hasLineOfSightCm(p1Cm, p2Cm, options = {}) {
  const dx = p2Cm[0] - p1Cm[0];
  const dy = p2Cm[1] - p1Cm[1];
  const hit = clipRayAgainstWorldCm(p1Cm, dx, dy, options);
  if (hit.t < 1 - 1e-6) return false;
  if (options.outerShell && segmentCrossesOuterShellCm(p1Cm[0], p1Cm[1], p2Cm[0], p2Cm[1], options.outerShell)) {
    return false;
  }
  return true;
}

function wrapAngleRad(angle) {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Compute an exact clipped sight cone polygon in world cm against:
 * - non-convex outer shell polygon
 * - interior obstacle rects/polygons
 * - active temporary barrier walls
 * - active smoke circles (returns empty blocked cone if observer is inside smoke)
 *
 * Casts rays along cone boundaries, uniform subdivisions, every occluder vertex +-eps,
 * and every smoke tangent +-eps, sorted by angle.
 *
 * @param {[number, number]} originCm
 * @param {number} aimRad
 * @param {{
 *   halfAngleRad?: number,
 *   maxRangeCm?: number,
 *   samples?: number,
 *   outerShell?: number[][] | null,
 *   obstacles?: Array<{ minX: number, maxX: number, minY: number, maxY: number } | number[][]>,
 *   barriers?: Array<{ fromCm?: number[], toCm?: number[], from?: number[], to?: number[], thicknessCm?: number } | number[][]>,
 *   smokes?: Array<{ centerCm?: number[], x?: number, y?: number, radiusCm?: number, r?: number }>
 * }} [options]
 * @returns {{ origin: [number, number], polygon: number[][], rays: Array<{ angleRad: number, t: number, endCm: [number, number], hitKind: string }>, blocked: boolean }}
 */
export function clipSightConeCm(originCm, aimRad, options = {}) {
  const [ox, oy] = originCm;
  const halfAngleRad = options.halfAngleRad ?? (7 * Math.PI) / 180;
  const maxRangeCm = options.maxRangeCm ?? 3600;
  const samples = Math.max(4, options.samples ?? 24);
  const outerShell = options.outerShell ?? null;
  const smokes = options.smokes ?? [];
  const solids = normalizeObstaclePolygons(options.obstacles, options.barriers);

  // If observer stands outside shell, inside a solid, or inside an active smoke: draw no outward cone
  if (findOriginBlockerKind(ox, oy, outerShell, solids, smokes) !== null) {
    return { origin: [ox, oy], polygon: [], rays: [], blocked: true };
  }

  const rawOffsets = [];
  const addOffset = (rel) => {
    if (rel >= -halfAngleRad - 1e-6 && rel <= halfAngleRad + 1e-6) {
      rawOffsets.push(Math.max(-halfAngleRad, Math.min(halfAngleRad, rel)));
    }
  };

  // Uniform cone subdivisions including exact boundaries and centerline
  for (let i = 0; i <= samples; i += 1) {
    const frac = i / samples;
    addOffset(-halfAngleRad + frac * 2 * halfAngleRad);
  }
  addOffset(0);

  const angleEps = 1e-4;
  const addVertexAngles = (poly) => {
    for (const pt of poly) {
      const rel = wrapAngleRad(Math.atan2(pt[1] - oy, pt[0] - ox) - aimRad);
      if (Math.abs(rel) <= halfAngleRad + angleEps * 2) {
        addOffset(rel - angleEps);
        addOffset(rel);
        addOffset(rel + angleEps);
      }
    }
  };

  if (Array.isArray(outerShell) && outerShell.length >= 3) {
    addVertexAngles(outerShell);
  }
  for (const solid of solids) {
    addVertexAngles(solid.poly);
  }
  for (const s of smokes) {
    const cx = s.centerCm ? s.centerCm[0] : s.x;
    const cy = s.centerCm ? s.centerCm[1] : s.y;
    const r = s.radiusCm ?? s.r ?? 0;
    if (r <= 0) continue;
    const dist = Math.hypot(cx - ox, cy - oy);
    if (dist > r && dist - r <= maxRangeCm) {
      const centerRel = wrapAngleRad(Math.atan2(cy - oy, cx - ox) - aimRad);
      const tangentSpread = Math.asin(Math.min(1, r / dist));
      for (const base of [centerRel - tangentSpread, centerRel, centerRel + tangentSpread]) {
        const wrapped = wrapAngleRad(base);
        if (Math.abs(wrapped) <= halfAngleRad + angleEps * 2) {
          addOffset(wrapped - angleEps);
          addOffset(wrapped);
          addOffset(wrapped + angleEps);
        }
      }
    }
  }

  rawOffsets.sort((a, b) => a - b);
  const uniqueOffsets = [];
  for (const off of rawOffsets) {
    if (uniqueOffsets.length === 0 || off - uniqueOffsets[uniqueOffsets.length - 1] > 1e-6) {
      uniqueOffsets.push(off);
    }
  }

  const rays = uniqueOffsets.map((rel) => {
    const angleRad = aimRad + rel;
    const dx = Math.cos(angleRad) * maxRangeCm;
    const dy = Math.sin(angleRad) * maxRangeCm;
    const hit = clipRayAgainstWorldCm(originCm, dx, dy, options);
    return {
      angleRad,
      t: hit.t,
      endCm: hit.endCm,
      hitKind: hit.hitKind,
    };
  });

  const polygon = [[ox, oy]];
  for (let i = 0; i < rays.length; i += 1) {
    const pt = rays[i].endCm;
    if (i > 0 && Array.isArray(outerShell) && outerShell.length >= 3) {
      const prev = rays[i - 1].endCm;
      const midX = (prev[0] + pt[0]) / 2;
      const midY = (prev[1] + pt[1]) / 2;
      if (!pointInPolygonCm(midX, midY, outerShell)) {
        // Concave shell corner between adjacent rays: snap intermediate boundary point onto nearest shell vertex
        let bestVertex = null;
        let bestDist = Infinity;
        for (const v of outerShell) {
          const d = Math.hypot(v[0] - midX, v[1] - midY);
          if (d < bestDist) {
            bestDist = d;
            bestVertex = v;
          }
        }
        if (bestVertex) {
          polygon.push([bestVertex[0], bestVertex[1]]);
        }
      }
    }
    polygon.push(pt);
  }
  return {
    origin: [ox, oy],
    polygon,
    rays,
    blocked: false,
  };
}
