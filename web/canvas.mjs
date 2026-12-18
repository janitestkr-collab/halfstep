/**
 * High-craft 60fps Canvas 2D CAD renderer (§7.2, §7.3, §10).
 * - Static offscreen architectural base layer redrawn only on resize / zoom / pan / map change.
 * - Single crisp foreground pass for View A (Setup Origins), View B (Forward Holds & Compare),
 *   and Illustrative Analytical Projectile QA.
 * - World-space hit testing for every clickable hotspot mark.
 */

import {
  CELL_SIZE_CM,
  getMapObstacleRects,
  segmentIntersectsRectCm,
  clipRayAgainstRectsCm,
} from '../fiction/avenues.mjs';
import { drawFictionBase, drawEmpiricalFootprint } from './footprint.mjs';
import {
  indexRoundSamples,
  samplePlayerAt,
  formatElapsedMs,
  MAX_INTERP_GAP_MS,
  MAX_INTERP_SPEED_MPS,
} from './cursor.mjs';

const NON_DIRECTIONAL_OR_REMOTE_ABILITIES = new Set([
  'dark-cover',
  'sky-smoke',
  'ruse',
  'nebula-dissipate',
  'rendezvous',
  'smoke-veil'
]);

/**
 * Compute canonical world-space cm rectangle for a cell [cx, cy] anchored at bounds.min (P1-8).
 * Matches engine/incidence.mjs cellBoundsCm exactly.
 *
 * @param {[number, number]} cell
 * @param {[[number, number], [number, number]]} boundsCm
 * @param {number} [cellSizeCm=CELL_SIZE_CM]
 */
export function computeCellRectCm(cell, boundsCm, cellSizeCm = CELL_SIZE_CM) {
  const minX = boundsCm?.[0]?.[0] ?? 0;
  const minY = boundsCm?.[0]?.[1] ?? 0;
  return {
    rx: minX + cell[0] * cellSizeCm,
    ry: minY + cell[1] * cellSizeCm,
    rw: cellSizeCm,
    rh: cellSizeCm,
  };
}

/**
 * Compute validated directional sensitivity fan angles in screen radians strictly from
 * observed cast view vectors (P1-8, METHODOLOGY.md §3.1).
 * Suppresses remote/non-directional abilities, near-vertical aim (||v_xy|| < 0.05),
 * degraded/non-ok poses, timestamp reversals, or >45 deg disagreement.
 *
 * @param {{
 *   casts: any[],
 *   roundFlags?: string[],
 *   corridorWidthM?: number
 * }} params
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
  // Canvas Y points downward while world Y points upward -> negate angle for screen space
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

function createOffscreen(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Draw a crisp 45-degree blueprint hatch clipped to a rectangle.
 */
function drawHatchedRect(ctx, x, y, w, h, strokeStyle, fillStyle) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.fillStyle = fillStyle;
  ctx.fill();
  ctx.clip();

  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 1;
  const step = 9;
  for (let d = -h; d < w + h; d += step) {
    ctx.beginPath();
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d - h, y + h);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = '#0066CC';
  ctx.lineWidth = 1.1;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

/**
 * Draw an architectural dimension callout line with clean tick marks beside the West Cut lane.
 */
function drawDimensionLine(ctx, x1, y1, x2, y2, offsetPx) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 12) return;
  const nx = (-dy / len) * offsetPx;
  const ny = (dx / len) * offsetPx;

  ctx.save();
  ctx.strokeStyle = '#8E8E93';
  ctx.lineWidth = 0.9;
  // Extension ticks
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 + nx * 1.15, y1 + ny * 1.15);
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 + nx * 1.15, y2 + ny * 1.15);
  // Main dimension shaft
  ctx.moveTo(x1 + nx, y1 + ny);
  ctx.lineTo(x2 + nx, y2 + ny);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a cut graphite directional triangle (View B defender mark).
 */
