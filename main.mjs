/**
 * Halfstep public web entry point.
 * Imports ONLY the synthetic fiction adapter in public builds (§9).
 */

import { createFictionAdapter } from './adapters/fiction.mjs';
import { createExpiryMonitor, createWorkbenchState } from './state.mjs';
import { createCamera } from './camera.mjs';
import { createCadCanvas } from './canvas.mjs';
import { createPlaybackCursor } from './cursor.mjs';
import { createCompareController } from './compare.mjs';
import { createControls } from './controls.mjs';
import { createAccessController } from './access.mjs';

async function boot() {
  // Public build runs strictly on the deterministic Seed 2627 fiction adapter.
  // An authorized local loopback server may inject a pre-created adapter on window.__HALFSTEP_ADAPTER__.
  const adapter = (typeof window !== 'undefined' && window.__HALFSTEP_ADAPTER__)
    ? window.__HALFSTEP_ADAPTER__
    : createFictionAdapter(2627);

  let initExpiredEnvelope = null;
  if (typeof adapter.init === 'function') {
    try {
      await adapter.init();
    } catch (err) {
      initExpiredEnvelope = err?.envelope ?? { v: 1, code: 'EXPIRED', revision: 0, retryable: false };
    }
  }

  const store = createWorkbenchState(adapter);
  const canvasEl = document.getElementById('cad-canvas');
  const stageEl = document.getElementById('workbench');
  const liveEl = document.getElementById('aria-live');

  const initialMap = adapter.getMapGeometry?.(store.state.query.map);
  const camera = createCamera(initialMap?.boundsCm ?? [[0, 0], [112000, 96000]]);
  const canvasApi = createCadCanvas(canvasEl, camera);

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lastRenderMs = 0;

  function drawNow() {
    const mapDef = adapter.getMapGeometry?.(store.state.query.map) ?? null;
    if (mapDef) {
      camera.setBounds(mapDef.boundsCm);
    } else if (store.state.activeReplay?.round?.bounds) {
      const [[xMinMm, yMinMm], [xMaxMm, yMaxMm]] = store.state.activeReplay.round.bounds;
      camera.setBounds([[xMinMm / 10, yMinMm / 10], [xMaxMm / 10, yMaxMm / 10]]);
    }
    const footprintBins = store.state.error?.code === 'EXPIRED'
      ? []
      : (adapter.getEmpiricalFootprint?.(store.state.query.map) ?? []);
    lastRenderMs = canvasApi.render(store.state, mapDef, cursor.getState().currentMs, footprintBins);
  }

  const cursor = createPlaybackCursor({
    reducedMotion: reducedMotionQuery.matches,
    onTick() {
      controls.renderTimeline(store.state, cursor.getState());
      drawNow();
    },
  });

  reducedMotionQuery.addEventListener('change', (ev) => {
    cursor.setReducedMotion(ev.matches);
  });

  const compare = createCompareController({
    onChange({ active, latched }) {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      store.setLocalUi({ compareActive: active, compareLatched: latched }, 'compare');
      access.announce(active ? 'Compare overlay active.' : 'Compare overlay released.');
    },
  });

  const access = createAccessController({
    liveEl,
    onStepTime(delta) {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.pause();
      cursor.nudge(delta);
    },
    onStepEvent(dir) {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.pause();
      cursor.stepEvent(dir);
    },
    onTogglePlay() {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      cursor.togglePlay();
    },
    onEscape() {
      if (store.state.inspectOpen) controls.toggleInspect(false);
      else if (store.state.filtersOpen) controls.toggleFilters(false);
      else if (compare.isActive()) compare.clear();
    },
    onFit() {
      camera.fit();
      canvasApi.invalidateBase();
      drawNow();
    },
  });

  const controls = createControls({
    store,
    adapter,
    cursor,
    compare,
    camera,
    canvasApi,
    access,
  });

  // Wire canvas pan / cursor-zoom / click-hotspot interactions
  let dragging = false;
  let moved = false;
  let dragStartX = 0;
  let dragStartY = 0;

  canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    canvasEl.setPointerCapture(e.pointerId);
  });

  canvasEl.addEventListener('pointermove', (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (dragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.hypot(dx, dy) > 3) moved = true;
      if (moved) {
        camera.panBy(dx, dy);
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        canvasApi.invalidateBase();
        drawNow();
      }
      return;
    }

    const hit = canvasApi.hitTest(sx, sy);
    canvasEl.style.cursor = hit ? 'pointer' : 'grab';
  });

  canvasEl.addEventListener('pointerup', async (e) => {
    if (!dragging) return;
    dragging = false;
    if (canvasEl.hasPointerCapture(e.pointerId)) {
      canvasEl.releasePointerCapture(e.pointerId);
    }
    if (!moved && !store.state.expired && store.state.error?.code !== 'EXPIRED') {
      const rect = canvasEl.getBoundingClientRect();
      const hit = canvasApi.hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        await store.selectMark(hit.key);
        if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
        const targetRef = hit.mark.evidence?.[0];
        if (targetRef) {
          cursor.seek(hit.mark.kind === 'forward' ? 12400 : Math.max(-15000, targetRef.ms));
        }
        access.announce(`Selected ${hit.mark.stat.hits} of ${hit.mark.stat.eligible} rounds.`);
      }
    }
  });

  canvasEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    camera.zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
    canvasApi.invalidateBase();
    drawNow();
  }, { passive: false });

  // Resize observer keeps DPR & canvas crisp across 360px / 390px / 1440px / 1920px
  function handleResize() {
    const rect = stageEl.getBoundingClientRect();
    canvasApi.resize(rect.width, rect.height, window.devicePixelRatio || 1);
    drawNow();
  }

  const ro = new ResizeObserver(handleResize);
  ro.observe(stageEl);

  let expiryMonitor = null;
  if (!initExpiredEnvelope && adapter.mode === 'local' && adapter.expiresAt) {
    expiryMonitor = createExpiryMonitor({
      expiresAt: adapter.expiresAt,
      onExpire: () => {
        store.expireSession({ v: 1, code: 'EXPIRED', revision: store.state.revision, retryable: false });
      },
      setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeoutFn: (id) => window.clearTimeout(id),
    });
    expiryMonitor.attach(window, document);
  }

  store.subscribe((state, reason) => {
    if (reason === 'expired' || state.expired || state.error?.code === 'EXPIRED') {
      expiryMonitor?.stop();
      cursor.reset({ lock: true });
      access.clear();
      if (compare.isActive()) compare.clear();
      canvasApi.invalidateBase();
    } else if (reason === 'boot' || reason === 'query' || reason === 'mark' || reason === 'round' || reason === 'undo' || reason === 'reset' || reason === 'clear-filter') {
      const round = state.activeReplay?.round;
      if (round) {
        const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
        const activeWeapon = state.query.weapons[0] || defaultWeapon;
        const focal = round.spans.find((s) => s.weapon === activeWeapon)?.player ?? round.casts[0]?.ref?.subject;
        const defaultCue = state.query.layer === 'hold'
          ? 12400
          : state.query.layer === 'estimate'
            ? 14800
            : -3500;
        cursor.configure(round, { cueMs: defaultCue, focalPlayer: focal });
      }
    }
    controls.sync(state, cursor.getState());
    drawNow();
  });

  compare.attach(window);
  access.attach(window);

  if (initExpiredEnvelope) {
    store.expireSession(initExpiredEnvelope);
  } else {
    expiryMonitor?.check();
    if (!store.state.expired) {
      if (adapter.mode === 'fiction' && window.location.hash.length > 1) {
        const params = new URLSearchParams(window.location.hash.slice(1));
        const patch = {};
        if (params.get('layer') && ['origin', 'hold', 'estimate'].includes(params.get('layer'))) {
          patch.layer = params.get('layer');
          if (patch.layer === 'hold') {
            patch.phase = null;
            patch.weapons = ['long-rifle'];
          }
        }
        if (params.get('map') && ['quarry', 'foundry', 'canal'].includes(params.get('map'))) {
          patch.map = params.get('map');
        }
        if (params.get('team') && ['northline', 'northline_b'].includes(params.get('team'))) {
          patch.team = params.get('team');
        }
        if (params.get('self') === '1') {
          store.state.selfScout = true;
        }
        if (Object.keys(patch).length > 0) {
          await store.updateQuery(patch, { recordUndo: false });
        } else {
          await store.refresh('boot');
        }
      } else {
        await store.refresh('boot');
      }
    }
  }

  handleResize();

  // Expose read-only QA telemetry hook (zero mutation of private state)
  window.__HALFSTEP_QA__ = {
    getState: () => {
      const cs = cursor.getState();
      return {
        mode: store.state.mode,
        expired: Boolean(store.state.expired || store.state.error?.code === 'EXPIRED'),
        revision: store.state.revision,
        digest: store.state.view?.digest ?? null,
        layer: store.state.query.layer,
        team: store.state.query.team,
        vetoPoolLength: store.state.vetoPool.length,
        compareActive: store.state.compareActive,
        currentMs: cs.currentMs,
        startMs: cs.startMs,
        endMs: cs.endMs,
        playing: cs.playing,
        lastRenderMs,
      };
    },
    seek: (ms) => cursor.seek(ms),
    getCamera: () => camera.getState(),
  };
}

void boot();
