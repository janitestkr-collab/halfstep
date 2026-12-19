/**
 * Static offscreen architectural base layer (§5 & §7).
 * - In fiction mode: renders the shared Apple Pro x Shapr3D orthographic architectural CAD plan
 *   (exterior #F5F5F7, walkable floor #FFFFFF, solid poche #E3E4E7, 1.6px outer cut + 0.7px inner
 *   double line, 1px thresholds/seams, 6px 45-deg elevation hatches, 0.75px site outlines,
 *   spawn barrier dashed lines unlocked at t >= 0, 5-7 primary callouts + secondary on zoom,
 *   displayMapName mapping, and 10m CAD scale bar with 5m midpoint tick).
 * - In local mode (mapDef === null): renders empirical monochrome 2m-bin movement footprint only
 *   (>= 3 distinct rounds in 3 tiers: 3-5, 6-11, 12+; shared edges merged between orthogonally
 *   adjacent bins only; zero fabricated walls, sites, barriers, or labels; empty space labeled
 *   "Unobserved").
 */

import { displayMapName } from '../fiction/avenues.mjs';

const UI_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
const BIN_SIZE_CM = 200;

const EMPIRICAL_TIER_FILLS = Object.freeze([
  null,
  '#EBEBEF', // Tier 1: 3-5 distinct rounds
  '#DCDCE2', // Tier 2: 6-11 distinct rounds
  '#C8C8D0', // Tier 3: 12+ distinct rounds
]);

const SECONDARY_ZOOM_LABELS = Object.freeze({
  quarry: Object.freeze([
    Object.freeze({ text: 'South Steps', x: 6000, y: 1460 }),
    Object.freeze({ text: 'East Corridor', x: 9300, y: 4950 }),
  ]),
  foundry: Object.freeze([
    Object.freeze({ text: 'West Furnace', x: 3950, y: 4900 }),
    Object.freeze({ text: 'East Furnace', x: 6800, y: 4100 }),
  ]),
  canal: Object.freeze([
    Object.freeze({ text: 'West Pier', x: 4150, y: 4800 }),
    Object.freeze({ text: 'East Pier', x: 7100, y: 4800 }),
  ]),
});

/**
 * Map distinct round count to an empirical footprint tier:
 * 0 (< 3 rounds, excluded), 1 (3-5), 2 (6-11), 3 (12+).
 *
 * @param {number} rounds
 * @returns {0 | 1 | 2 | 3}
 */
export function classifyFootprintTier(rounds) {
  const n = Number(rounds);
  if (!Number.isFinite(n) || n < 3) return 0;
  if (n <= 5) return 1;
  if (n <= 11) return 2;
  return 3;
}

/**
 * Filter 2m empirical bins (>= 3 distinct rounds) and emit only exposed perimeter edges,
 * merging shared borders between orthogonally adjacent bins while preserving diagonal breaks
 * and interior holes.
 *
 * @param {Array<{ xCm: number, yCm: number, rounds?: number }> | null | undefined} bins2m
 * @returns {{
 *   cells: Array<{ xCm: number, yCm: number, rounds: number, tier: 1 | 2 | 3 }>,
 *   edges: Array<{ x1: number, y1: number, x2: number, y2: number }>
 * }}
 */
