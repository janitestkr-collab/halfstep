// Canonical map projection & camera transform (§7.2).
// Pure float64 math; round to integer mm only at serialization boundary.

/**
 * Create a letterbox world-to-screen transform for coordinates in centimetres (§7.2).
 *
 * s = min((W - 2P) / X, (H - 2P) / Y)
 * o = ((W - sX) / 2, (H - sY) / 2)
 * screenX = ox + s * (x - xmin)
 * screenY = oy + s * (ymax - y)
 *
 * Optional pan/zoom camera applies around screen center / cursor without breaking exact invertibility.
 *
 * @param {{
 *   bounds: { min: { x: number, y: number }, max: { x: number, y: number } },
 *   width: number,
 *   height: number,
 *   padding?: number,
 *   zoom?: number,
 *   panX?: number,
 *   panY?: number
 * }} params
 */
export function createMapProjection(params) {
  const { bounds, width, height } = params;
  const padding = params.padding ?? 24;
  const zoom = params.zoom ?? 1;
  const panX = params.panX ?? 0;
  const panY = params.panY ?? 0;

  if (!bounds || !bounds.min || !bounds.max) {
    throw new TypeError('bounds with min/max required');
  }
  const xmin = bounds.min.x;
  const ymin = bounds.min.y;
  const xmax = bounds.max.x;
  const ymax = bounds.max.y;
  const spanX = xmax - xmin;
  const spanY = ymax - ymin;

  if (
    !Number.isFinite(xmin) ||
    !Number.isFinite(ymin) ||
    !Number.isFinite(xmax) ||
    !Number.isFinite(ymax) ||
    spanX <= 0 ||
    spanY <= 0
  ) {
    throw new RangeError('Invalid map bounds');
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 2 * padding || height <= 2 * padding) {
    throw new RangeError('Invalid viewport dimensions');
  }
  if (!Number.isFinite(zoom) || zoom <= 0) {
    throw new RangeError('zoom must be positive finite');
  }

  const baseScale = Math.min((width - 2 * padding) / spanX, (height - 2 * padding) / spanY);
  const baseOx = (width - baseScale * spanX) / 2;
  const baseOy = (height - baseScale * spanY) / 2;

  const scale = baseScale * zoom;
  const ox = baseOx * zoom + panX;
  const oy = baseOy * zoom + panY;

  return {
    bounds,
    width,
    height,
    padding,
    zoom,
    panX,
    panY,
    baseScale,
    scale,
    ox,
    oy,
    /** Length in CSS pixels of a 10 m (1000 cm) scale bar. */
    scaleBar10mPx: 1000 * scale,
    /**
     * Project world cm (x, y) -> CSS screen px (sx, sy).
     * @param {number} x
     * @param {number} y
     */
    worldToScreen(x, y) {
      return {
        x: ox + scale * (x - xmin),
        y: oy + scale * (ymax - y)
      };
    },
    /**
     * Invert CSS screen px (sx, sy) -> world cm (x, y).
     * @param {number} sx
     * @param {number} sy
     */
    screenToWorld(sx, sy) {
      return {
        x: xmin + (sx - ox) / scale,
        y: ymax - (sy - oy) / scale
      };
    },
    /**
     * Compute new pan offsets to zoom around a screen cursor point (cx, cy) while holding the
     * underlying world point stationary under the cursor.
     * @param {number} nextZoom
     * @param {number} cx
     * @param {number} cy
     */
    zoomAtCursor(nextZoom, cx, cy) {
      if (!Number.isFinite(nextZoom) || nextZoom <= 0) {
        throw new RangeError('nextZoom must be positive finite');
      }
      const worldPt = this.screenToWorld(cx, cy);
      const nextScale = baseScale * nextZoom;
      const nextPanX = cx - nextScale * (worldPt.x - xmin) - baseOx * nextZoom;
      const nextPanY = cy - nextScale * (ymax - worldPt.y) - baseOy * nextZoom;
      return createMapProjection({
        bounds,
        width,
        height,
        padding,
        zoom: nextZoom,
        panX: nextPanX,
        panY: nextPanY
      });
    },
    /**
     * Test whether a screen point lies within `radiusCm` (in world space) of a target world point.
     * @param {number} sx
     * @param {number} sy
     * @param {{ x: number, y: number }} worldTarget
     * @param {number} radiusCm
     */
    hitTestWorld(sx, sy, worldTarget, radiusCm) {
      const w = this.screenToWorld(sx, sy);
      return Math.hypot(w.x - worldTarget.x, w.y - worldTarget.y) <= radiusCm;
    }
  };
}

/**
 * Clip a 2D ray p + d*u (d >= 0) against axis-aligned map bounds [xmin,xmax] x [ymin,ymax].
 * Returns null if origin is outside bounds or direction is zero.
 * @param {{ x: number, y: number }} origin
 * @param {{ x: number, y: number }} dir - unit 2D vector
 * @param {{ min: { x: number, y: number }, max: { x: number, y: number } }} bounds
 * @param {number} [maxDistanceCm=Infinity]
 */
export function clipRayToBounds(origin, dir, bounds, maxDistanceCm = Infinity) {
  const norm = Math.hypot(dir.x, dir.y);
  if (!Number.isFinite(norm) || norm < 1e-12) return null;
  const ux = dir.x / norm;
  const uy = dir.y / norm;

  const { min, max } = bounds;
  let tMin = 0;
  let tMax = maxDistanceCm;

  if (Math.abs(ux) < 1e-12) {
    if (origin.x < min.x || origin.x > max.x) return null;
  } else {
    const tx1 = (min.x - origin.x) / ux;
    const tx2 = (max.x - origin.x) / ux;
    tMin = Math.max(tMin, Math.min(tx1, tx2));
    tMax = Math.min(tMax, Math.max(tx1, tx2));
  }

  if (Math.abs(uy) < 1e-12) {
    if (origin.y < min.y || origin.y > max.y) return null;
  } else {
    const ty1 = (min.y - origin.y) / uy;
    const ty2 = (max.y - origin.y) / uy;
    tMin = Math.max(tMin, Math.min(ty1, ty2));
    tMax = Math.min(tMax, Math.max(ty1, ty2));
  }

  if (tMax < tMin || tMax < 0) return null;
  const d = Math.max(0, tMax);
  return {
    distanceCm: d,
    end: {
      x: origin.x + d * ux,
      y: origin.y + d * uy
    }
  };
}
