/**
 * High-craft 60fps Canvas 2D CAD renderer (§7.2, §7.3, §10).
 * - Static offscreen architectural base layer redrawn only on resize / zoom / pan / map change.
 * - Single crisp foreground pass for View A (Setup Origins), View B (Forward Holds & Compare),
 *   and Illustrative Analytical Projectile QA.
 * - World-space hit testing for every clickable hotspot mark.
 */

import { CELL_SIZE_CM } from '../fiction/avenues.mjs';
import { drawFictionBase, drawEmpiricalFootprint } from './footprint.mjs';
import { indexRoundSamples, samplePlayerAt, formatElapsedMs } from './cursor.mjs';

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

/**
 * Draw a floating architectural callout pill (e.g. "+12.4 s").
 */
function drawCalloutPill(ctx, x, y, text, { accent = false } = {}) {
  ctx.save();
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
  const padX = 8;
  const h = 24;
  const textW = ctx.measureText(text).width;
  const w = textW + padX * 2;
  const bx = x;
  const by = y - h / 2;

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
  ctx.fillText(text, bx + padX, y + 0.5);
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
   * Draw focal defender trajectory trail with explicit hollow "gap" breaks and blue contested segment.
   */
  function drawActorTrajectory(samples, tMs, { accentContested = true, ghost = false } = {}) {
    if (!samples || samples.length === 0) return;

    // Collect visible chronological segments up to tMs
    let prevPt = null;
    let prevSample = null;
    let gapMid = null;

    for (const s of samples) {
      if (s.ms > tMs) break;
      if (s.gap || !s.xy) {
        prevPt = null;
        prevSample = s;
        continue;
      }
      const pt = camera.mmToScreen(s.xy);
      if (prevSample && !prevSample.gap && prevPt && prevSample.ms >= 0) {
        const dt = s.ms - prevSample.ms;
        if (dt > 2000) {
          // Draw dashed hollow gap connector + mark midpoint for explicit "gap" label
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = ghost ? '#AEAEB2' : '#8E8E93';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
          ctx.restore();
          gapMid = { x: (prevPt.x + pt.x) / 2, y: (prevPt.y + pt.y) / 2 };
        } else {
          const isContested = accentContested && !ghost && s.ms >= 10000 && s.ms <= 16000;
          ctx.save();
          if (ghost) ctx.setLineDash([4, 4]);
          ctx.strokeStyle = ghost ? '#8E8E93' : (isContested ? '#0066CC' : '#3A3A3C');
          ctx.lineWidth = isContested ? 2.4 : 1.6;
          ctx.beginPath();
          ctx.moveTo(prevPt.x, prevPt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
          ctx.restore();
        }
      } else if (prevSample && prevSample.gap) {
        // Re-emerged after an explicit gap record; find last valid sample before the gap
        const prevValid = [...samples].reverse().find((x) => x.ms < prevSample.ms && !x.gap && x.xy && x.ms >= 0);
        if (prevValid) {
          const p0 = camera.mmToScreen(prevValid.xy);
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = ghost ? '#AEAEB2' : '#8E8E93';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
          ctx.restore();
          gapMid = { x: (p0.x + pt.x) / 2, y: (p0.y + pt.y) / 2 };
        }
      }
      prevPt = pt;
      prevSample = s;
    }

    if (gapMid && !ghost) {
      ctx.save();
      ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#515154';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('gap', gapMid.x + 8, gapMid.y);
      ctx.restore();
    }
  }

  /**
   * Draw View B (Forward Holds / Synced Replay + Ghost Compare).
   */
  function drawReplayOverlay(state, tMs) {
    const mainRound = state.activeReplay?.round;
    if (!mainRound) return;
    const indexedMain = getIndexed(mainRound, cachedIndexedMain);
    const defaultWeapon = state.mode === 'local' ? 'operator' : 'long-rifle';
    const activeWeapon = state.query.weapons[0] || defaultWeapon;
    const primarySpan = mainRound.spans.find((s) => s.weapon === activeWeapon) ?? mainRound.spans[0];
    const focalPlayerId = primarySpan?.player ?? mainRound.casts[0]?.ref?.subject ?? mainRound.actors[0]?.id;

    // 1) Draw focal defender trail + observed contested segment in #0066CC
    const focalSamples = indexedMain.byPlayer.get(focalPlayerId) ?? [];
    drawActorTrajectory(focalSamples, tMs, { accentContested: true, ghost: false });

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
        drawActorTrajectory(compSamples, tMs, { accentContested: false, ghost: true });
        const ghostPose = samplePlayerAt(compSamples, tMs, { observedOnly: state.observedOnly });
        if (ghostPose.xy) {
          const gp = camera.mmToScreen(ghostPose.xy);
          drawActorTriangle(ctx, gp.x, gp.y, -Math.PI / 2, { stroke: '#6E6E73', hollow: true, size: 10 });
        }
      }
    }

    // 5) Draw focal defender cut graphite triangle + live timestamp pill
    const focalPose = samplePlayerAt(focalSamples, tMs, { observedOnly: state.observedOnly });
    if (focalPose.xy) {
      const fp = camera.mmToScreen(focalPose.xy);
      drawActorTriangle(ctx, fp.x, fp.y, Math.PI / 2, {
        fill: '#1D1D1F',
        stroke: '#1D1D1F',
        hollow: focalPose.status === 'hollow',
        size: 10,
      });
      drawCalloutPill(ctx, fp.x + 16, fp.y, formatElapsedMs(tMs));

      // Register hotspot so clicking actor focuses it
      const holdMark = state.view?.marks.find((m) => m.kind === 'forward');
      if (holdMark) {
        paintedHotspots.push({ key: holdMark.key, x: fp.x, y: fp.y, radius: 22, mark: holdMark });
      }
    } else if (focalPose.status === 'gap') {
      // Explicitly show gap indicator at last known screen position
      const lastKnown = [...focalSamples].reverse().find((s) => s.ms <= tMs && s.xy && !s.gap);
      if (lastKnown) {
        const lp = camera.mmToScreen(lastKnown.xy);
        drawCalloutPill(ctx, lp.x + 14, lp.y, `gap (${formatElapsedMs(tMs)})`);
      }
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
      drawReplayOverlay(state, tMs);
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