export function buildMergedEmpiricalEdges(bins2m) {
  const cells = [];
  const edges = [];
  if (!Array.isArray(bins2m) || bins2m.length === 0) {
    return { cells, edges };
  }

  const occupied = new Map();
  for (const bin of bins2m) {
    if (!bin || !Number.isFinite(bin.xCm) || !Number.isFinite(bin.yCm)) continue;
    const tier = classifyFootprintTier(bin.rounds ?? 0);
    if (tier === 0) continue;
    const xCm = Math.round(bin.xCm);
    const yCm = Math.round(bin.yCm);
    const key = `${xCm}:${yCm}`;
    const existing = occupied.get(key);
    if (!existing || (bin.rounds ?? 0) > existing.rounds) {
      occupied.set(key, { xCm, yCm, rounds: Number(bin.rounds ?? 0), tier });
    }
  }

  for (const cell of occupied.values()) {
    cells.push(cell);
    const { xCm, yCm } = cell;
    // North edge (y + 200)
    if (!occupied.has(`${xCm}:${yCm + BIN_SIZE_CM}`)) {
      edges.push({ x1: xCm, y1: yCm + BIN_SIZE_CM, x2: xCm + BIN_SIZE_CM, y2: yCm + BIN_SIZE_CM });
    }
    // South edge (y)
    if (!occupied.has(`${xCm}:${yCm - BIN_SIZE_CM}`)) {
      edges.push({ x1: xCm, y1: yCm, x2: xCm + BIN_SIZE_CM, y2: yCm });
    }
    // West edge (x)
    if (!occupied.has(`${xCm - BIN_SIZE_CM}:${yCm}`)) {
      edges.push({ x1: xCm, y1: yCm, x2: xCm, y2: yCm + BIN_SIZE_CM });
    }
    // East edge (x + 200)
    if (!occupied.has(`${xCm + BIN_SIZE_CM}:${yCm}`)) {
      edges.push({ x1: xCm + BIN_SIZE_CM, y1: yCm, x2: xCm + BIN_SIZE_CM, y2: yCm + BIN_SIZE_CM });
    }
  }

  return { cells, edges };
}

