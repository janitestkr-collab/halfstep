/**
 * Static offscreen architectural base layer (§7.2 & §7.3).
 * - In fiction mode: renders the shared Apple Pro x Shapr3D architectural floor plan
 *   (double-line graphite walls, calm warm-white negative space, steps, subtle zone labels).
 * - In local mode: renders empirical monochrome 2m-bin movement footprint only (never invents walls).
 */

function tracePoly(ctx, pts, camera) {
  if (!pts || pts.length === 0) return;
  const p0 = camera.worldToScreen(pts[0][0], pts[0][1]);
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i += 1) {
    const p = camera.worldToScreen(pts[i][0], pts[i][1]);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

/**
 * Draw the shared Quarry / Foundry / Canal CAD architectural base layer onto a 2D context.
 */
export function drawFictionBase(ctx, mapDef, camera, width, height) {
  ctx.save();
  // Calm warm-white architectural canvas (#F5F5F7)
  ctx.fillStyle = '#F5F5F7';
  ctx.fillRect(0, 0, width, height);

  if (!mapDef) {
    ctx.restore();
    return;
  }

  const { scalePxPerCm } = camera.getState();
  const wallPx = Math.max(3, Math.min(7, mapDef.wallThicknessCm * scalePxPerCm * 0.45));

  // 1) Interior playable floor silhouette (crisp architectural white paper inside outer shell)
  tracePoly(ctx, mapDef.outerShell, camera);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // Outer wall double-line CAD frame: thick graphite wall band + crisp outer & inner hairlines
  ctx.lineJoin = 'miter';
  ctx.lineWidth = wallPx + 2.2;
  ctx.strokeStyle = '#1D1D1F';
  ctx.stroke();

  ctx.lineWidth = wallPx;
  ctx.strokeStyle = '#E6E6EA';
  ctx.stroke();

  // Re-stroke thin inner contour for sharp blueprint clarity
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#86868B';
  ctx.stroke();

  // 2) Subtle floor plates, steps, and threshold dashes
  for (const detail of mapDef.details ?? []) {
    if (detail.kind === 'plate') {
      const [rx, ry, rw, rh] = detail.rect;
      const tl = camera.worldToScreen(rx, ry + rh);
      const br = camera.worldToScreen(rx + rw, ry);
      ctx.fillStyle = '#F7F7F9';
      ctx.strokeStyle = '#DCDCE0';
      ctx.lineWidth = 1;
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    } else if (detail.kind === 'dashed') {
      const a = camera.worldToScreen(detail.from[0], detail.from[1]);
      const b = camera.worldToScreen(detail.to[0], detail.to[1]);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#B8B8BE';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
    } else if (detail.kind === 'steps') {
      ctx.strokeStyle = '#C7C7CC';
      ctx.lineWidth = 1;
      for (let i = 0; i < detail.count; i += 1) {
        const a = camera.worldToScreen(detail.from[0] + detail.dir[0] * i, detail.from[1] + detail.dir[1] * i);
        const b = camera.worldToScreen(detail.to[0] + detail.dir[0] * i, detail.to[1] + detail.dir[1] * i);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  // 3) Interior structural wall blocks (solid light graphite fill with dark CAD edges)
  for (const block of mapDef.interiorBlocks ?? []) {
    tracePoly(ctx, block, camera);
    ctx.fillStyle = '#ECECF0';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#3A3A3C';
    ctx.stroke();
  }

  // 4) Subtle architectural zone callouts (never loud, >= 12px legible)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const label of mapDef.labels ?? []) {
    const pt = camera.worldToScreen(label.x, label.y);
    if (label.role === 'title') {
      ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#1D1D1F';
    } else {
      ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#515154';
    }
    ctx.fillText(label.text, pt.x, pt.y);
  }

  // 5) 10 m CAD architectural scale bar in bottom-left of canvas
  const barLen = camera.scaleBar10mPx();
  if (barLen >= 24 && barLen <= width * 0.35) {
    const sx = 24;
    const sy = height - 22;
    ctx.strokeStyle = '#6E6E73';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 4);
    ctx.lineTo(sx, sy);
    ctx.lineTo(sx + barLen, sy);
    ctx.lineTo(sx + barLen, sy - 4);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#515154';
    ctx.fillText('10 m', sx + barLen + 8, sy + 2);
  }

  ctx.restore();
}

/**
 * Local-mode monochrome empirical 2m-bin movement footprint (§7.2).
 * Occupied bins require >= 3 distinct rounds; unsampled space remains blank.
 */
export function drawEmpiricalFootprint(ctx, bins2m, camera, width, height) {
  ctx.save();
  ctx.fillStyle = '#F5F5F7';
  ctx.fillRect(0, 0, width, height);

  if (Array.isArray(bins2m) && bins2m.length > 0) {
    ctx.fillStyle = '#E5E5EA';
    ctx.strokeStyle = '#C7C7CC';
    ctx.lineWidth = 0.75;
    for (const bin of bins2m) {
      if ((bin.rounds ?? 0) < 3) continue;
      const tl = camera.worldToScreen(bin.xCm, bin.yCm + 200);
      const br = camera.worldToScreen(bin.xCm + 200, bin.yCm);
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    }
  }
  ctx.restore();
}