function drawActorTriangle(ctx, x, y, angleRad, { fill = '#1D1D1F', stroke = '#1D1D1F', hollow = false, size = 10 } = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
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

function boxesOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function collectMapAvoidBoxes(ctx, mapDef, camera) {
  const labelBoxes = [];
  const obstacleBoxes = [];
  if (!mapDef) return { labelBoxes, obstacleBoxes };

  ctx.save();
  for (const label of mapDef.labels ?? []) {
    const pt = camera.worldToScreen(label.x, label.y);
    ctx.font = label.role === 'title'
      ? '600 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif'
      : '500 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
    const textW = ctx.measureText(label.text).width;
    const padX = 8;
    const padY = 6;
    labelBoxes.push({
      x: pt.x - textW / 2 - padX,
      y: pt.y - 8 - padY,
      w: textW + padX * 2,
      h: 16 + padY * 2,
    });
  }
  ctx.restore();

  for (const rect of getMapObstacleRects(mapDef)) {
    const tl = camera.worldToScreen(rect.minX, rect.maxY);
    const br = camera.worldToScreen(rect.maxX, rect.minY);
    obstacleBoxes.push({
      x: tl.x - 4,
      y: tl.y - 4,
      w: br.x - tl.x + 8,
      h: br.y - tl.y + 8,
    });
  }
  return { labelBoxes, obstacleBoxes };
}

function pointInPolygon(x, y, poly) {
  if (poly.length < 3) return true;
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

function chooseCleanBox(anchorX, anchorY, w, h, {
  occupiedBoxes = [],
  obstacleBoxes = [],
  outerShellScreen = null,
  canvasW = 1000,
  canvasH = 700,
  offset = 14,
  requireClear = false,
} = {}) {
  const candidates = [
    { x: anchorX + offset, y: anchorY - h / 2 },
    { x: anchorX + offset * 0.75, y: anchorY - h - 8 },
    { x: anchorX + offset * 0.75, y: anchorY + 8 },
    { x: anchorX - w / 2, y: anchorY - h - offset * 0.75 },
    { x: anchorX - w / 2, y: anchorY + offset * 0.75 },
    { x: anchorX - offset - w, y: anchorY - h / 2 },
    { x: anchorX - offset * 0.75 - w, y: anchorY - h - 8 },
    { x: anchorX - offset * 0.75 - w, y: anchorY + 8 },
  ];
  let best = null;
  let bestScore = Infinity;
  for (const cand of candidates) {
    const box = { x: cand.x, y: cand.y, w, h };
    const outOfBounds = box.x < 8 || box.y < 8 || box.x + box.w > canvasW - 8 || box.y + box.h > canvasH - 8;
    let score = outOfBounds ? 1000 : 0;
    for (const occ of occupiedBoxes) {
      if (boxesOverlap(box, occ)) score += 100;
    }
    if (outerShellScreen) {
      const leftIn = pointInPolygon(box.x + 2, box.y + box.h / 2, outerShellScreen);
      const rightIn = pointInPolygon(box.x + box.w - 2, box.y + box.h / 2, outerShellScreen);
      if (!leftIn || !rightIn) score += 30;
    }
    for (const obs of obstacleBoxes) {
      if (boxesOverlap(box, obs)) score += 10;
    }
    if (score === 0) return box;
    if (score < bestScore) {
      bestScore = score;
      best = box;
    }
  }
  if (requireClear && bestScore >= 100) return null;
  return best;
}

function isContinuousSegment(prevSample, nextSample, obstacleRects) {
  if (prevSample.alive === false || nextSample.alive === false) return false;
  const dtMs = nextSample.ms - prevSample.ms;
  if (dtMs <= 0 || dtMs > MAX_INTERP_GAP_MS) return false;
  const distM = Math.hypot(nextSample.xy[0] - prevSample.xy[0], nextSample.xy[1] - prevSample.xy[1]) / 1000;
  if (distM / (dtMs / 1000) > MAX_INTERP_SPEED_MPS) return false;
  if (obstacleRects.length > 0) {
    const x1 = prevSample.xy[0] / 10;
    const y1 = prevSample.xy[1] / 10;
    const x2 = nextSample.xy[0] / 10;
    const y2 = nextSample.xy[1] / 10;
    for (const rect of obstacleRects) {
      if (segmentIntersectsRectCm(x1, y1, x2, y2, rect, 0)) return false;
    }
  }
  return true;
}

function drawTrailExitBreak(ctx, exitPt, dirPx, camera, obstacleRects, ghost) {
  const ringR = ghost ? 3.2 : 3.8;
  if (dirPx) {
    const stubStartX = exitPt.x + dirPx.x * (ringR + 0.8);
    const stubStartY = exitPt.y + dirPx.y * (ringR + 0.8);
    const fullEndX = stubStartX + dirPx.x * 14;
    const fullEndY = stubStartY + dirPx.y * 14;
    const wStart = camera.screenToWorld(stubStartX, stubStartY);
    const wEnd = camera.screenToWorld(fullEndX, fullEndY);
    const clipT = clipRayAgainstRectsCm(
      wStart.x,
      wStart.y,
      wEnd.x - wStart.x,
      wEnd.y - wStart.y,
      obstacleRects,
      30
    );
    if (clipT > 0.15) {
      const endX = stubStartX + (fullEndX - stubStartX) * clipT;
      const endY = stubStartY + (fullEndY - stubStartY) * clipT;
      const grad = ctx.createLinearGradient(stubStartX, stubStartY, endX, endY);
      grad.addColorStop(0, ghost ? 'rgba(174, 174, 178, 0.75)' : 'rgba(110, 110, 115, 0.8)');
      grad.addColorStop(1, 'rgba(110, 110, 115, 0)');
      ctx.save();
      ctx.setLineDash([3, 2.5]);
      ctx.strokeStyle = grad;
      ctx.lineWidth = ghost ? 1.15 : 1.35;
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
  ctx.lineWidth = ghost ? 1.25 : 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawTrailReentryMark(ctx, entryPt, ghost) {
  const ringR = ghost ? 3.5 : 4.2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(entryPt.x, entryPt.y, ringR, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = ghost ? '#AEAEB2' : '#515154';
  ctx.lineWidth = ghost ? 1.25 : 1.6;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(entryPt.x, entryPt.y, 1.3, 0, Math.PI * 2);
  ctx.fillStyle = ghost ? '#AEAEB2' : '#515154';
  ctx.fill();
  ctx.restore();
}

function drawGapMicroBadge(ctx, anchorPt, { occupiedBoxes, obstacleBoxes, outerShellScreen, canvasW, canvasH }) {
  ctx.save();
  ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
  const text = 'gap';
  const padX = 5;
  const h = 17;
  const w = ctx.measureText(text).width + padX * 2;
  const box = chooseCleanBox(anchorPt.x, anchorPt.y, w, h, {
    occupiedBoxes,
    obstacleBoxes,
    outerShellScreen,
    canvasW,
    canvasH,
    offset: 10,
    requireClear: true,
  });
  if (!box) {
    ctx.restore();
    return;
  }
  occupiedBoxes.push({ x: box.x - 3, y: box.y - 3, w: box.w + 6, h: box.h + 6 });
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#D2D2D7';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#6E6E73';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, box.x + padX, box.y + h / 2 + 0.5);
  ctx.restore();
}

/**
 * Draw a floating architectural callout pill (e.g. "+12.4 s").
 */
function drawCalloutPill(ctx, x, y, text, opts = {}) {
  const {
    accent = false,
    occupiedBoxes = null,
    obstacleBoxes = null,
    outerShellScreen = null,
    canvasW = 1000,
    canvasH = 700,
    offset = 16,
  } = opts;
  ctx.save();
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
  const padX = 8;
  const h = 24;
  const textW = ctx.measureText(text).width;
  const w = textW + padX * 2;
  let bx = x;
  let by = y - h / 2;

  if (occupiedBoxes) {
    const placed = chooseCleanBox(x, y, w, h, {
      occupiedBoxes,
      obstacleBoxes: obstacleBoxes ?? [],
      outerShellScreen,
      canvasW,
      canvasH,
      offset,
    });
    if (placed) {
      bx = placed.x;
      by = placed.y;
      occupiedBoxes.push({ x: bx - 4, y: by - 4, w: w + 8, h: h + 8 });
    }
  }

  ctx.fillStyle = accent ? '#0066CC' : '#FFFFFF';
  ctx.strokeStyle = accent ? '#0066CC' : '#D2D2D7';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accent ? '#FFFFFF' : '#1D1D1F';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + padX, by + h / 2 + 0.5);
  ctx.restore();
}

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

  // Interactive hotspot registry for hit-testing in screen/world space
  let paintedHotspots = [];

  function resize(width, height, deviceRatio = window.devicePixelRatio || 1) {
    cssWidth = Math.max(200, Math.floor(width));
    cssHeight = Math.max(200, Math.floor(height));
    dpr = Math.min(2, Math.max(1, deviceRatio));
    canvasEl.width = Math.round(cssWidth * dpr);
    canvasEl.height = Math.round(cssHeight * dpr);
    canvasEl.style.width = `${cssWidth}px`;
    canvasEl.style.height = `${cssHeight}px`;
    const pad = cssWidth < 520 ? 18 : 44;
    camera.setViewport(cssWidth, cssHeight, pad);
    baseDirty = true;
  }

  function invalidateBase() {
    baseDirty = true;
  }

  function ensureBase(mapDef, state, footprintBins = []) {
    const mode = state.mode;
    const camState = camera.getState();
    const boundsKey = state.activeReplay?.round?.bounds ? JSON.stringify(state.activeReplay.round.bounds) : 'default';
    const expiredFlag = state.error?.code === 'EXPIRED' ? 'expired' : 'ok';
    const fpKey = `${footprintBins.length}:${footprintBins[0]?.xCm ?? ''}:${footprintBins[0]?.yCm ?? ''}`;
    const key = `${mode}|${expiredFlag}|${mapDef?.id ?? state.query.map}|${boundsKey}|${fpKey}|${cssWidth}x${cssHeight}@${dpr}|${camState.zoom.toFixed(4)}|${camState.panX.toFixed(1)},${camState.panY.toFixed(1)}`;
    if (!baseDirty && offscreen && key === lastKey) return;

    offscreen = createOffscreen(Math.round(cssWidth * dpr), Math.round(cssHeight * dpr));
    const octx = offscreen.getContext('2d');
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (state.error?.code === 'EXPIRED') {
      octx.fillStyle = '#F5F5F7';
      octx.fillRect(0, 0, cssWidth, cssHeight);
    } else if (mode === 'fiction' && mapDef) {
      drawFictionBase(octx, mapDef, camera, cssWidth, cssHeight);
    } else {
      drawEmpiricalFootprint(octx, footprintBins, camera, cssWidth, cssHeight);
    }
    lastKey = key;
    baseDirty = false;
  }

  function getIndexed(round, cacheSlot) {
    if (!round) return null;
    if (cacheSlot.key !== round.key) {
      cacheSlot.key = round.key;
      cacheSlot.data = indexRoundSamples(round);
    }
    return cacheSlot.data;
  }

  /**
   * Draw View A (Setup Origins): hatched lane, dimension ticks, origin crosses, open sensitivity fan.
   */
  function drawOriginOverlay(state, mapDef, tMs) {
    const view = state.view;
    if (!view) return;
    const originMarks = view.marks.filter((m) => m.kind === 'origin' || m.kind === 'fan');
    const selected = state.view.marks.find((m) => m.key === state.selectedMarkKey) ?? originMarks[0];
    const activeBoundsCm = mapDef?.boundsCm
      ?? (state.activeReplay?.round?.bounds
        ? [
            [state.activeReplay.round.bounds[0][0] / 10, state.activeReplay.round.bounds[0][1] / 10],
            [state.activeReplay.round.bounds[1][0] / 10, state.activeReplay.round.bounds[1][1] / 10],
          ]
        : camera.getState().boundsCm);

    // 1) Blue hatched search corridor along focused lane / cell (anchored to bounds.min, P1-8)
    if (selected) {
      const laneDef = mapDef?.lanes?.west_cut;
      const isWest = selected.cell[0] === (laneDef?.primaryCell?.[0] ?? 2);
      const halfWidthCm = Math.max(200, (state.corridorWidthM || 4) * 100);
      let rx;
      let ry;
      let rw;
      let rh;
      if (isWest && laneDef) {
        const cx = laneDef.centerCm[0];
        rx = cx - halfWidthCm;
        rw = halfWidthCm * 2;
        ry = laneDef.rectCm[1];
        rh = laneDef.rectCm[3];
      } else {
        ({ rx, ry, rw, rh } = computeCellRectCm(selected.cell, activeBoundsCm, CELL_SIZE_CM));
      }
      const tl = camera.worldToScreen(rx, ry + rh);
      const br = camera.worldToScreen(rx + rw, ry);
      drawHatchedRect(ctx, tl.x, tl.y, br.x - tl.x, br.y - tl.y, 'rgba(0, 102, 204, 0.24)', 'rgba(0, 102, 204, 0.08)');
      drawDimensionLine(ctx, tl.x, tl.y, tl.x, br.y, -18);
      drawDimensionLine(ctx, tl.x, tl.y, br.x, tl.y, 16);
    }

    // 2) Draw origin crosshairs & clickable hotspots for all origin marks
    const mainRound = state.activeReplay?.round;
    for (const mark of originMarks) {
      const pt = camera.mmToScreen(mark.at);
      const isSel = selected && mark.key === selected.key;
      paintedHotspots.push({
        key: mark.key,
        x: pt.x,
        y: pt.y,
        radius: isSel ? 24 : 18,
        mark,
      });

      // Open dashed directional sensitivity fan ONLY from validated cast bearings (P1-8, §4.1: NO probability label!)
      if (isSel) {
        const evidenceEventIds = new Set((mark.evidence ?? []).map((e) => e.event).filter(Boolean));
        const evidenceSubjects = new Set((mark.evidence ?? []).map((e) => e.subject).filter(Boolean));
        const matchingCasts = (mainRound?.casts ?? []).filter((c) => {
          if (evidenceEventIds.size > 0 && c.ref?.event && evidenceEventIds.has(c.ref.event)) return true;
          if (evidenceSubjects.size > 0 && c.ref?.subject && evidenceSubjects.has(c.ref.subject)) {
            return c.phase === state.query.phase || state.query.phase === null;
          }
          return false;
        });
        const validatedFan = computeValidatedCastFan({
          casts: matchingCasts,
          roundFlags: mainRound?.flags ?? [],
          corridorWidthM: state.corridorWidthM || 4,
        });
        if (validatedFan && validatedFan.lengthCm > 0) {
          const fanRadiusPx = Math.max(32, validatedFan.lengthCm * camera.getState().scalePxPerCm);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.arc(pt.x, pt.y, fanRadiusPx, validatedFan.startScreenRad, validatedFan.endScreenRad);
          ctx.closePath();
          ctx.fillStyle = 'rgba(0, 102, 204, 0.11)';
          ctx.fill();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = '#0066CC';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.restore();
        }

        // Selected crisp circle ring
        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 14, 0, Math.PI * 2);
        ctx.strokeStyle = '#0066CC';
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.restore();
      }

      // Precision CAD crosshair (+)
      const arm = isSel ? 7 : 5;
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
    }

    // 3) Individual cast crosses from the active round (and ghost cast when Compare active!)
    if (mainRound) {
      for (const c of mainRound.casts ?? []) {
        if (!c.pose.xy) continue;
        // Hide live casts until observed at tMs; always show prep casts in setup view
        if (c.phase !== 'prep' && c.ref.ms > tMs) continue;
        const cp = camera.mmToScreen(c.pose.xy);
        ctx.save();
        ctx.strokeStyle = '#1D1D1F';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(cp.x - 5, cp.y);
        ctx.lineTo(cp.x + 5, cp.y);
        ctx.moveTo(cp.x, cp.y - 5);
        ctx.lineTo(cp.x, cp.y + 5);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Ghost exception origin during Hold Space Compare in View A!
    if (state.compareActive && state.compareReplay?.round) {
      const compRound = state.compareReplay.round;
      for (const c of compRound.casts ?? []) {
        if (c.phase !== 'prep' || !c.pose.xy) continue;
        const cp = camera.mmToScreen(c.pose.xy);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#0066CC';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, 13, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        drawCalloutPill(ctx, cp.x + 18, cp.y, `Exception R${compRound.number}`, { accent: true });
      }
    }
  }

  /**
   * Draw focal defender trajectory trail with architectural open trail breaks (never wall-piercing chords).
   */
  function drawActorTrajectory(samples, tMs, { accentContested = true, ghost = false, obstacleRects = [] } = {}) {
    if (!samples || samples.length === 0) return [];

    let lastValid = null;
    let lastValidPt = null;
    let lastDirPx = null;
    let sawExplicitGap = false;
    const breaks = [];

    for (const s of samples) {
      if (s.ms > tMs) break;
      if (s.gap || !s.xy) {
        if (lastValid && lastValid.ms >= 0) {
          sawExplicitGap = true;
        }
        continue;
      }
      if (s.ms < 0) continue;

      const pt = camera.mmToScreen(s.xy);
      if (lastValid && lastValidPt) {
        if (!sawExplicitGap && isContinuousSegment(lastValid, s, obstacleRects)) {
          const isContested = accentContested && !ghost && s.ms >= 10000 && s.ms <= 16000;
          ctx.save();
          if (ghost) ctx.setLineDash([4, 4]);
          ctx.strokeStyle = ghost ? '#8E8E93' : (isContested ? '#0066CC' : '#3A3A3C');
          ctx.lineWidth = isContested ? 2.4 : 1.6;
          ctx.beginPath();
          ctx.moveTo(lastValidPt.x, lastValidPt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
          ctx.restore();

          const segDx = pt.x - lastValidPt.x;
          const segDy = pt.y - lastValidPt.y;
          const segLen = Math.hypot(segDx, segDy);
          if (segLen >= 1.5) {
            lastDirPx = { x: segDx / segLen, y: segDy / segLen };
          }
        } else {
          // Telemetry gap (>2s, >9 m/s, explicit gap, or obstacle): open break, NEVER a straight chord!
          breaks.push({
            exitPt: lastValidPt,
            exitDirPx: lastDirPx,
            entryPt: pt,
          });
          lastDirPx = null;
        }
      }
      lastValid = s;
      lastValidPt = pt;
      sawExplicitGap = false;
    }

    for (const brk of breaks) {
      drawTrailExitBreak(ctx, brk.exitPt, brk.exitDirPx, camera, obstacleRects, ghost);
      drawTrailReentryMark(ctx, brk.entryPt, ghost);
    }

    const openGapAfterLast = lastValid && lastValidPt
      && (sawExplicitGap || (tMs - lastValid.ms > MAX_INTERP_GAP_MS));
    if (openGapAfterLast) {
      drawTrailExitBreak(ctx, lastValidPt, lastDirPx, camera, obstacleRects, ghost);
    }

    return breaks;
  }

  /**
   * Draw View B (Forward Holds / Synced Replay + Ghost Compare).
   */
  function drawReplayOverlay(state, mapDef, tMs) {
    const mainRound = state.activeReplay?.round;
    if (!mainRound) return;
    const indexedMain = getIndexed(mainRound, cachedIndexedMain);
    const defaultWeapon = state.mode === 'local' ? 'operator' : 'long-rifle';
    const activeWeapon = state.query.weapons[0] || defaultWeapon;
    const primarySpan = mainRound.spans.find((s) => s.weapon === activeWeapon) ?? mainRound.spans[0];
    const focalPlayerId = primarySpan?.player ?? mainRound.casts[0]?.ref?.subject ?? mainRound.actors[0]?.id;
    const obstacleRects = state.mode === 'fiction' ? getMapObstacleRects(mapDef) : [];
    const { labelBoxes, obstacleBoxes } = state.mode === 'fiction'
      ? collectMapAvoidBoxes(ctx, mapDef, camera)
      : { labelBoxes: [], obstacleBoxes: [] };
    const outerShellScreen = state.mode === 'fiction' && Array.isArray(mapDef?.outerShell)
      ? mapDef.outerShell.map((pt) => {
          const sp = camera.worldToScreen(pt[0], pt[1]);
          return [sp.x, sp.y];
        })
      : null;
    const occupiedBoxes = [...labelBoxes];

    // 1) Draw focal defender trail with clean open breaks + observed contested segment in #0066CC
    const focalSamples = indexedMain.byPlayer.get(focalPlayerId) ?? [];
    const focalBreaks = drawActorTrajectory(focalSamples, tMs, {
      accentContested: true,
      ghost: false,
      obstacleRects,
    });

    // 2) Draw non-focal actors subtly (only when observed, never leaking future)
    for (const actor of mainRound.actors) {
      if (actor.id === focalPlayerId) continue;
      const arr = indexedMain.byPlayer.get(actor.id);
      const pose = samplePlayerAt(arr, tMs, { observedOnly: state.observedOnly });
      if (!pose.xy || pose.status === 'gap' || pose.status === 'absent') continue;
      const pt = camera.mmToScreen(pose.xy);
      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
      if (actor.side === 'defender') {
        ctx.fillStyle = pose.status === 'hollow' ? '#FFFFFF' : '#6E6E73';
        ctx.strokeStyle = '#3A3A3C';
      } else {
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#8E8E93';
      }
      ctx.lineWidth = 1.25;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 3) Draw first-contact shot segment ONLY once observed (tMs >= beat.ref.ms, §7.3!)
    for (const beat of mainRound.beats ?? []) {
      if (beat.type !== 'player-damaged-player' || beat.ref.ms > tMs) continue;
      if (!beat.xy || !beat.victim) continue;
      if (beat.source === 'shard-lob' && state.query.layer !== 'estimate') continue;
      const a = camera.mmToScreen(beat.xy);
      const b = camera.mmToScreen(beat.victim);
      ctx.save();
      ctx.strokeStyle = '#0066CC';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      // Contact endpoint ring
      ctx.beginPath();
      ctx.arc(b.x, b.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 4) Draw ghost exception round ONLY during Compare active (§1 & §10)
    if (state.compareActive && state.compareReplay?.round) {
      const compRound = state.compareReplay.round;
      const indexedComp = getIndexed(compRound, cachedIndexedCompare);
      const compSpan = compRound.spans.find((s) => s.weapon === activeWeapon) ?? compRound.spans[0];
      const compPlayer = compSpan?.player ?? focalPlayerId;
      const compSamples = indexedComp.byPlayer.get(compPlayer) ?? [];

      if (tMs <= compRound.end) {
        drawActorTrajectory(compSamples, tMs, {
          accentContested: false,
          ghost: true,
          obstacleRects,
        });
        const ghostPose = samplePlayerAt(compSamples, tMs, { observedOnly: state.observedOnly });
        if (ghostPose.xy) {
          const gp = camera.mmToScreen(ghostPose.xy);
          drawActorTriangle(ctx, gp.x, gp.y, -Math.PI / 2, { stroke: '#6E6E73', hollow: true, size: 10 });
          occupiedBoxes.push({ x: gp.x - 12, y: gp.y - 12, w: 24, h: 24 });
        }
      }
    }

    // 5) Draw focal defender cut graphite triangle + collision-free live timestamp pill
    const focalPose = samplePlayerAt(focalSamples, tMs, { observedOnly: state.observedOnly });
    if (focalPose.xy) {
      const fp = camera.mmToScreen(focalPose.xy);
      drawActorTriangle(ctx, fp.x, fp.y, Math.PI / 2, {
        fill: '#1D1D1F',
        stroke: '#1D1D1F',
        hollow: focalPose.status === 'hollow',
        size: 10,
      });
      occupiedBoxes.push({ x: fp.x - 12, y: fp.y - 12, w: 24, h: 24 });
      drawCalloutPill(ctx, fp.x, fp.y, formatElapsedMs(tMs), {
        occupiedBoxes,
        obstacleBoxes,
        outerShellScreen,
        canvasW: cssWidth,
        canvasH: cssHeight,
        offset: 16,
      });

      // Register hotspot so clicking actor focuses it
      const holdMark = state.view?.marks.find((m) => m.kind === 'forward');
      if (holdMark) {
        paintedHotspots.push({ key: holdMark.key, x: fp.x, y: fp.y, radius: 22, mark: holdMark });
      }
    } else if (focalPose.status === 'gap') {
      // Explicitly show gap indicator at last known screen position without colliding with labels/obstacles
      const lastKnown = [...focalSamples].reverse().find((s) => s.ms <= tMs && s.xy && !s.gap);
      if (lastKnown) {
        const lp = camera.mmToScreen(lastKnown.xy);
        occupiedBoxes.push({ x: lp.x - 10, y: lp.y - 10, w: 20, h: 20 });
        drawCalloutPill(ctx, lp.x, lp.y, `gap (${formatElapsedMs(tMs)})`, {
          occupiedBoxes,
          obstacleBoxes,
          outerShellScreen,
          canvasW: cssWidth,
          canvasH: cssHeight,
          offset: 14,
        });
      }
    }

    // 6) Place subtle "gap" micro-badge near the latest completed break exit when not already showing a live gap pill
    if (focalPose.status !== 'gap' && focalBreaks.length > 0) {
      const latestBreak = focalBreaks[focalBreaks.length - 1];
      drawGapMicroBadge(ctx, latestBreak.exitPt, {
        occupiedBoxes,
        obstacleBoxes,
        outerShellScreen,
        canvasW: cssWidth,
        canvasH: cssHeight,
      });
    }
  }

  /**
   * Draw Illustrative Analytical Projectile QA overlay (§4.2 & §10).
   */
  function drawEstimateOverlay(state) {
    const mainRound = state.activeReplay?.round;
    if (!mainRound) return;
    const qaCast = mainRound.casts.find((c) => c.ability === 'shard-lob');
    if (!qaCast || !qaCast.pose.xy || !qaCast.zone.center) return;

    const origin = camera.mmToScreen(qaCast.pose.xy);
    const landing = camera.mmToScreen(qaCast.zone.center);

    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    ctx.lineTo(landing.x, landing.y);
    ctx.stroke();
    ctx.restore();

    // Cast origin square
    ctx.save();
    ctx.fillStyle = '#1D1D1F';
    ctx.fillRect(origin.x - 4, origin.y - 4, 8, 8);
    ctx.restore();

    // Analytical landing cross + ring (explicitly labeled Geometry QA only, no false 95% dot!)
    ctx.save();
    ctx.strokeStyle = '#0066CC';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(landing.x, landing.y, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    drawCalloutPill(ctx, landing.x + 16, landing.y, '10.0 m analytical QA (non-empirical)', { accent: true });
  }

  function render(state, mapDef, tMs, footprintBins = []) {
    const t0 = performance.now();
    ensureBase(mapDef, state, footprintBins);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.drawImage(offscreen, 0, 0, cssWidth, cssHeight);

    paintedHotspots = [];

    if (!state.view || state.error?.code === 'EXPIRED') {
      return performance.now() - t0;
    }

    if (state.query.layer === 'origin') {
      drawOriginOverlay(state, mapDef, tMs);
    } else if (state.query.layer === 'estimate') {
      drawEstimateOverlay(state);
    } else {
      drawReplayOverlay(state, mapDef, tMs);
    }

    return performance.now() - t0;
  }

  function hitTest(sx, sy) {
    let best = null;
    let bestDist = Infinity;
    for (const h of paintedHotspots) {
      const d = Math.hypot(sx - h.x, sy - h.y);
      if (d <= h.radius && d < bestDist) {
        best = h;
        bestDist = d;
      }
    }
    return best;
  }

  return {
    resize,
    invalidateBase,
    render,
    hitTest,
  };
}
