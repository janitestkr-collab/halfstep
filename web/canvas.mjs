/**
 * High-craft 60fps Architectural CAD Canvas & Split Compare Renderer (Halfstep v2 §§2, 4-5, 7, 9).
 * - Static offscreen base cached by full map / session / bounds / footprint / DPR / size / camera / layout / barrier-lock key.
 * - Strict 8-layer rendering order:
 *   1) Structural base (fiction CAD or local empirical 2m footprint)
 *   2) Floor-masked 8m origin heatmap (4 density tiers, active hatch, wall-safe leader line, validated cast fan)
 *   3) Deployables & control volumes (trap anchors+crossbar, temp barrier band, open scan fan, smoke core+rim, 4-ray flash)
 *   4) Drill-only +-7 deg clipped sightline wedge (<= 36m, never inside smoke, never fabricated in local/evidence)
 *   5) Movement trails (1-1.4px, 3s all-alive / 8s focal, classifySegment genuine-gap hollow rings + <= 14px wall-clipped stubs, zero gap chords)
 *   6) Combat vectors (2.25px, 1.2s window, damage open ring / kill arrow+cross, rounded-once range)
 *   7) Actors (D1-D5 solid cut triangles, A1-A5 hollow diamonds, 1.2s death cross, spike indicator)
 *   8) 8-direction collision-avoidant >= 12px tabular labels
 * - Equal-scale Split Compare viewports (Left/Right desktop, Top/Bottom mobile) via derived viewport camera
 *   without mutating base camera, faint dashed ghost of left focal actor on paired pane only.
 * - Impact QA (Geometry QA, Calibrated demo r95 circle in fiction only, Withheld 0 markers) & "Your plan" dashed outline.
 * - Zero runtime dependencies; never imports local/ or fiction/drills.mjs directly.
 */

import {
  CELL_SIZE_CM,
  clipSightConeCm,
  clipRayAgainstWorldCm,
  hasLineOfSightCm,
  getMapObstacleRects,
  barrierToPolygonCm,
  displayMapName,
  segmentIntersectsRectCm,
  segmentCrossesOuterShellCm,
  pointInPolygonCm,
} from '../fiction/avenues.mjs';
import {
  classifySegment,
  projectFrame,
  buildEventIndex,
  hasValidXy,
} from './scene.mjs';
import {
  drawFictionBase,
  drawFictionMapLabels,
  drawEmpiricalFootprint,
  drawScaleBar10m,
} from './footprint.mjs';
import {
  indexRoundSamples,
  formatElapsedMs,
} from './cursor.mjs';

const BASE_CACHE_VERSION = 'v2-cad-1';
const UI_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
const SIGHT_HALF_ANGLE_RAD = (7 * Math.PI) / 180;
const SIGHT_MAX_RANGE_CM = 3600;
const GAP_STUB_MAX_PX = 14;
const COMBAT_WINDOW_MS = 1200;

const NON_DIRECTIONAL_OR_REMOTE_ABILITIES = new Set([
  'dark-cover',
  'sky-smoke',
  'ruse',
  'nebula-dissipate',
  'rendezvous',
  'smoke-veil',
  'shroud-orb',
]);

const HEATMAP_TIER_FILLS = Object.freeze([
  null,
  'rgba(29, 29, 31, 0.045)', // Tier 1: (0, 25)%
  'rgba(29, 29, 31, 0.085)', // Tier 2: [25, 50)%
  'rgba(29, 29, 31, 0.135)', // Tier 3: [50, 75)%
  'rgba(29, 29, 31, 0.195)', // Tier 4: [75, 100]%
]);

const WEAPON_SHORT_LABELS = Object.freeze({
  'long-rifle': 'Op',
  operator: 'Op',
  'heavy-lmg': 'Odin',
  odin: 'Odin',
  carbine: 'Carbine',
  sidearm: 'Sidearm',
});

/**
 * Compute canonical world-space cm rectangle for a cell [cx, cy] anchored at bounds.min (P1-8).
 * Accepts either array `[[minX, minY], [maxX, maxY]]` or object `{ min: { x, y }, max: { x, y } }`.
 *
 * @param {[number, number]} cell
 * @param {[[number, number], [number, number]] | { min: { x: number, y: number }, max: { x: number, y: number } }} boundsCm
 * @param {number} [cellSizeCm=CELL_SIZE_CM]
 * @returns {{ rx: number, ry: number, rw: number, rh: number }}
 */
export function computeCellRectCm(cell, boundsCm, cellSizeCm = CELL_SIZE_CM) {
  let minX = 0;
  let minY = 0;
  if (Array.isArray(boundsCm) && Array.isArray(boundsCm[0])) {
    minX = Number(boundsCm[0][0] ?? 0);
    minY = Number(boundsCm[0][1] ?? 0);
  } else if (boundsCm && boundsCm.min) {
    minX = Number(boundsCm.min.x ?? 0);
    minY = Number(boundsCm.min.y ?? 0);
  }
  return {
    rx: minX + cell[0] * cellSizeCm,
    ry: minY + cell[1] * cellSizeCm,
    rw: cellSizeCm,
    rh: cellSizeCm,
  };
}

/**
 * Map origin cell round frequency (`hits / eligible`) into 4 density tiers:
 * 0 (no eligible / 0 hits), 1 (0-25%), 2 (25-50%), 3 (50-75%), 4 (75-100%, upper-inclusive).
 *
 * @param {number} hits
 * @param {number} eligible
 * @returns {0 | 1 | 2 | 3 | 4}
 */
export function computeHeatmapTier(hits, eligible) {
  if (!Number.isFinite(hits) || !Number.isFinite(eligible) || eligible <= 0 || hits <= 0) {
    return 0;
  }
  const pct = (hits / eligible) * 100;
  if (pct < 25) return 1;
  if (pct < 50) return 2;
  if (pct < 75) return 3;
  return 4;
}

/**
 * Compute validated directional sensitivity fan angles in screen radians strictly from
 * observed cast view vectors (P1-8, METHODOLOGY.md §3.1).
 * Suppresses remote/non-directional abilities, near-vertical aim (||v_xy|| < 0.05),
 * degraded/non-ok poses, timestamp reversals, or > 45 deg disagreement.
 *
 * @param {{
 *   casts?: Array<any>,
 *   roundFlags?: string[],
 *   corridorWidthM?: number,
 * }} [params]
 * @returns {{ startScreenRad: number, endScreenRad: number, centerWorldRad: number, spreadDeg: number, lengthCm: number } | null}
 */
export function computeValidatedCastFan({ casts = [], roundFlags = [], corridorWidthM = 4 } = {}) {
  if (Array.isArray(roundFlags) && roundFlags.includes('timestamp_reversal')) {
    return null;
  }
  const bearings = [];
  for (const c of casts) {
    if (!c || c.pose?.q !== 'ok' || !Array.isArray(c.pose?.viewPpm) || c.pose.viewPpm.length < 3) {
      continue;
    }
    const ab = String(c.ability ?? '').toLowerCase();
    if (!ab || NON_DIRECTIONAL_OR_REMOTE_ABILITIES.has(ab)) continue;
    const vx = c.pose.viewPpm[0] / 1_000_000;
    const vy = c.pose.viewPpm[1] / 1_000_000;
    const hNorm = Math.hypot(vx, vy);
    if (!Number.isFinite(hNorm) || hNorm < 0.05) continue;
    bearings.push(Math.atan2(vy, vx));
  }
  if (bearings.length === 0) return null;

  const ref = bearings[0];
  let minOff = 0;
  let maxOff = 0;
  for (let i = 1; i < bearings.length; i += 1) {
    let diff = (bearings[i] - ref) % (2 * Math.PI);
    if (diff > Math.PI) diff -= 2 * Math.PI;
    if (diff <= -Math.PI) diff += 2 * Math.PI;
    if (diff < minOff) minOff = diff;
    if (diff > maxOff) maxOff = diff;
  }
  const spreadRad = maxOff - minOff;
  const spreadDeg = (spreadRad * 180) / Math.PI;
  if (spreadDeg > 45) return null;

  const halfPadRad = Math.max(spreadRad / 2, (12 * Math.PI) / 180);
  const centerWorldRad = ref + (minOff + maxOff) / 2;
  const centerScreenRad = -centerWorldRad;
  const lengthCm = Math.max(0, Math.min(800, Number(corridorWidthM ?? 4) * 100));

  return {
    startScreenRad: centerScreenRad - halfPadRad,
    endScreenRad: centerScreenRad + halfPadRad,
    centerWorldRad,
    spreadDeg,
    lengthCm,
  };
}

/**
 * Compute equal-scale split viewports for Split Compare (Left/Right desktop, Top/Bottom mobile).
 *
 * @param {number} width
 * @param {number} height
 * @param {boolean} [isMobile=false]
 * @returns {{
 *   orientation: 'horizontal' | 'vertical',
 *   divider: { x1: number, y1: number, x2: number, y2: number },
 *   viewports: [
 *     { id: 'left' | 'top', side: 'primary', x: number, y: number, width: number, height: number },
 *     { id: 'right' | 'bottom', side: 'paired', x: number, y: number, width: number, height: number }
 *   ]
 * }}
 */
export function computeSplitViewports(width, height, isMobile = false) {
  const w = Math.max(2, Math.floor(width));
  const h = Math.max(2, Math.floor(height));
  if (isMobile) {
    const halfH = Math.floor(h / 2);
    return {
      orientation: 'vertical',
      divider: { x1: 0, y1: halfH, x2: w, y2: halfH },
      viewports: [
        { id: 'top', side: 'primary', x: 0, y: 0, width: w, height: halfH },
        { id: 'bottom', side: 'paired', x: 0, y: halfH, width: w, height: h - halfH },
      ],
    };
  }
  const halfW = Math.floor(w / 2);
  return {
    orientation: 'horizontal',
    divider: { x1: halfW, y1: 0, x2: halfW, y2: h },
    viewports: [
      { id: 'left', side: 'primary', x: 0, y: 0, width: halfW, height: h },
      { id: 'right', side: 'paired', x: halfW, y: 0, width: w - halfW, height: h },
    ],
  };
}

/**
 * Build a read-only derived viewport camera sharing map bounds, world center, zoom, and north-up
 * orientation with `baseCamera` without mutating `baseCamera` (§7).
 * Ensures identical scale across both panes in Split Compare and exact restoration on exit.
 *
 * @param {any} baseCamera
 * @param {{ width: number, height: number }} viewport
 * @param {number} baseWidth
 * @param {number} baseHeight
 */
export function createDerivedViewportCamera(baseCamera, viewport, baseWidth, baseHeight) {
  const baseState = baseCamera.getState();
  const bounds = baseState.bounds;
  const spanX = Math.max(1, bounds.max.x - bounds.min.x);
  const spanY = Math.max(1, bounds.max.y - bounds.min.y);

  // Derive shared world center directly from the base camera's viewport center
  const worldCenter = baseCamera.screenToWorld(baseWidth / 2, baseHeight / 2);
  const pad = Math.max(12, Math.min(28, Math.floor(Math.min(viewport.width, viewport.height) * 0.06)));
  const availW = Math.max(1, viewport.width - 2 * pad);
  const availH = Math.max(1, viewport.height - 2 * pad);
  const fitScale = Math.min(availW / spanX, availH / spanY);
  const scale = fitScale * (baseState.zoom ?? 1);
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;

  return {
    worldToScreen(xCm, yCm) {
      return {
        x: cx + scale * (xCm - worldCenter.x),
        y: cy + scale * (worldCenter.y - yCm),
      };
    },
    screenToWorld(lx, ly) {
      return {
        x: worldCenter.x + (lx - cx) / scale,
        y: worldCenter.y - (ly - cy) / scale,
      };
    },
    mmToScreen(xyMm) {
      return {
        x: cx + scale * (xyMm[0] / 10 - worldCenter.x),
        y: cy + scale * (worldCenter.y - xyMm[1] / 10),
      };
    },
    scaleBar10mPx() {
      return 1000 * scale;
    },
    getState() {
      return {
        width: viewport.width,
        height: viewport.height,
        padding: pad,
        zoom: baseState.zoom ?? 1,
        panX: baseState.panX ?? 0,
        panY: baseState.panY ?? 0,
        scalePxPerCm: scale,
        bounds,
      };
    },
  };
}

