/**
 * Exact invertible world-to-screen CAD camera transform (§7.2).
 * World units: centimetres (cm).
 * - s = min((W - 2P) / X, (H - 2P) / Y)
 * - o = ((W - sX) / 2, (H - sY) / 2)
 * - x_screen = o_x + s * (x - xmin)
 * - y_screen = o_y + s * (ymax - y)
 * Device pixel ratio is applied ONLY at canvas rasterization, never inside world math.
 */

export function createCamera(boundsCm, viewportWidth = 1440, viewportHeight = 776, paddingPx = 44) {
  let bounds = normalizeBounds(boundsCm);
  let width = Math.max(1, viewportWidth);
  let height = Math.max(1, viewportHeight);
  let padding = paddingPx;
  let zoom = 1;
  let panX = 0; // screen-space offset in CSS px
  let panY = 0;

  function normalizeBounds(b) {
    if (Array.isArray(b)) {
      // boundsMm [[xmin, ymin], [xmax, ymax]] -> cm
      return {
        min: { x: b[0][0] / 10, y: b[0][1] / 10 },
        max: { x: b[1][0] / 10, y: b[1][1] / 10 },
      };
    }
    return {
      min: { x: b.min.x, y: b.min.y },
      max: { x: b.max.x, y: b.max.y },
    };
  }

  function baseMetrics() {
    const spanX = Math.max(1, bounds.max.x - bounds.min.x);
    const spanY = Math.max(1, bounds.max.y - bounds.min.y);
    const availW = Math.max(1, width - 2 * padding);
    const availH = Math.max(1, height - 2 * padding);
    const baseScale = Math.min(availW / spanX, availH / spanY);
    const s = baseScale * zoom;
    const ox = (width - s * spanX) / 2 + panX;
    const oy = (height - s * spanY) / 2 + panY;
    return { spanX, spanY, baseScale, s, ox, oy };
  }

  function worldToScreen(xCm, yCm) {
    const { s, ox, oy } = baseMetrics();
    return {
      x: ox + s * (xCm - bounds.min.x),
      y: oy + s * (bounds.max.y - yCm),
    };
  }

  function screenToWorld(sx, sy) {
    const { s, ox, oy } = baseMetrics();
    return {
      x: bounds.min.x + (sx - ox) / s,
      y: bounds.max.y - (sy - oy) / s,
    };
  }

  function mmToScreen(xyMm) {
    return worldToScreen(xyMm[0] / 10, xyMm[1] / 10);
  }

  function zoomAt(sx, sy, factor) {
    const clampedZoom = Math.min(5, Math.max(0.75, zoom * factor));
    if (Math.abs(clampedZoom - zoom) < 1e-9) return;
    const before = screenToWorld(sx, sy);
    zoom = clampedZoom;
    const after = worldToScreen(before.x, before.y);
    panX += sx - after.x;
    panY += sy - after.y;
  }

  function panBy(dxPx, dyPx) {
    panX += dxPx;
    panY += dyPx;
  }

  function fit() {
    zoom = 1;
    panX = 0;
    panY = 0;
  }

  function setViewport(w, h, pad = padding) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    padding = pad;
  }

  function setBounds(nextBounds) {
    bounds = normalizeBounds(nextBounds);
  }

  function scaleBar10mPx() {
    return 1000 * baseMetrics().s;
  }

  function getState() {
    const m = baseMetrics();
    return {
      width,
      height,
      padding,
      zoom,
      panX,
      panY,
      scalePxPerCm: m.s,
      bounds,
    };
  }

  return {
    worldToScreen,
    screenToWorld,
    mmToScreen,
    zoomAt,
    panBy,
    fit,
    setViewport,
    setBounds,
    scaleBar10mPx,
    getState,
  };
}