function tracePolyPath(ctx, pts, camera) {
  if (!Array.isArray(pts) || pts.length === 0) return;
  const p0 = camera.worldToScreen(pts[0][0], pts[0][1]);
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i += 1) {
    const p = camera.worldToScreen(pts[i][0], pts[i][1]);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

function tracePoly(ctx, pts, camera) {
  if (!Array.isArray(pts) || pts.length === 0) return;
  ctx.beginPath();
  tracePolyPath(ctx, pts, camera);
}

function traceRectWorld(ctx, rect, camera) {
  const [rx, ry, rw, rh] = rect;
  const tl = camera.worldToScreen(rx, ry + rh);
  const br = camera.worldToScreen(rx + rw, ry);
  const w = br.x - tl.x;
  const h = br.y - tl.y;
  ctx.rect(tl.x, tl.y, w, h);
  return { x: tl.x, y: tl.y, w, h };
}

function drawElevationHatch(ctx, rect, camera) {
  const [rx, ry, rw, rh] = rect;
  const tl = camera.worldToScreen(rx, ry + rh);
  const br = camera.worldToScreen(rx + rw, ry);
  const w = br.x - tl.x;
  const h = br.y - tl.y;
  if (w < 4 || h < 4) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(tl.x, tl.y, w, h);
  ctx.clip();

  // Exact 6px pitch 45-degree architectural elevation hatching (§5)
  const pitch = 6;
  ctx.strokeStyle = '#C7C7CC';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  for (let d = -h; d <= w + h; d += pitch) {
    ctx.moveTo(tl.x + d, tl.y);
    ctx.lineTo(tl.x + d - h, tl.y + h);
  }
  ctx.stroke();
  ctx.restore();
}

function drawSitePlate(ctx, detail, camera) {
  const isSite = detail.role === 'site';
  const fillColor = isSite ? '#F6F6F9' : '#FAFAFC';
  const strokeColor = isSite ? '#9E9EA6' : '#DCDCE0';
  const lineWidth = isSite ? 0.75 : 0.7;

  ctx.save();
  ctx.beginPath();
  if (Array.isArray(detail.polygon) && detail.polygon.length >= 3) {
    tracePolyPath(ctx, detail.polygon, camera);
  } else if (Array.isArray(detail.rect)) {
    traceRectWorld(ctx, detail.rect, camera);
  }
  if (Array.isArray(detail.cutout) && detail.cutout.length === 4) {
    // Carve interior structural cutout cleanly out of site plate fill (§5)
    traceRectWorld(ctx, detail.cutout, camera);
    ctx.fillStyle = fillColor;
    ctx.fill('evenodd');
  } else {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = lineWidth;
  if (Array.isArray(detail.polygon) && detail.polygon.length >= 3) {
    tracePoly(ctx, detail.polygon, camera);
    ctx.stroke();
  } else if (Array.isArray(detail.rect)) {
    ctx.beginPath();
    traceRectWorld(ctx, detail.rect, camera);
    ctx.stroke();
  }
  ctx.restore();
}

function projectSegmentWithNormal(detail, camera, offsetPx) {
  const a = camera.worldToScreen(detail.from[0], detail.from[1]);
  const b = camera.worldToScreen(detail.to[0], detail.to[1]);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return null;
  return {
    a,
    b,
    len,
    nx: (-dy / len) * offsetPx,
    ny: (dx / len) * offsetPx,
  };
}

function drawBarrierLine(ctx, detail, camera, locked) {
  const seg = projectSegmentWithNormal(detail, camera, 1.4);
  if (!seg) return;
  const { a, b, len, nx, ny } = seg;

  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = locked ? '#8E8E93' : '#C4C4CA';
  ctx.lineWidth = 0.9;

  // Non-flashing double dashed architectural barrier line (§5)
  ctx.beginPath();
  ctx.moveTo(a.x + nx, a.y + ny);
  ctx.lineTo(b.x + nx, b.y + ny);
  ctx.moveTo(a.x - nx, a.y - ny);
  ctx.lineTo(b.x - nx, b.y - ny);
  ctx.stroke();

  // Lock mark appears only before barrier drops (t < 0); unlocked cleanly at t >= 0
  if (locked && len >= 18) {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    ctx.setLineDash([]);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#515154';
    ctx.lineWidth = 1;
    ctx.fillRect(mx - 3, my - 3, 6, 6);
    ctx.strokeRect(mx - 3, my - 3, 6, 6);
  }
  ctx.restore();
}

function drawThresholdSeam(ctx, detail, camera) {
  const seg = projectSegmentWithNormal(detail, camera, 2.5);
  if (!seg) return;
  const { a, b, nx, ny } = seg;

  ctx.save();
  ctx.strokeStyle = detail.kind === 'groove' ? '#D2D2D7' : '#A8A8AE';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  if (detail.kind === 'threshold') {
    ctx.moveTo(a.x - nx, a.y - ny);
    ctx.lineTo(a.x + nx, a.y + ny);
    ctx.moveTo(b.x - nx, b.y - ny);
    ctx.lineTo(b.x + nx, b.y + ny);
  }
  ctx.stroke();
  ctx.restore();
}

function drawInteriorBlock(ctx, block, camera) {
  if (!Array.isArray(block) || block.length < 3) return;
  const screenPts = block.map((pt) => camera.worldToScreen(pt[0], pt[1]));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of screenPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(screenPts[0].x, screenPts[0].y);
  for (let i = 1; i < screenPts.length; i += 1) {
    ctx.lineTo(screenPts[i].x, screenPts[i].y);
  }
  ctx.closePath();

  // Solid poche #E3E4E7 + 1.6px crisp outer architectural cut line (§5)
  ctx.fillStyle = '#E3E4E7';
  ctx.fill();
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 4;
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#1D1D1F';
  ctx.stroke();

  // 0.7px inner double line inset cleanly when block is large enough to read
  const bw = maxX - minX;
  const bh = maxY - minY;
  const inset = 2.6;
  if (bw > inset * 3.5 && bh > inset * 3.5) {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const sx = (bw - inset * 2) / bw;
    const sy = (bh - inset * 2) / bh;
    ctx.beginPath();
    for (let i = 0; i < screenPts.length; i += 1) {
      const ix = cx + (screenPts[i].x - cx) * sx;
      const iy = cy + (screenPts[i].y - cy) * sy;
      if (i === 0) ctx.moveTo(ix, iy);
      else ctx.lineTo(ix, iy);
    }
    ctx.closePath();
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = '#86868B';
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw the shared 10m CAD scale bar (with 5m midpoint tick) from `camera.scaleBar10mPx()`.
 * Returns the screen bounding box so label collision avoidance can reserve it.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {any} camera
 * @param {number} width
 * @param {number} height
 * @param {{ align?: 'left' | 'right', bottomOffset?: number }} [options]
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export function drawScaleBar10m(ctx, camera, width, height, options = {}) {
  const barLen = camera.scaleBar10mPx();
  if (!Number.isFinite(barLen) || barLen < 20 || barLen > width * 0.42) {
    return null;
  }

  const align = options.align === 'left' ? 'left' : 'right';
  const bottomOffset = options.bottomOffset ?? 22;
  const marginX = 24;
  const sx = align === 'left' ? marginX : Math.max(marginX, width - marginX - barLen - 4);
  const sy = height - bottomOffset;

  ctx.save();
  ctx.strokeStyle = '#515154';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  // End ticks (0 m and 10 m) + main horizontal rule
  ctx.moveTo(sx, sy - 5);
  ctx.lineTo(sx, sy);
  ctx.lineTo(sx + barLen, sy);
  ctx.lineTo(sx + barLen, sy - 5);
  // 5 m midpoint tick (§5)
  const midX = sx + barLen / 2;
  ctx.moveTo(midX, sy - 3.5);
  ctx.lineTo(midX, sy);
  ctx.stroke();

  ctx.font = `500 12px ${UI_FONT_FAMILY}`;
  ctx.fillStyle = '#515154';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('10 m', sx + barLen / 2, sy - 6);

  if (barLen >= 68) {
    ctx.textAlign = 'left';
    ctx.fillText('0', sx - 1, sy - 6);
  }
  ctx.restore();

  return {
    x: sx - 6,
    y: sy - 22,
    w: barLen + 12,
    h: 26,
  };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function chooseNudgedLabelPosition(cx, cy, w, h, width, height, avoidBoxes, obstacleBoxes) {
  const makeBox = (x, y) => ({ x: x - w / 2, y: y - h / 2, w, h });
  const scorePos = (x, y, dist) => {
    const box = makeBox(x, y);
    const outOfBounds = box.x < 8 || box.y < 8 || box.x + box.w > width - 8 || box.y + box.h > height - 8;
    let score = outOfBounds ? 1000 : 0;
    for (const occ of avoidBoxes) {
      if (rectsOverlap(box, occ)) score += 200;
    }
    for (const obs of obstacleBoxes) {
      if (rectsOverlap(box, obs)) score += 18;
    }
    return { x, y, box, score: score + dist * 0.05, clear: score === 0 };
  };

  let best = scorePos(cx, cy, 0);
  if (best.clear) return best;

  const rings = [18, 28, 40, 54, 68];
  const dirs = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
    [0.75, -0.75],
    [-0.75, -0.75],
    [0.75, 0.75],
    [-0.75, 0.75],
  ];
  for (const r of rings) {
    for (const [ux, uy] of dirs) {
      const cand = scorePos(cx + ux * r, cy + uy * r, r);
      if (cand.score < best.score) {
        best = cand;
        if (cand.clear) return best;
      }
    }
  }
  return best;
}

/**
 * Draw static architectural zone callouts on their own collision-aware layer so active
 * actor and spike symbols never overlap map labels (e.g. Upper Bridge, A Bay, Central Sluice, South Dock).
 */
export function drawFictionMapLabels(ctx, mapDef, camera, width, height, options = {}) {
  if (!ctx || !mapDef) return [];
  const mode = options.mode ?? 'fiction';
  const zoom = camera.getState().zoom ?? 1;
  const avoidBoxes = [...(options.avoidBoxes ?? [])];
  const obstacleBoxes = options.obstacleBoxes ?? [];
  const placedBoxes = [];

  const entries = [];
  for (const label of mapDef.labels ?? []) {
    if (label.role === 'secondary' && zoom < 1.35) continue;
    if (label.role === 'title' && options.showTitle === false) continue;
    const lx = label.x;
    const ly = (width < 460 && mapDef.id === 'quarry' && label.text === 'North Fork')
      ? 7920
      : label.y;
    const text = label.role === 'title'
      ? (displayMapName(mode, mapDef.id) || label.text)
      : label.text;
    entries.push({ x: lx, y: ly, text, role: label.role ?? 'zone' });
  }
  if (zoom >= 1.35) {
    for (const extra of SECONDARY_ZOOM_LABELS[mapDef.id] ?? []) {
      entries.push({ x: extra.x, y: extra.y, text: extra.text, role: 'secondary-extra' });
    }
  }

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const item of entries) {
    const pt = camera.worldToScreen(item.x, item.y);
    let font;
    let fillStyle;
    let textH = 14;
    if (item.role === 'title') {
      font = `600 13px ${UI_FONT_FAMILY}`;
      fillStyle = '#1D1D1F';
      textH = 16;
    } else if (item.role === 'site') {
      font = `600 12px ${UI_FONT_FAMILY}`;
      fillStyle = '#5A5A5E';
    } else if (item.role === 'secondary-extra') {
      font = `500 12px ${UI_FONT_FAMILY}`;
      fillStyle = '#8E8E93';
    } else {
      font = `500 12px ${UI_FONT_FAMILY}`;
      fillStyle = '#6E6E73';
    }

    ctx.font = font;
    const textW = ctx.measureText(item.text).width;
    const boxW = textW + 8;
    const boxH = textH + 6;
    const placed = avoidBoxes.length > 0
      ? chooseNudgedLabelPosition(pt.x, pt.y, boxW, boxH, width, height, avoidBoxes, obstacleBoxes)
      : { x: pt.x, y: pt.y, box: { x: pt.x - boxW / 2, y: pt.y - boxH / 2, w: boxW, h: boxH } };

    if (placed.x !== pt.x || placed.y !== pt.y) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineJoin = 'round';
      ctx.strokeText(item.text, placed.x, placed.y);
    }
    ctx.fillStyle = fillStyle;
    ctx.fillText(item.text, placed.x, placed.y);

    avoidBoxes.push(placed.box);
    placedBoxes.push(placed.box);
    if (Array.isArray(options.occupiedBoxes)) {
      options.occupiedBoxes.push(placed.box);
    }
  }
  ctx.restore();
  return placedBoxes;
}

/**
 * Draw the shared Quarry / Foundry / Harbor (`canal`) CAD architectural base layer onto a 2D context.
 * Preserves the exact 5-argument signature `(ctx, mapDef, camera, width, height)`.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {any} mapDef
 * @param {any} camera
 * @param {number} width
 * @param {number} height
 * @param {{
 *   tMs?: number,
 *   mode?: string,
 *   showTitle?: boolean,
 *   showScaleBar?: boolean,
 *   scaleBarAlign?: 'left' | 'right',
 * }} [options]
 */
export function drawFictionBase(ctx, mapDef, camera, width, height, options = {}) {
  ctx.save();
  // Exterior negative space (#F5F5F7)
  ctx.fillStyle = '#F5F5F7';
  ctx.fillRect(0, 0, width, height);

  if (!mapDef) {
    ctx.restore();
    return;
  }

  const camState = camera.getState();
  const scalePxPerCm = camState.scalePxPerCm ?? 0.05;
  const zoom = camState.zoom ?? 1;
  const wallPx = Math.max(3.5, Math.min(7.5, (mapDef.wallThicknessCm ?? 160) * scalePxPerCm * 0.45));
  const barrierLocked = (options.tMs ?? 0) < 0;
  const mode = options.mode ?? 'fiction';

  // 1) Outer architectural cut wall (1.6px outer cut + solid poche #E3E4E7) + crisp white walkable floor
  tracePoly(ctx, mapDef.outerShell, camera);
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 4;
  ctx.lineWidth = wallPx * 2 + 3.2;
  ctx.strokeStyle = '#1D1D1F';
  ctx.stroke();

  ctx.lineWidth = wallPx * 2;
  ctx.strokeStyle = '#E3E4E7';
  ctx.stroke();

  // Fill exact walkable floor silhouette (#FFFFFF) without shrinking playable bounds
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // 0.7px inner architectural double line along exact interior perimeter (§5)
  ctx.lineWidth = 0.7;
  ctx.strokeStyle = '#6E6E73';
  ctx.stroke();

  // 2) Floor details clipped inside walkable outerShell
  ctx.save();
  tracePoly(ctx, mapDef.outerShell, camera);
  ctx.clip();

  const details = mapDef.details ?? [];
  for (const detail of details) {
    if (detail.kind === 'plate') {
      drawSitePlate(ctx, detail, camera);
    } else if (detail.kind === 'hatch' && Array.isArray(detail.rect)) {
      drawElevationHatch(ctx, detail.rect, camera);
    } else if (detail.kind === 'steps') {
      ctx.save();
      ctx.strokeStyle = '#B8B8BE';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < detail.count; i += 1) {
        const a = camera.worldToScreen(detail.from[0] + detail.dir[0] * i, detail.from[1] + detail.dir[1] * i);
        const b = camera.worldToScreen(detail.to[0] + detail.dir[0] * i, detail.to[1] + detail.dir[1] * i);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.restore();
    } else if (detail.kind === 'groove' || detail.kind === 'threshold') {
      drawThresholdSeam(ctx, detail, camera);
    } else if (detail.kind === 'dashed') {
      drawBarrierLine(ctx, detail, camera, barrierLocked);
    }
  }
  ctx.restore();

  // 3) Interior structural wall blocks (solid poche #E3E4E7, 1.6px outer cut, 0.7px inner double line)
  for (const block of mapDef.interiorBlocks ?? []) {
    drawInteriorBlock(ctx, block, camera);
  }

  // Secondary structural linings (e.g. Foundry double-skin refractory linings, clearer on zoom)
  for (const detail of details) {
    if (detail.kind === 'lining' && Array.isArray(detail.rect)) {
      ctx.save();
      ctx.beginPath();
      traceRectWorld(ctx, detail.rect, camera);
      ctx.strokeStyle = zoom >= 1.2 ? '#8E8E93' : '#B4B4BA';
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4) Primary architectural zone callouts (drawn here only when drawLabels !== false)
  if (options.drawLabels !== false) {
    drawFictionMapLabels(ctx, mapDef, camera, width, height, {
      mode,
      showTitle: options.showTitle !== false,
    });
  }

  // 5) 10 m CAD architectural scale bar with 5 m midpoint tick
  if (options.showScaleBar !== false) {
    drawScaleBar10m(ctx, camera, width, height, { align: options.scaleBarAlign ?? 'right' });
  }

  ctx.restore();
}

/**
 * Local-mode monochrome empirical 2m-bin movement footprint (§5 & §7).
 * - Renders only bins visited by >= 3 distinct rounds in 3 calm neutral tiers (3-5, 6-11, 12+).
 * - Merges shared borders between orthogonally adjacent bins only (never fills diagonals/holes).
 * - Zero fabricated walls, sites, barriers, elevation hatches, or synthetic callouts.
 * - Labels empty space "Unobserved" and preserves raw local catalog map name.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{ xCm: number, yCm: number, rounds?: number }>} bins2m
 * @param {any} camera
 * @param {number} width
 * @param {number} height
 * @param {{
 *   mapName?: string | null,
 *   showScaleBar?: boolean,
 *   scaleBarAlign?: 'left' | 'right',
 * }} [options]
 */
export function drawEmpiricalFootprint(ctx, bins2m, camera, width, height, options = {}) {
  ctx.save();
  ctx.fillStyle = '#F5F5F7';
  ctx.fillRect(0, 0, width, height);

  const { cells, edges } = buildMergedEmpiricalEdges(bins2m);

  // Fill occupied 2m cells in 3 distinct monochrome tiers
  for (const cell of cells) {
    const tl = camera.worldToScreen(cell.xCm, cell.yCm + BIN_SIZE_CM);
    const br = camera.worldToScreen(cell.xCm + BIN_SIZE_CM, cell.yCm);
    ctx.fillStyle = EMPIRICAL_TIER_FILLS[cell.tier] ?? '#EBEBEF';
    ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
  }

  // Stroke merged perimeter edges only (shared borders between adjacent bins omitted)
  if (edges.length > 0) {
    ctx.strokeStyle = '#9E9EA6';
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    for (const e of edges) {
      const a = camera.worldToScreen(e.x1, e.y1);
      const b = camera.worldToScreen(e.x2, e.y2);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }

  // Raw local catalog map title (never remapped to Harbor)
  if (options.mapName) {
    ctx.font = `600 13px ${UI_FONT_FAMILY}`;
    ctx.fillStyle = '#1D1D1F';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(displayMapName('local', options.mapName), 24, 18);
  }

  // Label empty space "Unobserved" (§5)
  ctx.font = `500 12px ${UI_FONT_FAMILY}`;
  ctx.fillStyle = '#6E6E73';
  if (cells.length === 0) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Unobserved', width / 2, height / 2);
  } else {
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('Unobserved', width - 24, 18);
  }

  // Shared 10 m scale bar parity for local empirical view (§5)
  if (options.showScaleBar !== false) {
    drawScaleBar10m(ctx, camera, width, height, { align: options.scaleBarAlign ?? 'right' });
  }

  ctx.restore();
}