function shortestAngleDelta(fromRad, toRad) {
  let d = (toRad - fromRad) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Resolve drill-only aim angle in world radians for an actor at timestamp tMs.
 * Supports both `scene.mjs` array `aimKeys` (`[{ player, ms, rad }]`) and
 * `fiction/drills.mjs` object-map `aimKeys` (`{ [playerId]: [{ ms, aimRad }] }`).
 * Returns `null` when unavailable (never fabricates aim in evidence/local modes).
 *
 * @param {any} entry
 * @param {{ id?: string, aimRad?: number | null } | null | undefined} projectedActor
 * @param {number} tMs
 * @returns {number | null}
 */
export function resolveActorAimRad(entry, projectedActor, tMs) {
  if (Number.isFinite(projectedActor?.aimRad)) {
    return projectedActor.aimRad;
  }
  const actorId = projectedActor?.id;
  const rawAimKeys = entry?.aimKeys;
  if (!actorId || !rawAimKeys) return null;

  let keys = null;
  if (Array.isArray(rawAimKeys)) {
    keys = rawAimKeys.filter((k) => k && k.player === actorId && Number.isFinite(k.ms));
  } else if (typeof rawAimKeys === 'object' && Array.isArray(rawAimKeys[actorId])) {
    keys = rawAimKeys[actorId];
  }
  if (!keys || keys.length === 0) return null;

  const readRad = (k) => (Number.isFinite(k.aimRad) ? k.aimRad : (Number.isFinite(k.rad) ? k.rad : null));
  let prev = null;
  let next = null;
  for (const k of keys) {
    const r = readRad(k);
    if (r === null) continue;
    if (k.ms <= tMs) {
      prev = { ms: k.ms, rad: r };
    } else {
      next = { ms: k.ms, rad: r };
      break;
    }
  }
  if (!prev) return null;
  if (!next || prev.ms === tMs || next.ms <= prev.ms) {
    return prev.rad;
  }
  const u = (tMs - prev.ms) / (next.ms - prev.ms);
  return prev.rad + shortestAngleDelta(prev.rad, next.rad) * u;
}

function formatPlayerDisplayName(playerId, actorsById, mode) {
  if (!playerId) return 'Unknown';
  const actor = actorsById?.get(playerId);
  if (actor?.name) return String(actor.name);
  const raw = String(playerId);
  if (mode === 'fiction' && /^[pov]_[a-z]/i.test(raw)) {
    const stripped = raw.slice(2);
    return stripped.charAt(0).toUpperCase() + stripped.slice(1);
  }
  return raw;
}

function formatWeaponDisplayName(source) {
  if (!source) return 'Weapon unknown';
  const key = String(source).trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(WEAPON_SHORT_LABELS, key)) {
    return WEAPON_SHORT_LABELS[key];
  }
  const raw = String(source).trim();
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * Format exact combat vector caption: `killer → victim · range · weapon` (or `hit` when damage).
 * Computes Euclidean planar distance `hypot(dxMm, dyMm) / 1000` rounded ONCE to 1 decimal place (§5).
 *
 * @param {any} ev
 * @param {Map<string, any>} [actorsById]
 * @param {string} [mode='fiction']
 * @returns {string}
 */
export function formatCombatCaption(ev, actorsById = null, mode = 'fiction') {
  const killer = formatPlayerDisplayName(ev?.subject, actorsById, mode);
  const victim = formatPlayerDisplayName(ev?.target, actorsById, mode);
  const weapon = formatWeaponDisplayName(ev?.source);
  const verbSep = ev?.kind === 'kill' ? ' → ' : ' hit ';

  let rangePart = null;
  if (
    Array.isArray(ev?.xy)
    && Array.isArray(ev?.victim)
    && Number.isFinite(ev.xy[0])
    && Number.isFinite(ev.xy[1])
    && Number.isFinite(ev.victim[0])
    && Number.isFinite(ev.victim[1])
  ) {
    const distM = Math.hypot(ev.victim[0] - ev.xy[0], ev.victim[1] - ev.xy[1]) / 1000;
    rangePart = `${distM.toFixed(1)} m`;
  }

  return rangePart
    ? `${killer}${verbSep}${victim} · ${rangePart} · ${weapon}`
    : `${killer}${verbSep}${victim} · ${weapon}`;
}

function createOffscreen(w, h) {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  return null;
}

function hashFootprintBins(bins) {
  if (!Array.isArray(bins) || bins.length === 0) return '0:0';
  let hash = 2166136261;
  for (let i = 0; i < bins.length; i += 1) {
    const b = bins[i];
    const x = Math.round(b?.xCm ?? 0);
    const y = Math.round(b?.yCm ?? 0);
    const r = Math.round(b?.rounds ?? 0);
    hash ^= (x & 0xff);
    hash = Math.imul(hash, 16777619);
    hash ^= ((x >> 8) & 0xff);
    hash = Math.imul(hash, 16777619);
    hash ^= (y & 0xff);
    hash = Math.imul(hash, 16777619);
    hash ^= (r & 0xff);
    hash = Math.imul(hash, 16777619);
  }
  return `${bins.length}:${hash >>> 0}`;
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function tracePolyPath(ctx, pts, cam) {
  if (!Array.isArray(pts) || pts.length === 0) return;
  const p0 = cam.worldToScreen(pts[0][0], pts[0][1]);
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i += 1) {
    const p = cam.worldToScreen(pts[i][0], pts[i][1]);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

function clipWalkableFloor(ctx, mapDef, cam) {
  if (!mapDef || !Array.isArray(mapDef.outerShell) || mapDef.outerShell.length < 3) {
    return false;
  }
  ctx.beginPath();
  tracePolyPath(ctx, mapDef.outerShell, cam);
  for (const block of mapDef.interiorBlocks ?? []) {
    if (Array.isArray(block) && block.length >= 3) {
      tracePolyPath(ctx, block, cam);
    }
  }
  ctx.clip('evenodd');
  return true;
}

function drawHatchedRect(ctx, x, y, w, h, strokeStyle, fillStyle, borderStyle = '#0066CC') {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.fillStyle = fillStyle;
  ctx.fill();
  ctx.clip();

  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 1;
  const step = 9;
  ctx.beginPath();
  for (let d = -h; d <= w + h; d += step) {
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d - h, y + h);
  }
  ctx.stroke();
  ctx.restore();

  if (borderStyle) {
    ctx.save();
    ctx.strokeStyle = borderStyle;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }
}

function beginActorShape(ctx, x, y, size, ring) {
  ctx.save();
  ctx.translate(x, y);
  if (ring) {
    ctx.beginPath();
    ctx.arc(0, 0, size + 3.5, 0, Math.PI * 2);
    ctx.strokeStyle = ring;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

function drawCutTriangle(ctx, x, y, screenAngleRad, { fill = '#1D1D1F', stroke = '#1D1D1F', hollow = false, size = 9, ring = null } = {}) {
  beginActorShape(ctx, x, y, size, ring);
  ctx.rotate(screenAngleRad);
  ctx.beginPath();
  ctx.moveTo(size * 1.15, 0);
  ctx.lineTo(-size * 0.85, -size * 0.72);
  ctx.lineTo(-size * 0.45, 0);
  ctx.lineTo(-size * 0.85, size * 0.72);
  ctx.closePath();
  if (hollow) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  } else {
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }
  ctx.restore();
}

function drawHollowDiamond(ctx, x, y, { stroke = '#1D1D1F', size = 8.5, dashed = false, ring = null } = {}) {
  beginActorShape(ctx, x, y, size, ring);
  if (dashed) ctx.setLineDash([3, 2]);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size, 0);
  ctx.lineTo(0, size);
  ctx.lineTo(-size, 0);
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}

function drawDeathCross(ctx, x, y, { color = '#1D1D1F', size = 6 } = {}) {
  const strokePass = (strokeStyle, lineWidth) => {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(x - size, y - size);
    ctx.lineTo(x + size, y + size);
    ctx.moveTo(x + size, y - size);
    ctx.lineTo(x - size, y + size);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineCap = 'round';
  strokePass('#FFFFFF', 3.6);
  strokePass(color, 2);
  ctx.restore();
}

function drawArrowhead(ctx, x, y, angleRad, color, size = 8) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.48);
  ctx.lineTo(-size * 0.72, 0);
  ctx.lineTo(-size, size * 0.48);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function pointInScreenPoly(x, y, poly) {
  if (!Array.isArray(poly) || poly.length < 3) return true;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function collectMapObstacleBoxes(mapDef, cam) {
  const obstacleBoxes = [];
  if (!mapDef) return obstacleBoxes;
  for (const rect of getMapObstacleRects(mapDef)) {
    const tl = cam.worldToScreen(rect.minX, rect.maxY);
    const br = cam.worldToScreen(rect.maxX, rect.minY);
    obstacleBoxes.push({
      x: tl.x - 3,
      y: tl.y - 3,
      w: br.x - tl.x + 6,
      h: br.y - tl.y + 6,
    });
  }
  return obstacleBoxes;
}

function formatGapRangeLabel(startMs, endMs) {
  if (endMs == null || !Number.isFinite(endMs)) {
    return `gap \u00B7 ${formatElapsedMs(startMs)}`;
  }
  const s = Math.trunc(startMs);
  const e = Math.trunc(endMs);
  if ((s >= 0 && e >= 0) || (s < 0 && e < 0)) {
    const sign = s < 0 ? '-' : '+';
    return `gap \u00B7 ${sign}${(Math.abs(s) / 1000).toFixed(1)}\u2013${(Math.abs(e) / 1000).toFixed(1)} s`;
  }
  return `gap \u00B7 ${formatElapsedMs(s)}\u2013${formatElapsedMs(e)}`;
}

function chooseCleanBox(anchorX, anchorY, w, h, {
  occupiedBoxes = [],
  obstacleBoxes = [],
  outerShellScreen = null,
  viewportW = 1000,
  viewportH = 700,
  offset = 14,
  requireClear = false,
  allowSecondRing = false,
} = {}) {
  const buildRing = (r) => [
    { x: anchorX + r, y: anchorY - h / 2 },
    { x: anchorX + r * 0.75, y: anchorY - h - Math.max(7, r * 0.5) },
    { x: anchorX + r * 0.75, y: anchorY + Math.max(7, r * 0.5) },
    { x: anchorX - w / 2, y: anchorY - h - r * 0.75 },
    { x: anchorX - w / 2, y: anchorY + r * 0.75 },
    { x: anchorX - r - w, y: anchorY - h / 2 },
    { x: anchorX - r * 0.75 - w, y: anchorY - h - Math.max(7, r * 0.5) },
    { x: anchorX - r * 0.75 - w, y: anchorY + Math.max(7, r * 0.5) },
  ];

  const evalRing = (r) => {
    let best = null;
    let bestScore = Infinity;
    for (const cand of buildRing(r)) {
      const box = { x: cand.x, y: cand.y, w, h };
      const outOfBounds = box.x < 8 || box.y < 8 || box.x + box.w > viewportW - 8 || box.y + box.h > viewportH - 8;
      let score = outOfBounds ? 1000 : 0;
      for (const occ of occupiedBoxes) {
        if (boxesOverlap(box, occ)) score += 120;
      }
      if (outerShellScreen) {
        const leftIn = pointInScreenPoly(box.x + 2, box.y + box.h / 2, outerShellScreen);
        const rightIn = pointInScreenPoly(box.x + box.w - 2, box.y + box.h / 2, outerShellScreen);
        if (!leftIn || !rightIn) score += 25;
      }
      for (const obs of obstacleBoxes) {
        if (boxesOverlap(box, obs)) score += 12;
      }
      if (score === 0) return { box, score: 0 };
      if (score < bestScore) {
        bestScore = score;
        best = box;
      }
    }
    return { box: best, score: bestScore };
  };

  const first = evalRing(offset);
  if (first.score < 120) {
    return { ...first.box, usedSecondRing: false };
  }
  if (allowSecondRing) {
    const second = evalRing(offset + 18);
    if (second.score < 120) {
      return { ...second.box, usedSecondRing: true };
    }
    if (!requireClear) {
      return second.score < first.score
        ? { ...second.box, usedSecondRing: true }
        : { ...first.box, usedSecondRing: false };
    }
    return null;
  }
  if (requireClear && first.score >= 120) return null;
  return first.box ? { ...first.box, usedSecondRing: false } : null;
}

function drawLabelItem(ctx, item, env) {
  const {
    occupiedBoxes,
    obstacleBoxes,
    outerShellScreen,
    viewportW,
    viewportH,
  } = env;

  const fontWeight = item.bold ? '600' : '500';
  const fontSize = Math.max(12, item.fontSize ?? 12);
  ctx.save();
  ctx.font = `${fontWeight} ${fontSize}px ${UI_FONT_FAMILY}`;
  const textW = ctx.measureText(item.text).width;
  const padX = item.pill ? 8 : 5;
  const h = item.pill ? 23 : 18;
  const w = textW + padX * 2;

  const box = chooseCleanBox(item.x, item.y, w, h, {
    occupiedBoxes,
    obstacleBoxes,
    outerShellScreen,
    viewportW,
    viewportH,
    offset: item.offset ?? 14,
    requireClear: Boolean(item.requireClear),
    allowSecondRing: Boolean(item.allowSecondRing),
  });

  if (!box) {
    ctx.restore();
    return null;
  }

  occupiedBoxes.push({ x: box.x - 3, y: box.y - 3, w: box.w + 6, h: box.h + 6 });

  // Optional leader line when pulled away from an occluded anchor or placed in 2nd-ring fallback
  const leaderOrigin = item.leaderTo ?? (box.usedSecondRing ? { x: item.x, y: item.y } : null);
  if (leaderOrigin) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    ctx.strokeStyle = '#8E8E93';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(leaderOrigin.x, leaderOrigin.y);
    ctx.lineTo(cx, cy);
    ctx.stroke();
  }

  if (item.pill) {
    ctx.fillStyle = item.accent ? '#0066CC' : 'rgba(255, 255, 255, 0.94)';
    ctx.strokeStyle = item.accent ? '#0066CC' : '#D2D2D7';
    ctx.lineWidth = 1;
    traceRoundedRect(ctx, box.x, box.y, box.w, box.h, 6);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.strokeStyle = 'rgba(29, 29, 31, 0.08)';
    ctx.lineWidth = 0.75;
    traceRoundedRect(ctx, box.x, box.y, box.w, box.h, 5);
    ctx.fill();
    ctx.stroke();
  }

  ctx.fillStyle = item.accent ? '#FFFFFF' : (item.color ?? '#1D1D1F');
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(item.text, box.x + padX, box.y + h / 2 + 0.5);
  ctx.restore();
  return box;
}

function getDrillCueMeta(entry) {
  if (!entry || !entry.cues || Array.isArray(entry.cues)) return null;
  return entry.cues;
}

function assignRosterTags(actors) {
  const tags = new Map();
  let dIdx = 0;
  let aIdx = 0;
  for (const actor of actors ?? []) {
    if (actor.side === 'defender') {
      dIdx += 1;
      tags.set(actor.id, `D${dIdx}`);
    } else {
      aIdx += 1;
      tags.set(actor.id, `A${aIdx}`);
    }
  }
  return tags;
}

function resolveFocalPlayerId(round, state, entry) {
  if (!round) return null;
  if (state?.focalId && (round.actors ?? []).some((a) => a.id === state.focalId)) {
    return state.focalId;
  }
  const cueMeta = getDrillCueMeta(entry);
  if (cueMeta?.focalPlayer && (round.actors ?? []).some((a) => a.id === cueMeta.focalPlayer)) {
    return cueMeta.focalPlayer;
  }
  const defaultWeapon = state?.mode === 'local' ? 'operator' : 'long-rifle';
  const activeWeapon = state?.query?.weapons?.[0] || defaultWeapon;
  const primarySpan = (round.spans ?? []).find((s) => s.weapon === activeWeapon) ?? round.spans?.[0];
  return primarySpan?.player ?? round.casts?.[0]?.ref?.subject ?? round.actors?.[0]?.id ?? null;
}

function buildMoveOcclusionFn(mapDef, obstacleRects, activeBarriers) {
  if (!mapDef) return null;
  const barrierPolys = (activeBarriers ?? []).map((b) => barrierToPolygonCm(b));
  return (a, b) => {
    if (!hasValidXy(a) || !hasValidXy(b)) return false;
    const x1 = a.xy[0] / 10;
    const y1 = a.xy[1] / 10;
    const x2 = b.xy[0] / 10;
    const y2 = b.xy[1] / 10;
    for (const rect of obstacleRects) {
      if (segmentIntersectsRectCm(x1, y1, x2, y2, rect, 0)) return true;
    }
    if (Array.isArray(mapDef.outerShell) && segmentCrossesOuterShellCm(x1, y1, x2, y2, mapDef.outerShell)) {
      return true;
    }
    if (barrierPolys.length > 0) {
      const hit = clipRayAgainstWorldCm([x1, y1], x2 - x1, y2 - y1, { barriers: barrierPolys });
      if (hit.t < 1 - 1e-6) return true;
    }
    return false;
  };
}

function drawGapExitBreak(ctx, exitPt, dirPx, cam, mapDef, obstacleRects, activeBarriers, ghost) {
  const ringR = ghost ? 3.2 : 3.8;
  if (dirPx) {
    const stubStartX = exitPt.x + dirPx.x * (ringR + 0.8);
    const stubStartY = exitPt.y + dirPx.y * (ringR + 0.8);
    const fullEndX = stubStartX + dirPx.x * GAP_STUB_MAX_PX;
    const fullEndY = stubStartY + dirPx.y * GAP_STUB_MAX_PX;

    let clipT = 1;
    if (mapDef) {
      const wStart = cam.screenToWorld(stubStartX, stubStartY);
      const wEnd = cam.screenToWorld(fullEndX, fullEndY);
      // Clip stub strictly against walls/shell/barriers (never smoke, §5)
      const hit = clipRayAgainstWorldCm(
        [wStart.x, wStart.y],
        wEnd.x - wStart.x,
        wEnd.y - wStart.y,
        {
          outerShell: mapDef.outerShell,
          obstacles: obstacleRects,
          barriers: activeBarriers,
          smokes: [],
        }
      );
      clipT = hit.t;
    }

    if (clipT > 0.15) {
      const endX = stubStartX + (fullEndX - stubStartX) * clipT;
      const endY = stubStartY + (fullEndY - stubStartY) * clipT;
      ctx.save();
      ctx.setLineDash([3, 2.5]);
      ctx.strokeStyle = ghost ? 'rgba(152, 152, 157, 0.72)' : 'rgba(110, 110, 115, 0.85)';
      ctx.lineWidth = ghost ? 1.1 : 1.3;
      ctx.beginPath();
      ctx.moveTo(stubStartX, stubStartY);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(exitPt.x, exitPt.y, ringR, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = ghost ? '#AEAEB2' : '#6E6E73';
  ctx.lineWidth = ghost ? 1.2 : 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawGapReentryRing(ctx, entryPt, ghost) {
  const ringR = ghost ? 3.4 : 4.1;
  ctx.save();
  ctx.beginPath();
  ctx.arc(entryPt.x, entryPt.y, ringR, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = ghost ? '#AEAEB2' : '#515154';
  ctx.lineWidth = ghost ? 1.2 : 1.55;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(entryPt.x, entryPt.y, 1.3, 0, Math.PI * 2);
  ctx.fillStyle = ghost ? '#AEAEB2' : '#515154';
  ctx.fill();
  ctx.restore();
}

/**
 * Draw actor movement trail strictly up to tMs using `classifySegment` as single source of truth.
 * - All-alive actors: 3s recent window (`1.1px`), focal actor: 8s window (`1.4px`, or full validated route).
 * - Genuine `gap` segments emit ONLY hollow exit ring + <= 14px wall-clipped stub + hollow re-entry ring (ZERO chords).
 * - Non-gap breaks (speed outlier, death, barrier, plant, observed-only, occluded) break cleanly with zero gap decoration.
 */
function drawActorTrailAndGaps(ctx, samples, projectedActor, tMs, cam, opts) {
  const {
    isFocal,
    ghost,
    showRoute,
    mapDef,
    obstacleRects,
    activeBarriers,
    segCtx,
  } = opts;

  if (!Array.isArray(samples) || samples.length === 0) return [];

  const windowMs = showRoute && isFocal ? Number.POSITIVE_INFINITY : (isFocal ? 8000 : 3000);
  const phaseFloorMs = tMs >= 0 ? 0 : -Infinity;
  const minMs = Number.isFinite(windowMs) ? Math.max(phaseFloorMs, tMs - windowMs) : -Infinity;
  const stopMs = projectedActor.deathMs != null ? Math.min(tMs, projectedActor.deathMs) : tMs;

  const gapBreaks = [];
  let prevValid = null;
  let prevPt = null;
  let prevDirPx = null;
  let pendingGapStartSample = null;
  let pendingGapStartPt = null;
  let pendingGapDirPx = null;
  let lastTickBucket = null;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s.ms > stopMs) break;
    if (s.ms < minMs && !pendingGapStartSample) {
      if (hasValidXy(s)) {
        prevValid = s;
        prevPt = cam.mmToScreen(s.xy);
      }
      continue;
    }

    if (!hasValidXy(s)) {
      if (prevValid && prevPt && prevValid.ms >= 0) {
        const seg = classifySegment(prevValid, s, segCtx);
        if (seg.isGap && !pendingGapStartSample) {
          pendingGapStartSample = prevValid;
          pendingGapStartPt = prevPt;
          pendingGapDirPx = prevDirPx;
        }
      }
      prevDirPx = null;
      continue;
    }

    const pt = cam.mmToScreen(s.xy);
    if (pendingGapStartSample) {
      if (s.ms > pendingGapStartSample.ms && s.alive === true) {
        gapBreaks.push({
          startMs: pendingGapStartSample.ms,
          endMs: s.ms,
          exitPt: pendingGapStartPt,
          exitDirPx: pendingGapDirPx,
          entryPt: pt,
        });
      }
      pendingGapStartSample = null;
      pendingGapStartPt = null;
      pendingGapDirPx = null;
      prevValid = s;
      prevPt = pt;
      prevDirPx = null;
      continue;
    }

    if (prevValid && prevPt) {
      const seg = classifySegment(prevValid, s, segCtx);
      if (seg.continuous) {
        if (s.ms >= minMs) {
          ctx.save();
          if (ghost) ctx.setLineDash([4, 3]);
          ctx.strokeStyle = ghost ? '#AEAEB2' : (isFocal ? '#3A3A3C' : '#98989F');
          ctx.lineWidth = ghost ? 1.15 : (isFocal ? 1.4 : 1.1);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();

          // Subtle 1s tick marks on focal actor trail (§5)
          const bucket = Math.floor(s.ms / 1000);
          if (isFocal && !ghost && lastTickBucket !== null && bucket > lastTickBucket) {
            const dx = pt.x - prevPt.x;
            const dy = pt.y - prevPt.y;
            const len = Math.hypot(dx, dy);
            if (len >= 3) {
              const nx = (-dy / len) * 2.6;
              const ny = (dx / len) * 2.6;
              ctx.lineWidth = 0.95;
              ctx.strokeStyle = '#6E6E73';
              ctx.beginPath();
              ctx.moveTo(pt.x - nx, pt.y - ny);
              ctx.lineTo(pt.x + nx, pt.y + ny);
              ctx.stroke();
            }
          }
          lastTickBucket = bucket;
          ctx.restore();
        }
        const segDx = pt.x - prevPt.x;
        const segDy = pt.y - prevPt.y;
        const segLen = Math.hypot(segDx, segDy);
        if (segLen >= 1.5) {
          prevDirPx = { x: segDx / segLen, y: segDy / segLen };
        }
      } else if (seg.isGap) {
        gapBreaks.push({
          startMs: prevValid.ms,
          endMs: s.ms,
          exitPt: prevPt,
          exitDirPx: prevDirPx,
          entryPt: pt,
        });
        prevDirPx = null;
      } else {
        // Non-gap break: break cleanly without gap rings/stubs
        prevDirPx = null;
      }
    }
    prevValid = s;
    prevPt = pt;
  }

  // Connect final continuous tail segment up to current interpolated actor pose
  if (
    projectedActor.alive
    && projectedActor.status === 'interpolated'
    && projectedActor.xy
    && prevValid
    && prevPt
    && stopMs > prevValid.ms
    && !pendingGapStartSample
  ) {
    const curPt = cam.mmToScreen(projectedActor.xy);
    ctx.save();
    if (ghost) ctx.setLineDash([4, 3]);
    ctx.strokeStyle = ghost ? '#AEAEB2' : (isFocal ? '#3A3A3C' : '#98989F');
    ctx.lineWidth = ghost ? 1.15 : (isFocal ? 1.4 : 1.1);
    ctx.beginPath();
    ctx.moveTo(prevPt.x, prevPt.y);
    ctx.lineTo(curPt.x, curPt.y);
    ctx.stroke();
    ctx.restore();
  }

  // Render completed genuine gaps (<= tMs)
  for (const brk of gapBreaks) {
    drawGapExitBreak(ctx, brk.exitPt, brk.exitDirPx, cam, mapDef, obstacleRects, activeBarriers, ghost);
    drawGapReentryRing(ctx, brk.entryPt, ghost);
  }

  // Render open genuine gap at tMs (zero future re-entry ring or timestamp!)
  if (projectedActor.isGap && (pendingGapStartPt || prevPt)) {
    const exitPt = pendingGapStartPt ?? prevPt;
    const exitDir = pendingGapStartPt ? pendingGapDirPx : prevDirPx;
    drawGapExitBreak(ctx, exitPt, exitDir, cam, mapDef, obstacleRects, activeBarriers, ghost);
    gapBreaks.push({
      startMs: (pendingGapStartSample ?? prevValid)?.ms ?? stopMs,
      endMs: null,
      exitPt,
      exitDirPx: exitDir,
      entryPt: null,
    });
  }

  return gapBreaks;
}

function drawDeployableVolume(ctx, vol, cam, vp, paintedHotspots, labelQueue) {
  if (vol.kind === 'trap' && Array.isArray(vol.fromCm) && Array.isArray(vol.toCm)) {
    const a = cam.worldToScreen(vol.fromCm[0], vol.fromCm[1]);
    const b = cam.worldToScreen(vol.toCm[0], vol.toCm[1]);
    ctx.save();
    // Thin crossbar (never drawn as a solid wall, §5/§6)
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Two anchor nodes
    for (const pt of [a, b]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.3, 0, Math.PI * 2);
      ctx.fillStyle = '#1D1D1F';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();

    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    paintedHotspots.push({
      kind: 'volume',
      viewport: vp.id,
      id: vol.id,
      key: vol.id,
      mark: null,
      volume: vol,
      x: vp.x + mx,
      y: vp.y + my,
      radius: 14,
    });
    return;
  }

  if (vol.kind === 'barrier') {
    const poly = barrierToPolygonCm(vol);
    if (!Array.isArray(poly) || poly.length < 3) return;
    ctx.save();
    ctx.beginPath();
    tracePolyPath(ctx, poly, cam);
    ctx.fillStyle = 'rgba(29, 29, 31, 0.14)';
    ctx.fill();
    ctx.clip();

    // Diagonal hatched temporary barrier band (§5)
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of poly) {
      const sp = cam.worldToScreen(pt[0], pt[1]);
      if (sp.x < minX) minX = sp.x;
      if (sp.x > maxX) maxX = sp.x;
      if (sp.y < minY) minY = sp.y;
      if (sp.y > maxY) maxY = sp.y;
    }
    ctx.strokeStyle = '#515154';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -(maxY - minY); d <= (maxX - minX) + (maxY - minY); d += 6) {
      ctx.moveTo(minX + d, minY);
      ctx.lineTo(minX + d - (maxY - minY), maxY);
    }
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    tracePolyPath(ctx, poly, cam);
    ctx.strokeStyle = '#1D1D1F';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (vol.kind === 'recon' && Array.isArray(vol.originCm) && Array.isArray(vol.targetCm)) {
    const o = cam.worldToScreen(vol.originCm[0], vol.originCm[1]);
    const t = cam.worldToScreen(vol.targetCm[0], vol.targetCm[1]);
    const dx = t.x - o.x;
    const dy = t.y - o.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) return;
    const angle = Math.atan2(dy, dx);
    const half = vol.halfAngleRad ?? 0.32;
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = '#6E6E73';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.arc(o.x, o.y, dist, angle - half, angle + half);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (vol.kind === 'smoke' && Array.isArray(vol.centerCm) && Number.isFinite(vol.radiusCm)) {
    const c = cam.worldToScreen(vol.centerCm[0], vol.centerCm[1]);
    const rPx = Math.max(8, vol.radiusCm * cam.getState().scalePxPerCm);
    ctx.save();
    ctx.beginPath();
    ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = '#6E6E73';
    ctx.lineWidth = 1.35;
    ctx.stroke();
    ctx.restore();

    paintedHotspots.push({
      kind: 'volume',
      viewport: vp.id,
      id: vol.id,
      key: vol.id,
      mark: null,
      volume: vol,
      x: vp.x + c.x,
      y: vp.y + c.y,
      radius: Math.min(22, rPx),
    });
    return;
  }

  if (vol.kind === 'flash' && Array.isArray(vol.centerCm)) {
    const c = cam.worldToScreen(vol.centerCm[0], vol.centerCm[1]);
    const inner = 4;
    const outer = 11;
    ctx.save();
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      ctx.moveTo(c.x + Math.cos(a) * inner, c.y + Math.sin(a) * inner);
      ctx.lineTo(c.x + Math.cos(a) * outer, c.y + Math.sin(a) * outer);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, inner, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    labelQueue.push({
      priority: 5,
      x: c.x,
      y: c.y,
      text: 'Flash',
      color: '#0066CC',
      pill: false,
      offset: 13,
      requireClear: true,
    });
  }
}

function drawDrillSightWedge(ctx, mapDef, cam, actor, aimRad, activeVolumes, holdRole, labelQueue) {
  if (!mapDef || !actor?.xy || aimRad === null) return;
  const originCm = [actor.xy[0] / 10, actor.xy[1] / 10];
  const smokes = activeVolumes.filter((v) => v.kind === 'smoke' && v.blocksSight !== false);
  const barriers = activeVolumes.filter((v) => v.kind === 'barrier' && v.blocksSight !== false);
  const obstacles = getMapObstacleRects(mapDef);

  const cone = clipSightConeCm(originCm, aimRad, {
    halfAngleRad: SIGHT_HALF_ANGLE_RAD,
    maxRangeCm: SIGHT_MAX_RANGE_CM,
    outerShell: mapDef.outerShell,
    obstacles,
    barriers,
    smokes,
  });

  if (cone.blocked || cone.polygon.length < 3) return;

  const isDeep = holdRole === 'deep';
  ctx.save();
  clipWalkableFloor(ctx, mapDef, cam);

  ctx.beginPath();
  tracePolyPath(ctx, cone.polygon, cam);
  ctx.fillStyle = isDeep ? 'rgba(29, 29, 31, 0.055)' : 'rgba(0, 102, 204, 0.075)';
  ctx.fill();

  if (isDeep) {
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(81, 81, 84, 0.55)';
    ctx.lineWidth = 1;
  } else {
    ctx.strokeStyle = 'rgba(0, 102, 204, 0.48)';
    ctx.lineWidth = 1.05;
  }
  ctx.stroke();

  // Deep hold: double short ticks near origin + quiet "Deep" callout (§5)
  if (isDeep) {
    const oPt = cam.worldToScreen(originCm[0], originCm[1]);
    const dirX = Math.cos(-aimRad);
    const dirY = Math.sin(-aimRad);
    const nx = -dirY * 6;
    const ny = dirX * 6;
    ctx.setLineDash([]);
    ctx.strokeStyle = '#515154';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (const d of [14, 19]) {
      const bx = oPt.x + dirX * d;
      const by = oPt.y + dirY * d;
      ctx.moveTo(bx - nx, by - ny);
      ctx.lineTo(bx + nx, by + ny);
    }
    ctx.stroke();

    labelQueue.push({
      priority: 5,
      x: oPt.x + dirX * 26,
      y: oPt.y + dirY * 26,
      text: 'Deep',
      color: '#515154',
      pill: false,
      offset: 10,
      requireClear: true,
    });
  }
  ctx.restore();
}

function drawOriginHeatmapLayer(ctx, state, mapDef, round, cam, vp, paintedHotspots, occupiedBoxes, labelQueue) {
  const view = state.view;
  if (!view || !Array.isArray(view.marks)) return;
  const originMarks = view.marks.filter((m) => m.kind === 'origin' || m.kind === 'fan');
  if (originMarks.length === 0) return;

  const selected = view.marks.find((m) => m.key === state.selectedMarkKey) ?? originMarks[0];
  const boundsCm = mapDef?.boundsCm ?? cam.getState().bounds;
  const obstacleRects = mapDef ? getMapObstacleRects(mapDef) : [];

  // Floor-masked 8m origin cells (subtract outer walls & interior solids, §5)
  ctx.save();
  if (mapDef) {
    clipWalkableFloor(ctx, mapDef, cam);
  }

  for (const mark of originMarks) {
    if (!Array.isArray(mark.cell) || mark.cell.length < 2) continue;
    const { rx, ry, rw, rh } = computeCellRectCm(mark.cell, boundsCm, CELL_SIZE_CM);
    const tl = cam.worldToScreen(rx, ry + rh);
    const br = cam.worldToScreen(rx + rw, ry);
    const w = br.x - tl.x;
    const h = br.y - tl.y;
    const isSel = mark.key === selected.key;
    const tier = computeHeatmapTier(mark.stat?.hits ?? 0, mark.stat?.eligible ?? 0);

    if (isSel) {
      drawHatchedRect(
        ctx,
        tl.x,
        tl.y,
        w,
        h,
        'rgba(0, 102, 204, 0.25)',
        'rgba(0, 102, 204, 0.085)',
        '#0066CC'
      );
    } else if (tier > 0) {
      ctx.fillStyle = HEATMAP_TIER_FILLS[tier];
      ctx.fillRect(tl.x, tl.y, w, h);
      ctx.strokeStyle = 'rgba(29, 29, 31, 0.14)';
      ctx.lineWidth = 0.75;
      ctx.strokeRect(tl.x, tl.y, w, h);
    }
  }

  // Search width band (0-8m total, half on each side; vanishes completely at 0, §4)
  const corridorM = Number(state.corridorWidthM ?? 4);
  if (Number.isFinite(corridorM) && corridorM > 0 && Array.isArray(selected.at)) {
    const halfWidthCm = (corridorM / 2) * 100;
    const cx = selected.at[0] / 10;
    const cy = selected.at[1] / 10;
    const tl = cam.worldToScreen(cx - halfWidthCm, cy + halfWidthCm);
    const br = cam.worldToScreen(cx + halfWidthCm, cy - halfWidthCm);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(0, 102, 204, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.restore();
  }
  ctx.restore();

  // Unclipped origin crosshairs, hotspots, validated directional sensitivity fan, and wall-safe count labels
  for (const mark of originMarks) {
    if (!Array.isArray(mark.at) || mark.at.length < 2) continue;
    const pt = cam.mmToScreen(mark.at);
    const isSel = mark.key === selected.key;

    paintedHotspots.push({
      kind: 'mark',
      viewport: vp.id,
      id: mark.key,
      key: mark.key,
      mark,
      x: vp.x + pt.x,
      y: vp.y + pt.y,
      radius: isSel ? 22 : 16,
    });

    if (isSel) {
      const evidenceEvents = new Set((mark.evidence ?? []).map((e) => e.event).filter(Boolean));
      const evidenceSubjects = new Set((mark.evidence ?? []).map((e) => e.subject).filter(Boolean));
      const matchingCasts = (round?.casts ?? []).filter((c) => {
        if (evidenceEvents.size > 0 && c.ref?.event && evidenceEvents.has(c.ref.event)) return true;
        if (evidenceSubjects.size > 0 && c.ref?.subject && evidenceSubjects.has(c.ref.subject)) {
          return c.phase === state.query?.phase || state.query?.phase === null;
        }
        return false;
      });
      const validatedFan = computeValidatedCastFan({
        casts: matchingCasts,
        roundFlags: round?.flags ?? [],
        corridorWidthM: corridorM > 0 ? corridorM : 4,
      });
      if (validatedFan && validatedFan.lengthCm > 0) {
        const fanRadiusPx = Math.max(28, validatedFan.lengthCm * cam.getState().scalePxPerCm);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.arc(pt.x, pt.y, fanRadiusPx, validatedFan.startScreenRad, validatedFan.endScreenRad);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 102, 204, 0.09)';
        ctx.fill();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#0066CC';
        ctx.lineWidth = 1.15;
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([4, 3]);
      ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0, 102, 204, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    // Precision CAD origin crosshair (+)
    const arm = isSel ? 6.5 : 4.5;
    ctx.save();
    ctx.strokeStyle = isSel ? '#1D1D1F' : '#515154';
    ctx.lineWidth = isSel ? 1.5 : 1.1;
    ctx.beginPath();
    ctx.moveTo(pt.x - arm, pt.y);
    ctx.lineTo(pt.x + arm, pt.y);
    ctx.moveTo(pt.x, pt.y - arm);
    ctx.lineTo(pt.x, pt.y + arm);
    ctx.stroke();
    ctx.restore();

    occupiedBoxes.push({ x: pt.x - 8, y: pt.y - 8, w: 16, h: 16 });

    // Check if origin cell center overlaps an interior wall -> pull count outside with leader line (§5)
    if (Array.isArray(mark.cell) && mark.stat?.eligible > 0 && (isSel || mark.stat.hits >= 2)) {
      const { rx, ry, rw, rh } = computeCellRectCm(mark.cell, boundsCm, CELL_SIZE_CM);
      const cellCenterCm = [rx + rw / 2, ry + rh / 2];
      const overlapsWall = obstacleRects.some(
        (r) => cellCenterCm[0] >= r.minX && cellCenterCm[0] <= r.maxX && cellCenterCm[1] >= r.minY && cellCenterCm[1] <= r.maxY
      ) || (Array.isArray(mapDef?.outerShell) && !pointInPolygonCm(cellCenterCm[0], cellCenterCm[1], mapDef.outerShell));

      if (overlapsWall) {
        const anchorPt = cam.worldToScreen(cellCenterCm[0], cellCenterCm[1]);
        labelQueue.push({
          priority: 4,
          x: anchorPt.x,
          y: anchorPt.y,
          text: `${mark.stat.hits}/${mark.stat.eligible}`,
          pill: true,
          accent: isSel,
          offset: 18,
          leaderTo: anchorPt,
          requireClear: !isSel,
        });
      }
    }
  }
}

function drawImpactQaLayer(ctx, state, round, tMs, cam, options, labelQueue) {
  const impactMode = options.impactMode
    ?? (state.mode === 'local' ? 'withheld' : 'geometry');

  // Withheld mode (and always in local mode unless explicitly promoted): 0 markers/circles (§4)
  if (impactMode === 'withheld' || state.mode === 'local') {
    const promotedCast = (round?.casts ?? []).find(
      (c) => c.zone?.level === 'promoted' && Array.isArray(c.zone?.center) && Number(c.zone?.r95Mm) > 0
    );
    if (impactMode !== 'withheld' && promotedCast) {
      const center = cam.mmToScreen(promotedCast.zone.center);
      const rPx = (promotedCast.zone.r95Mm / 10) * cam.getState().scalePxPerCm;
      ctx.save();
      ctx.strokeStyle = '#0066CC';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      labelQueue.push({
        priority: 2,
        x: center.x + rPx,
        y: center.y,
        text: `r95 ${(promotedCast.zone.r95Mm / 1000).toFixed(2)} m · first-damage proxy`,
        pill: true,
        offset: 10,
      });
    }
    return;
  }

  // Calibrated demo (synthetic educational demonstration only, never on local maps, §4)
  if (impactMode === 'calibrated-demo') {
    const demo = options.calibrationDemo;
    if (!demo || demo.radiusMm == null || !Array.isArray(demo.centerCm)) {
      return;
    }
    const center = cam.worldToScreen(demo.centerCm[0], demo.centerCm[1]);
    const rPx = (demo.radiusMm / 10) * cam.getState().scalePxPerCm;
    if (rPx <= 1) return;

    ctx.save();
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
    ctx.stroke();

    // Radius dimension line
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(center.x, center.y);
    ctx.lineTo(center.x + rPx, center.y);
    ctx.stroke();

    ctx.fillStyle = '#1D1D1F';
    ctx.beginPath();
    ctx.arc(center.x, center.y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    labelQueue.push({
      priority: 1,
      x: center.x + rPx,
      y: center.y,
      text: `r95 ${Number(demo.radiusM ?? demo.radiusMm / 1000).toFixed(2)} m · n=${demo.n} (Synthetic demo)`,
      pill: true,
      accent: false,
      offset: 12,
    });
    return;
  }

  // Geometry QA: shard-lob at +14.8s origin, +15.3s (or explicit preview) landing cross — NO 95% radius
  const qaCast = (round?.casts ?? []).find((c) => c.ability === 'shard-lob');
  if (!qaCast || !hasValidXy(qaCast.pose) || !Array.isArray(qaCast.zone?.center)) return;
  if (tMs < qaCast.ref.ms && !options.previewTarget) return;

  const origin = cam.mmToScreen(qaCast.pose.xy);
  const landing = cam.mmToScreen(qaCast.zone.center);
  const showLanding = options.previewTarget || tMs >= qaCast.ref.ms + 500;

  ctx.save();
  ctx.fillStyle = '#1D1D1F';
  ctx.fillRect(origin.x - 4, origin.y - 4, 8, 8);
  ctx.restore();

  if (showLanding) {
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    ctx.lineTo(landing.x, landing.y);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(landing.x - 7, landing.y);
    ctx.lineTo(landing.x + 7, landing.y);
    ctx.moveTo(landing.x, landing.y - 7);
    ctx.lineTo(landing.x, landing.y + 7);
    ctx.stroke();
    ctx.restore();

    labelQueue.push({
      priority: 1,
      x: landing.x,
      y: landing.y,
      text: '10.0 m · 0.500 s · Geometry QA',
      pill: true,
      accent: true,
      offset: 14,
    });
  }
}

function drawPlanOverlay(ctx, plan, cam, labelQueue) {
  if (!plan || !Array.isArray(plan.targetCm) || plan.targetCm.length < 2) return;
  const pt = cam.worldToScreen(plan.targetCm[0], plan.targetCm[1]);
  const rPx = Math.max(14, (plan.radiusCm ?? 260) * cam.getState().scalePxPerCm);

  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = '#0066CC';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, rPx, 0, Math.PI * 2);
  ctx.stroke();

  if (plan.clearValid) {
    ctx.fillStyle = 'rgba(0, 102, 204, 0.06)';
    ctx.fill();
  }
  ctx.restore();

  const suffix = plan.statusLabel ? ` · ${plan.statusLabel}` : '';
  labelQueue.push({
    priority: 2,
    x: pt.x + rPx * 0.7,
    y: pt.y - rPx * 0.7,
    text: `Your plan${suffix}`,
    pill: true,
    accent: false,
    color: '#0066CC',
    offset: 10,
    requireClear: false,
  });
}

function drawPaneHeader(ctx, x, y, title, subtitle, occupiedBoxes) {
  ctx.save();
  ctx.font = `600 13px ${UI_FONT_FAMILY}`;
  const titleW = ctx.measureText(title).width;
  ctx.font = `500 12px ${UI_FONT_FAMILY}`;
  const subW = subtitle ? ctx.measureText(subtitle).width : 0;
  const w = Math.max(titleW, subW) + 20;
  const h = subtitle ? 44 : 28;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = '#D2D2D7';
  ctx.lineWidth = 1;
  traceRoundedRect(ctx, x, y, w, h, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1D1D1F';
  ctx.font = `600 13px ${UI_FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(title, x + 10, y + 7);

  if (subtitle) {
    ctx.fillStyle = '#515154';
    ctx.font = `500 12px ${UI_FONT_FAMILY}`;
    ctx.fillText(subtitle, x + 10, y + 24);
  }
  ctx.restore();

  occupiedBoxes.push({ x: x - 4, y: y - 4, w: w + 8, h: h + 8 });
}

function drawSpikeIndicator(ctx, frame, round, entry, cam, occupiedBoxes) {
  if (frame.planted) {
    const plantEv = frame.recentEvents.find((e) => e.kind === 'plant' && hasValidXy(e));
    const cueMeta = getDrillCueMeta(entry);
    const pt = plantEv
      ? cam.mmToScreen(plantEv.xy)
      : (Array.isArray(cueMeta?.plantCm) ? cam.worldToScreen(cueMeta.plantCm[0], cueMeta.plantCm[1]) : null);
    if (!pt) return;

    // Planted double concentric square (§5)
    ctx.save();
    ctx.strokeStyle = '#0066CC';
    ctx.fillStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.fillRect(pt.x - 6, pt.y - 6, 12, 12);
    ctx.strokeRect(pt.x - 6, pt.y - 6, 12, 12);
    ctx.strokeStyle = '#1D1D1F';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pt.x - 3, pt.y - 3, 6, 6);
    ctx.restore();
    occupiedBoxes.push({ x: pt.x - 9, y: pt.y - 9, w: 18, h: 18 });
    return;
  }

  // Pre-plant: hollow square beside spike carrier (e.g. o_cor in drills or explicit plant actor)
  const plantBeat = (round?.beats ?? []).find((b) => b.type === 'spike-planted' || b.type === 'plant');
  const carrierId = plantBeat?.ref?.subject ?? null;
  if (!carrierId) return;
  const carrier = frame.aliveActors.find((a) => a.id === carrierId && a.xy);
  if (!carrier) return;

  const pt = cam.mmToScreen(carrier.xy);
  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#515154';
  ctx.lineWidth = 1.25;
  ctx.fillRect(pt.x + 10, pt.y - 12, 6, 6);
  ctx.strokeRect(pt.x + 10, pt.y - 12, 6, 6);
  ctx.restore();
  occupiedBoxes.push({ x: pt.x + 8, y: pt.y - 14, w: 10, h: 10 });
}

/**
 * Create the architectural CAD canvas renderer controller.
 *
 * @param {HTMLCanvasElement} canvasEl
 * @param {any} camera
 * @returns {{
 *   resize: (width: number, height: number, deviceRatio?: number) => void,
 *   invalidateBase: () => void,
 *   purge: () => void,
 *   render: (state: any, mapDef: any, tMs: number, footprintBins?: Array<any>, options?: any) => number,
 *   hitTest: (sx: number, sy: number) => any
 * }}
 */
export function createCadCanvas(canvasEl, camera) {
  const ctx = canvasEl.getContext('2d');
  let offscreen = null;
  let baseDirty = true;
  let lastKey = '';
  let cssWidth = 1000;
  let cssHeight = 700;
  let dpr = 1;

  let cachedIndexedMain = { key: null, data: null };
  let cachedIndexedCompare = { key: null, data: null };
  let cachedEventMain = { key: null, data: null };
  let cachedEventCompare = { key: null, data: null };

  let paintedHotspots = [];
  let lastViewports = [];

  function resize(width, height, deviceRatio = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1) {
    cssWidth = Math.max(200, Math.floor(width));
    cssHeight = Math.max(200, Math.floor(height));
    dpr = Math.min(2, Math.max(1, deviceRatio));
    canvasEl.width = Math.round(cssWidth * dpr);
    canvasEl.height = Math.round(cssHeight * dpr);
    if (canvasEl.style) {
      canvasEl.style.width = `${cssWidth}px`;
      canvasEl.style.height = `${cssHeight}px`;
    }
    const pad = cssWidth < 520 ? 18 : 44;
    camera.setViewport(cssWidth, cssHeight, pad);
    baseDirty = true;
  }

  function invalidateBase() {
    baseDirty = true;
  }

  /**
   * Atomically purge visible canvas, offscreen canvas, hotspots, cached indexes, and base keys (§7).
   */
  function purge() {
    if (ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvasEl.width || cssWidth, canvasEl.height || cssHeight);
      ctx.restore();
    }
    if (offscreen) {
      const octx = offscreen.getContext('2d');
      if (octx) {
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.clearRect(0, 0, offscreen.width, offscreen.height);
      }
      offscreen = null;
    }
    paintedHotspots = [];
    lastViewports = [];
    cachedIndexedMain = { key: null, data: null };
    cachedIndexedCompare = { key: null, data: null };
    cachedEventMain = { key: null, data: null };
    cachedEventCompare = { key: null, data: null };
    lastKey = '';
    baseDirty = true;
  }

  function getIndexed(round, eventsIndex, slot) {
    if (!round) return null;
    if (slot.key !== round.key) {
      slot.key = round.key;
      slot.data = indexRoundSamples(round, {
        deathByPlayer: eventsIndex?.deathByPlayer ?? null,
        plantMs: eventsIndex?.plantMs ?? null,
      });
    }
    return slot.data;
  }

  function getCachedEvents(round, cues, source, slot) {
    if (!round) return null;
    const key = `${source}|${round.key}`;
    if (slot.key !== key) {
      slot.key = key;
      slot.data = buildEventIndex(round, Array.isArray(cues) ? cues : [], { source });
    }
    return slot.data;
  }

  function synthesizeFallbackScene(state) {
    const primaryRound = state.activeReplay?.round ?? null;
    const pairedRound = state.compareReplay?.round ?? null;
    if (!primaryRound) {
      return {
        status: 'empty',
        source: 'none',
        mode: state.mode,
        primary: null,
        paired: null,
        primaryRound: null,
        pairedRound: null,
        primaryEvents: null,
        pairedEvents: null,
        clipLabel: '',
        pairedClipLabel: null,
      };
    }
    return {
      status: 'ready',
      source: 'evidence',
      mode: state.mode,
      primary: { id: primaryRound.key, round: primaryRound, cues: [], aimKeys: [], volumes: [] },
      paired: pairedRound
        ? { id: pairedRound.key, round: pairedRound, cues: [], aimKeys: [], volumes: [] }
        : null,
      primaryRound,
      pairedRound,
      primaryEvents: getCachedEvents(primaryRound, [], 'evidence', cachedEventMain),
      pairedEvents: pairedRound ? getCachedEvents(pairedRound, [], 'evidence', cachedEventCompare) : null,
      clipLabel: `Evidence R${primaryRound.number}`,
      pairedClipLabel: pairedRound ? `Evidence R${pairedRound.number}` : null,
    };
  }

  function ensureBase(mapDef, state, tMs, footprintBins, vpWidth, vpHeight, vpCam, compareTag, sessionId) {
    const mode = state.mode ?? 'fiction';
    const expiredFlag = (state.expired || state.error?.code === 'EXPIRED') ? 'expired' : 'ok';
    const camState = vpCam.getState();
    const bounds = camState.bounds;
    const boundsKey = bounds
      ? `${bounds.min.x},${bounds.min.y}:${bounds.max.x},${bounds.max.y}`
      : 'default';
    const fpHash = hashFootprintBins(footprintBins);
    const barrierLocked = tMs < 0 ? 'L' : 'U';
    const mapKey = mapDef?.id ?? state.query?.map ?? '';
    const key = [
      BASE_CACHE_VERSION,
      mode,
      expiredFlag,
      sessionId ?? state.view?.corpus ?? '',
      mapKey,
      boundsKey,
      fpHash,
      `${vpWidth}x${vpHeight}@${dpr}`,
      compareTag,
      barrierLocked,
      camState.zoom.toFixed(4),
      camState.scalePxPerCm.toFixed(6),
      camState.panX.toFixed(1),
      camState.panY.toFixed(1),
    ].join('|');

    if (!baseDirty && offscreen && key === lastKey) {
      return;
    }

    const nextOff = createOffscreen(vpWidth * dpr, vpHeight * dpr);
    const targetCtx = nextOff ? nextOff.getContext('2d') : null;
    if (targetCtx) {
      targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (expiredFlag === 'expired') {
        targetCtx.fillStyle = '#F5F5F7';
        targetCtx.fillRect(0, 0, vpWidth, vpHeight);
      } else if (mode === 'fiction' && mapDef) {
        drawFictionBase(targetCtx, mapDef, vpCam, vpWidth, vpHeight, {
          tMs,
          mode,
          showTitle: compareTag === 'single',
          showScaleBar: true,
          scaleBarAlign: 'right',
          drawLabels: false,
        });
      } else {
        drawEmpiricalFootprint(targetCtx, footprintBins, vpCam, vpWidth, vpHeight, {
          mapName: compareTag === 'single' ? mapKey : null,
          showScaleBar: true,
          scaleBarAlign: 'right',
        });
      }
      offscreen = nextOff;
      lastKey = key;
      baseDirty = false;
    }
  }

  function paintViewport({
    state,
    scene,
    side,
    mapDef,
    tMs,
    footprintBins,
    vp,
    vpCam,
    options,
    primaryFrameForGhost,
    primaryEntryForGhost,
    primaryFocalId,
    compareActive,
  }) {
    const isPaired = side === 'paired';
    const entry = isPaired ? scene.paired : scene.primary;
    const round = entry?.round ?? (isPaired ? scene.pairedRound : scene.primaryRound) ?? null;
    const eventsIndex = isPaired ? scene.pairedEvents : scene.primaryEvents;
    const isDrill = scene.source === 'drill';
    const obstacleRects = mapDef ? getMapObstacleRects(mapDef) : [];

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();
    ctx.translate(vp.x, vp.y);

    // Layer 1: Architectural base (from cached offscreen or direct fallback)
    if (offscreen) {
      ctx.fillStyle = '#F5F5F7';
      ctx.fillRect(0, 0, vp.width, vp.height);
      const baseW = Math.round(offscreen.width / dpr);
      const baseH = Math.round(offscreen.height / dpr);
      ctx.drawImage(offscreen, 0, 0, baseW, baseH);
    } else if (state.mode === 'fiction' && mapDef) {
      drawFictionBase(ctx, mapDef, vpCam, vp.width, vp.height, {
        tMs,
        mode: state.mode,
        showTitle: !compareActive,
        showScaleBar: true,
        drawLabels: false,
      });
    } else {
      drawEmpiricalFootprint(ctx, footprintBins, vpCam, vp.width, vp.height, {
        mapName: !compareActive ? state.query?.map : null,
        showScaleBar: true,
      });
    }

    // Reserve obstacle boxes for Layer 8 label collision avoidance (static map callouts placed dynamically after Layer 7)
    const obstacleBoxes = collectMapObstacleBoxes(mapDef, vpCam);
    const outerShellScreen = mapDef && Array.isArray(mapDef.outerShell)
      ? mapDef.outerShell.map((pt) => {
          const sp = vpCam.worldToScreen(pt[0], pt[1]);
          return [sp.x, sp.y];
        })
      : null;

    const occupiedBoxes = [];
    const barLen = vpCam.scaleBar10mPx();
    if (Number.isFinite(barLen) && barLen >= 20) {
      occupiedBoxes.push({ x: vp.width - barLen - 34, y: vp.height - 46, w: barLen + 20, h: 36 });
    }
    for (const rr of options.reservedRects ?? []) {
      if (!rr) continue;
      occupiedBoxes.push({
        x: (rr.x ?? 0) - vp.x,
        y: (rr.y ?? 0) - vp.y,
        w: rr.w ?? rr.width ?? 0,
        h: rr.h ?? rr.height ?? 0,
      });
    }

    const labelQueue = [];
    const renderMapLabelsLayer = () => {
      if (state.mode === 'fiction' && mapDef) {
        drawFictionMapLabels(ctx, mapDef, vpCam, vp.width, vp.height, {
          mode: state.mode,
          showTitle: !compareActive,
          avoidBoxes: occupiedBoxes,
          obstacleBoxes,
          occupiedBoxes,
        });
      }
    };

    // Handle missing paired round in Split Compare
    if (isPaired && !round) {
      drawPaneHeader(ctx, 16, 14, 'No comparable exception in this filter', null, occupiedBoxes);
      renderMapLabelsLayer();
      ctx.restore();
      return null;
    }

    // Spatial isolation flag in local mode: withhold spatial layers cleanly (§5)
    if (Array.isArray(round?.flags) && round.flags.includes('spatial_disabled_oob_gt_2pct')) {
      drawPaneHeader(ctx, 16, 14, 'Spatial layer withheld', 'Out-of-bounds quality gate active', occupiedBoxes);
      renderMapLabelsLayer();
      ctx.restore();
      return null;
    }

    // Handle paired round already ended at tMs (§7)
    if (isPaired && tMs > round.end) {
      const endLabel = `Other round ended at +${(round.end / 1000).toFixed(1)} s`;
      drawPaneHeader(ctx, 16, 14, scene.pairedClipLabel || `Evidence R${round.number}`, endLabel, occupiedBoxes);
      renderMapLabelsLayer();
      ctx.restore();
      return null;
    }

    const cueMeta = getDrillCueMeta(entry);
    const focalId = resolveFocalPlayerId(round, state, entry);
    const activeBarriers = (entry?.volumes ?? []).filter(
      (v) => v.kind === 'barrier' && tMs >= v.startMs && (v.endMs == null || tMs < v.endMs)
    );
    const moveOcclusionFn = buildMoveOcclusionFn(mapDef, obstacleRects, activeBarriers);

    const frame = round
      ? projectFrame(scene, tMs, {
          side,
          observedOnly: Boolean(state.observedOnly),
          focalId,
          selectedBeatKey: state.selectedBeatKey ?? null,
          combatWindowMs: COMBAT_WINDOW_MS,
          isOccluded: moveOcclusionFn,
        })
      : null;

    // Split Compare pane headers (§5/§7 & 02-replay-op.jpg)
    if (compareActive && round && frame) {
      const countText = `${frame.aliveCount.defender}v${frame.aliveCount.attacker}`;
      let paneTitle;
      let paneSub;
      if (isDrill) {
        const variantLetter = (entry?.variant ?? (isPaired ? 'b' : 'a')).toUpperCase();
        const roleTag = cueMeta?.holdRole === 'deep' ? 'Deep' : 'Forward';
        paneTitle = `${variantLetter} · ${roleTag} · ${countText}`;
        paneSub = `${entry?.label ?? ''} · ${isPaired ? scene.pairedClipLabel : scene.clipLabel}`.replace(/^\s*·\s*/, '');
      } else {
        paneTitle = `${isPaired ? (scene.pairedClipLabel ?? `Evidence R${round.number}`) : (scene.clipLabel ?? `Evidence R${round.number}`)} · ${countText}`;
        paneSub = isPaired
          ? (scene.pairedRole === 'evidence' ? 'Supporting evidence' : 'Exception')
          : (scene.primaryRole === 'exception' ? 'Exception' : 'Primary evidence');
      }
      drawPaneHeader(ctx, 16, 14, paneTitle, paneSub, occupiedBoxes);

      // Quiet map badge on top-right of each split pane
      const mapTitle = displayMapName(state.mode ?? 'fiction', mapDef?.id ?? state.query?.map ?? '');
      if (mapTitle) {
        ctx.save();
        ctx.font = `500 12px ${UI_FONT_FAMILY}`;
        const mw = ctx.measureText(mapTitle).width + 16;
        const mx = vp.width - mw - 16;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.strokeStyle = '#D2D2D7';
        ctx.lineWidth = 1;
        traceRoundedRect(ctx, mx, 14, mw, 26, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#515154';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(mapTitle, mx + 8, 27.5);
        ctx.restore();
        occupiedBoxes.push({ x: mx - 4, y: 10, w: mw + 8, h: 34 });
      }
    }

    // Impact QA mode replaces normal tactical replay when active
    const isEstimateView = state.query?.layer === 'estimate' || Boolean(options.impactMode);
    if (isEstimateView) {
      drawImpactQaLayer(ctx, state, round, tMs, vpCam, options, labelQueue);
    } else {
      // Layer 2: Floor-masked 8m origin heatmap (Atlas / Origin layer; hidden on drill Split Compare for symmetric 1:1 panes)
      const showHeatmap = !isPaired && !(compareActive && isDrill) && (state.query?.layer === 'origin' || state.lens === 'atlas');
      if (showHeatmap) {
        drawOriginHeatmapLayer(ctx, state, mapDef, round, vpCam, vp, paintedHotspots, occupiedBoxes, labelQueue);
      }

      if (round && frame) {
        const actorsById = new Map((round.actors ?? []).map((a) => [a.id, a]));
        const rosterTags = assignRosterTags(round.actors);
        const indexed = getIndexed(round, eventsIndex, isPaired ? cachedIndexedCompare : cachedIndexedMain);
        const segCtxBase = {
          observedOnly: Boolean(state.observedOnly),
          plantMs: eventsIndex?.plantMs ?? null,
          roundEndMs: round.end,
          isOccluded: moveOcclusionFn,
        };

        // Layer 3: Deployables & control volumes (trap, barrier, recon, smoke, flash + evidence casts)
        const volumeAbilities = new Set();
        for (const vol of frame.activeVolumes) {
          volumeAbilities.add(`${vol.owner ?? ''}|${vol.ability ?? ''}`);
          drawDeployableVolume(ctx, vol, vpCam, vp, paintedHotspots, labelQueue);
        }
        for (const cast of frame.activeCasts) {
          if (!hasValidXy(cast.pose)) continue;
          if (cast.ability === 'shard-lob') continue;
          if (isDrill && volumeAbilities.has(`${cast.ref?.subject ?? ''}|${cast.ability ?? ''}`)) continue;
          if (cast.phase !== 'prep' && cast.ref.ms > tMs) continue;
          const cp = vpCam.mmToScreen(cast.pose.xy);
          ctx.save();
          if (isPaired && compareActive && state.query?.layer === 'origin' && cast.phase === 'prep') {
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = '#0066CC';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, 12, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            labelQueue.push({
              priority: 2,
              x: cp.x,
              y: cp.y,
              text: `Exception R${round.number}`,
              pill: true,
              accent: true,
              offset: 16,
            });
          }
          ctx.strokeStyle = '#3A3A3C';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(cp.x - 4.5, cp.y);
          ctx.lineTo(cp.x + 4.5, cp.y);
          ctx.moveTo(cp.x, cp.y - 4.5);
          ctx.lineTo(cp.x, cp.y + 4.5);
          ctx.stroke();
          ctx.restore();
        }

        // Layer 4: Drill-only +-7 deg clipped sightline wedge (<= 36m, never in local/evidence)
        if (isDrill && mapDef) {
          const focalActor = frame.aliveActors.find((a) => a.id === focalId && a.xy);
          if (focalActor) {
            const aimRad = resolveActorAimRad(entry, focalActor, tMs);
            if (aimRad !== null) {
              drawDrillSightWedge(
                ctx,
                mapDef,
                vpCam,
                focalActor,
                aimRad,
                frame.activeVolumes,
                cueMeta?.holdRole ?? 'forward',
                labelQueue
              );
            }
          }
        }

        // Layer 5: Movement trails (3s all-alive, 8s focal) & genuine gap breaks (zero gap chords!)
        let focalGapBreaks = [];
        for (const actor of frame.actors) {
          if (!actor.alive && actor.status !== 'dead_marker') continue;
          const pSamples = indexed?.byPlayer.get(actor.id) ?? [];
          const isFocal = actor.id === focalId;
          const deathMs = eventsIndex?.deathByPlayer?.get(actor.id)?.ms ?? null;
          const breaks = drawActorTrailAndGaps(ctx, pSamples, actor, tMs, vpCam, {
            isFocal,
            ghost: false,
            showRoute: Boolean(options.showRoute),
            mapDef,
            obstacleRects,
            activeBarriers,
            segCtx: { ...segCtxBase, deathMs },
          });
          if (isFocal) {
            focalGapBreaks = breaks;
          }
          // Stationary hold footing bar (§5)
          if (actor.alive && actor.xy && actor.hold && isFocal) {
            const hp = vpCam.mmToScreen(actor.xy);
            ctx.save();
            ctx.strokeStyle = '#515154';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(hp.x - 7, hp.y + 11);
            ctx.lineTo(hp.x + 7, hp.y + 11);
            ctx.stroke();
            ctx.restore();
          }
        }

        // Split Compare: faint dashed ghost of LEFT focal actor on RIGHT/BOTTOM pane ONLY (§7)
        if (isPaired && compareActive && primaryFrameForGhost && primaryFocalId) {
          const leftFocal = primaryFrameForGhost.actors.find((a) => a.id === primaryFocalId);
          if (leftFocal && leftFocal.alive && leftFocal.xy) {
            const primaryRound = scene.primaryRound;
            const leftIndexed = getIndexed(primaryRound, scene.primaryEvents, cachedIndexedMain);
            const leftSamples = leftIndexed?.byPlayer.get(primaryFocalId) ?? [];
            drawActorTrailAndGaps(ctx, leftSamples, leftFocal, tMs, vpCam, {
              isFocal: true,
              ghost: true,
              showRoute: false,
              mapDef,
              obstacleRects,
              activeBarriers: [],
              segCtx: {
                observedOnly: Boolean(state.observedOnly),
                deathMs: scene.primaryEvents?.deathByPlayer?.get(primaryFocalId)?.ms ?? null,
                plantMs: scene.primaryEvents?.plantMs ?? null,
                roundEndMs: primaryRound?.end ?? null,
                isOccluded: moveOcclusionFn,
              },
            });

            const gp = vpCam.mmToScreen(leftFocal.xy);
            const leftAim = isDrill ? resolveActorAimRad(primaryEntryForGhost, leftFocal, tMs) : null;
            if (leftFocal.side === 'defender') {
              ctx.save();
              ctx.setLineDash([3, 2]);
              drawCutTriangle(ctx, gp.x, gp.y, leftAim !== null ? -leftAim : -Math.PI / 2, {
                stroke: '#8E8E93',
                hollow: true,
                size: 8.5,
              });
              ctx.restore();
            } else {
              drawHollowDiamond(ctx, gp.x, gp.y, { stroke: '#8E8E93', size: 8, dashed: true });
            }
            occupiedBoxes.push({ x: gp.x - 10, y: gp.y - 10, w: 20, h: 20 });

            // Role match annotation when paired round uses a different weapon holder (e.g. Soren / Lin, §7)
            if (focalId && focalId !== primaryFocalId) {
              const leftActors = new Map((primaryRound?.actors ?? []).map((a) => [a.id, a]));
              const lName = formatPlayerDisplayName(primaryFocalId, leftActors, state.mode);
              const rName = formatPlayerDisplayName(focalId, actorsById, state.mode);
              labelQueue.push({
                priority: 5,
                x: gp.x,
                y: gp.y,
                text: `Role match · ${lName} / ${rName}`,
                color: '#6E6E73',
                pill: true,
                offset: 14,
                requireClear: true,
              });
            }
          }
        }

        // Layer 6: Combat vectors (2.25px, 1.2s playback window or selected beat)
        const activeBlockingSmokes = frame.activeVolumes.filter((v) => v.kind === 'smoke' && v.blocksSight);
        for (const ev of frame.activeCombat) {
          if (ev.isAnalyticalQa) continue;
          if (!ev.hasVector || !ev.xy || !ev.victim) continue;
          const a = vpCam.mmToScreen(ev.xy);
          const b = vpCam.mmToScreen(ev.victim);
          const angle = Math.atan2(b.y - a.y, b.x - a.x);
          const hasLos = !mapDef || hasLineOfSightCm(
            [ev.xy[0] / 10, ev.xy[1] / 10],
            [ev.victim[0] / 10, ev.victim[1] / 10],
            {
              outerShell: mapDef.outerShell,
              obstacles: obstacleRects,
              barriers: activeBarriers,
              smokes: activeBlockingSmokes,
            }
          );

          ctx.save();
          if (hasLos) {
            ctx.strokeStyle = '#0066CC';
            ctx.lineWidth = 2.25;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }

          if (ev.kind === 'kill') {
            if (hasLos) {
              drawArrowhead(ctx, b.x, b.y, angle, '#0066CC', 9);
            }
            drawDeathCross(ctx, b.x, b.y, { color: '#1D1D1F', size: 5.5 });
          } else {
            ctx.beginPath();
            ctx.arc(b.x, b.y, 5, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.strokeStyle = '#0066CC';
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          ctx.restore();

          const mx = hasLos ? (a.x + b.x) / 2 : b.x;
          const my = hasLos ? (a.y + b.y) / 2 : b.y;
          paintedHotspots.push({
            kind: 'event',
            viewport: vp.id,
            id: ev.key,
            key: ev.key,
            mark: null,
            event: ev,
            x: vp.x + mx,
            y: vp.y + my,
            radius: 18,
          });

          labelQueue.push({
            priority: 1,
            x: mx,
            y: my,
            text: formatCombatCaption(ev, actorsById, state.mode ?? 'fiction'),
            pill: true,
            accent: false,
            bold: true,
            offset: 14,
          });
        }

        // Drill compare cue caption ("Screen held · Voss alive") strictly at [compareCueMs, compareCueMs + COMBAT_WINDOW_MS] (zero spoiler)
        if (
          isDrill
          && compareActive
          && cueMeta?.compareCaption
          && Number.isFinite(cueMeta.compareCueMs)
          && 0 <= tMs - cueMeta.compareCueMs
          && tMs - cueMeta.compareCueMs <= COMBAT_WINDOW_MS
          && frame.activeCombat.length === 0
        ) {
          const smokeVol = frame.activeVolumes.find((v) => v.kind === 'smoke' && v.blocksSight);
          const anchorPt = smokeVol?.centerCm
            ? vpCam.worldToScreen(smokeVol.centerCm[0], smokeVol.centerCm[1])
            : { x: vp.width * 0.5, y: vp.height * 0.5 };
          labelQueue.push({
            priority: 1,
            x: anchorPt.x,
            y: anchorPt.y + 18,
            text: cueMeta.compareCaption,
            pill: true,
            bold: true,
            offset: 12,
          });
        }

        // Layer 7: Actors (D1-D5 solid cut triangles, A1-A5 hollow diamonds), death X (1.2s), and spike
        const holdMark = state.view?.marks?.find((m) => m.kind === 'forward') ?? null;
        for (const actor of frame.actors) {
          const tag = rosterTags.get(actor.id) ?? '';
          const isFocal = actor.id === focalId;

          if (actor.status === 'dead_marker' && actor.xy) {
            const dp = vpCam.mmToScreen(actor.xy);
            drawDeathCross(ctx, dp.x, dp.y, { color: '#1D1D1F', size: 6 });
            occupiedBoxes.push({ x: dp.x - 9, y: dp.y - 9, w: 18, h: 18 });
            labelQueue.push({
              priority: 2,
              x: dp.x,
              y: dp.y,
              text: `${formatPlayerDisplayName(actor.id, actorsById, state.mode)} (${tag})`,
              pill: false,
              offset: 12,
              requireClear: true,
            });
            continue;
          }

          if (!actor.alive || !actor.xy) continue;
          const pt = vpCam.mmToScreen(actor.xy);
          const aimRad = isDrill ? resolveActorAimRad(entry, actor, tMs) : null;
          const screenAngle = aimRad !== null ? -aimRad : -Math.PI / 2;
          const size = isFocal ? 9 : 8;

          if (actor.side === 'defender') {
            drawCutTriangle(ctx, pt.x, pt.y, screenAngle, {
              fill: '#1D1D1F',
              stroke: '#1D1D1F',
              hollow: actor.status === 'hollow',
              size,
              ring: isFocal && !compareActive ? 'rgba(0, 102, 204, 0.35)' : null,
            });
          } else {
            drawHollowDiamond(ctx, pt.x, pt.y, {
              stroke: '#1D1D1F',
              size,
              dashed: actor.status === 'hollow',
              ring: isFocal && !compareActive ? 'rgba(0, 102, 204, 0.35)' : null,
            });
          }

          occupiedBoxes.push({ x: pt.x - 10, y: pt.y - 10, w: 20, h: 20 });
          paintedHotspots.push({
            kind: 'actor',
            viewport: vp.id,
            id: actor.id,
            key: isFocal && holdMark ? holdMark.key : actor.id,
            mark: isFocal ? holdMark : null,
            actor,
            x: vp.x + pt.x,
            y: vp.y + pt.y,
            radius: 16,
          });

          const actorLabel = isFocal && !compareActive && vp.width >= 480 && actor.weapons.length > 0
            ? `${tag} · ${formatPlayerDisplayName(actor.id, actorsById, state.mode)} · ${formatWeaponDisplayName(actor.weapons[0])}`
            : tag;
          labelQueue.push({
            priority: isFocal ? 2 : 3,
            x: pt.x,
            y: pt.y,
            text: actorLabel,
            bold: isFocal,
            pill: false,
            offset: 12,
            requireClear: !isFocal,
            allowSecondRing: true,
          });
        }

        drawSpikeIndicator(ctx, frame, round, entry, vpCam, occupiedBoxes);

        // Genuine focal gap label (at most one, never reveals future recovery timestamp before tMs reaches it!)
        if (focalGapBreaks.length > 0) {
          const latestGap = focalGapBreaks[focalGapBreaks.length - 1];
          const gapText = formatGapRangeLabel(latestGap.startMs, latestGap.endMs);
          labelQueue.push({
            priority: 3,
            x: latestGap.exitPt.x,
            y: latestGap.exitPt.y,
            text: gapText,
            color: '#6E6E73',
            pill: true,
            offset: 12,
            requireClear: false,
          });
        }

        // Rehearsal "Your plan" dashed outline (§4, primary pane only)
        if (!isPaired && options.planOverlay) {
          drawPlanOverlay(ctx, options.planOverlay, vpCam, labelQueue);
        }
      }
    }

    // Layer 7b: Static architectural map callouts placed dynamically so they never overlap actors/spike
    renderMapLabelsLayer();

    // Layer 8: 8-direction collision-avoidant >= 12px tabular labels in strict priority order
    labelQueue.sort((a, b) => a.priority - b.priority);
    const labelEnv = {
      occupiedBoxes,
      obstacleBoxes,
      outerShellScreen,
      viewportW: vp.width,
      viewportH: vp.height,
    };
    for (const item of labelQueue) {
      drawLabelItem(ctx, item, labelEnv);
    }

    ctx.restore();
    return { frame, focalId };
  }

  /**
   * Render one frame onto the CAD canvas.
   * Preserves 4-arg signature while accepting optional 5th `options` object.
   *
   * @param {any} state
   * @param {any} mapDef
   * @param {number} tMs
   * @param {Array<any>} [footprintBins=[]]
   * @param {{
   *   scene?: any,
   *   isMobile?: boolean,
   *   calibrationDemo?: any,
   *   impactMode?: 'geometry' | 'calibrated-demo' | 'withheld' | null,
   *   reservedRects?: Array<{ x: number, y: number, w?: number, h?: number, width?: number, height?: number }>,
   *   planOverlay?: { targetCm: [number, number], radiusCm?: number, statusLabel?: string, clearValid?: boolean } | null,
   *   showRoute?: boolean,
   *   sessionId?: string | null,
   *   previewTarget?: boolean,
   * }} [options={}]
   * @returns {number} Elapsed draw time in ms.
   */
  function render(state, mapDef, tMs, footprintBins = [], options = {}) {
    const t0 = performance.now();
    const isExpired = Boolean(!state || state.expired || state.error?.code === 'EXPIRED');

    if (isExpired) {
      purge();
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#F5F5F7';
        ctx.fillRect(0, 0, cssWidth, cssHeight);
      }
      return performance.now() - t0;
    }

    const isMobile = Boolean(options.isMobile ?? (cssWidth < 720));
    const compareActive = Boolean(state.compareActive);
    const scene = options.scene ?? synthesizeFallbackScene(state);

    paintedHotspots = [];
    lastViewports = [];

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    if (compareActive) {
      const split = computeSplitViewports(cssWidth, cssHeight, isMobile);
      const primaryVp = split.viewports[0];
      const pairedVp = split.viewports[1];
      // Shared equal-scale derived camera sized to the tighter pane so both panes have exact 1:1 scale
      const sharedVpSize = {
        width: Math.min(primaryVp.width, pairedVp.width),
        height: Math.min(primaryVp.height, pairedVp.height),
      };
      const sharedCam = createDerivedViewportCamera(camera, sharedVpSize, cssWidth, cssHeight);
      const compareTag = `split-${split.orientation}`;

      ensureBase(
        mapDef,
        state,
        tMs,
        footprintBins,
        sharedVpSize.width,
        sharedVpSize.height,
        sharedCam,
        compareTag,
        options.sessionId ?? null
      );

      lastViewports = [
        { ...primaryVp, camera: sharedCam },
        { ...pairedVp, camera: sharedCam },
      ];

      const leftRes = paintViewport({
        state,
        scene,
        side: 'primary',
        mapDef,
        tMs,
        footprintBins,
        vp: primaryVp,
        vpCam: sharedCam,
        options,
        primaryFrameForGhost: null,
        primaryEntryForGhost: null,
        primaryFocalId: null,
        compareActive: true,
      });

      paintViewport({
        state,
        scene,
        side: 'paired',
        mapDef,
        tMs,
        footprintBins,
        vp: pairedVp,
        vpCam: sharedCam,
        options,
        primaryFrameForGhost: leftRes?.frame ?? null,
        primaryEntryForGhost: scene.primary ?? null,
        primaryFocalId: leftRes?.focalId ?? null,
        compareActive: true,
      });

      // Crisp 1px split divider line
      ctx.save();
      ctx.strokeStyle = '#D2D2D7';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(split.divider.x1 + 0.5, split.divider.y1 + 0.5);
      ctx.lineTo(split.divider.x2 + 0.5, split.divider.y2 + 0.5);
      ctx.stroke();
      ctx.restore();
    } else {
      const singleVp = { id: 'single', side: 'primary', x: 0, y: 0, width: cssWidth, height: cssHeight };
      ensureBase(
        mapDef,
        state,
        tMs,
        footprintBins,
        cssWidth,
        cssHeight,
        camera,
        'single',
        options.sessionId ?? null
      );

      lastViewports = [{ ...singleVp, camera }];

      if (state.view) {
        paintViewport({
          state,
          scene,
          side: 'primary',
          mapDef,
          tMs,
          footprintBins,
          vp: singleVp,
          vpCam: camera,
          options,
          primaryFrameForGhost: null,
          primaryEntryForGhost: null,
          primaryFocalId: null,
          compareActive: false,
        });
      } else if (offscreen) {
        ctx.drawImage(offscreen, 0, 0, cssWidth, cssHeight);
      } else {
        drawScaleBar10m(ctx, camera, cssWidth, cssHeight);
      }
    }

    return performance.now() - t0;
  }

  /**
   * Hit-test CSS screen coordinates `(sx, sy)` against the exact viewport camera & hotspots
   * used during the latest `render()`.
   *
   * @param {number} sx
   * @param {number} sy
   * @returns {{
   *   kind: 'mark' | 'actor' | 'event' | 'volume',
   *   viewport: 'single' | 'left' | 'right' | 'top' | 'bottom',
   *   id: string,
   *   key: string,
   *   mark: any,
   *   worldCm: { x: number, y: number } | null,
   *   x: number,
   *   y: number,
   *   radius: number,
   * } | null}
   */
  function hitTest(sx, sy) {
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || paintedHotspots.length === 0) {
      return null;
    }

    const activeVp = lastViewports.find(
      (vp) => sx >= vp.x && sx <= vp.x + vp.width && sy >= vp.y && sy <= vp.y + vp.height
    ) ?? lastViewports[0] ?? null;

    if (!activeVp) return null;

    // Prefer combat events > actors > volumes > origin marks when overlapping inside the same viewport
    const priorityOf = (kind) => (
      kind === 'event' ? 0 : kind === 'actor' ? 1 : kind === 'volume' ? 2 : 3
    );

    let best = null;
    let bestPriority = Infinity;
    let bestDist = Infinity;

    for (const h of paintedHotspots) {
      if (h.viewport !== activeVp.id) continue;
      const d = Math.hypot(sx - h.x, sy - h.y);
      if (d > h.radius) continue;
      const p = priorityOf(h.kind);
      if (p < bestPriority || (p === bestPriority && d < bestDist)) {
        best = h;
        bestPriority = p;
        bestDist = d;
      }
    }

    if (!best) return null;
    const worldCm = activeVp.camera
      ? activeVp.camera.screenToWorld(sx - activeVp.x, sy - activeVp.y)
      : null;

    return {
      ...best,
      worldCm,
    };
  }

  return {
    resize,
    invalidateBase,
    purge,
    render,
    hitTest,
  };
}
