/**
 * Halfstep public web entry point (Halfstep v2 Wave 3 integration).
 * Imports ONLY the synthetic fiction adapter in public builds (§9).
 */

import { createFictionAdapter } from './adapters/fiction.mjs';
import { createExpiryMonitor, createWorkbenchState } from './state.mjs';
import { resolveScene, resolveCue, normalizeMapInput } from './scene.mjs';
import { createCamera } from './camera.mjs';
import { createCadCanvas } from './canvas.mjs';
import { createPlaybackCursor } from './cursor.mjs';
import { createCompareController } from './compare.mjs';
import { createControls } from './controls.mjs';
import { createAccessController } from './access.mjs';
import { mountCoach } from './studio.mjs';

const DRAG_THRESHOLD_PX = 4;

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
  let currentScene = null;
  let lastRoundSig = '';
  let lastLayer = '';

  function resolveFocalForRound(state, scene, round) {
    if (!round) return null;
    if (state.focalId && (round.actors ?? []).some((a) => a.id === state.focalId)) {
      return state.focalId;
    }
    const cueFocal = scene?.primary?.cues?.focalPlayer;
    if (cueFocal && (round.actors ?? []).some((a) => a.id === cueFocal)) {
      return cueFocal;
    }
    const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
    const activeWeapon = state.query.weapons[0] || defaultWeapon;
    return round.spans?.find((s) => s.weapon === activeWeapon)?.player ?? round.casts?.[0]?.ref?.subject ?? null;
  }

  function drawNow() {
    const state = store.state;
    const isExpired = Boolean(state.expired || state.error?.code === 'EXPIRED');
    const mapDef = isExpired ? null : (adapter.getMapGeometry?.(state.query.map) ?? null);
    const activeRound = currentScene?.primaryRound ?? state.activeReplay?.round ?? null;

    if (mapDef) {
      camera.setBounds(mapDef.boundsCm);
    } else if (!isExpired && activeRound?.bounds) {
      // round.bounds is already in mm; camera.setBounds divides array bounds by 10 once (§7)
      camera.setBounds(activeRound.bounds);
    }

    const footprintBins = isExpired
      ? []
      : (adapter.getEmpiricalFootprint?.(state.query.map) ?? []);
    const isMobile = window.innerWidth <= 760;
    const reservedRects = controls.getReservedRects();
    const renderOpts = controls.getRenderOptions(currentScene);

    lastRenderMs = canvasApi.render(state, mapDef, cursor.getState().currentMs, footprintBins, {
      scene: currentScene,
      isMobile,
      reservedRects,
      impactMode: renderOpts.impactMode,
      calibrationDemo: renderOpts.calibrationDemo,
      planOverlay: renderOpts.planOverlay,
    });
  }

  const cursor = createPlaybackCursor({
    reducedMotion: reducedMotionQuery.matches,
    onTick() {
      controls.renderTimeline(store.state, cursor.getState(), currentScene);
      drawNow();
    },
  });

  reducedMotionQuery.addEventListener('change', (ev) => {
    cursor.setReducedMotion(ev.matches);
  });

  function hasValidComparePair(scene) {
    return Boolean(
      scene?.status === 'ready'
      && scene?.pairedRound
      && scene?.primaryRound
      && scene.pairedRound.key !== scene.primaryRound.key
    );
  }

  const compare = createCompareController({
    onChange({ active, latched }) {
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      if (active && !hasValidComparePair(currentScene)) {
        compare.clear();
        return;
      }
      store.setLocalUi({ compareActive: active, compareLatched: latched }, 'compare');
      access.announce(active ? 'Compare view active.' : 'Compare view released.');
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
      else if (store.state.draftLeadMs != null) store.setDraftLeadMs(null);
      else if (compare.isActive()) compare.clear();
    },
    onFit() {
      camera.fit();
      canvasApi.invalidateBase();
      drawNow();
    },
  });

  if (adapter.mode === 'fiction') mountCoach(() => {
    cursor.pause();
    compare.clear();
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

  // Track active range slider drags so dragging any timeline/rehearsal slider never pans the map (§7)
  let sliderDragging = false;
  document.addEventListener('pointerdown', (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.type === 'range') {
      sliderDragging = true;
    }
  }, true);
  const clearSliderDrag = () => {
    sliderDragging = false;
  };
  window.addEventListener('pointerup', clearSliderDrag, true);
  window.addEventListener('pointercancel', clearSliderDrag, true);
  window.addEventListener('blur', clearSliderDrag);

  // Wire canvas pan / cursor-zoom / click-hotspot interactions (4px drag threshold)
  let dragging = false;
  let moved = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let lastDragX = 0;
  let lastDragY = 0;

  canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || sliderDragging) return;
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
    dragging = true;
    moved = false;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    canvasEl.setPointerCapture(e.pointerId);
  });

  canvasEl.addEventListener('pointermove', (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (dragging) {
      if (sliderDragging) {
        dragging = false;
        moved = false;
        return;
      }
      if (!moved && Math.hypot(e.clientX - pointerStartX, e.clientY - pointerStartY) > DRAG_THRESHOLD_PX) {
        moved = true;
      }
      if (moved) {
        const dx = e.clientX - lastDragX;
        const dy = e.clientY - lastDragY;
        camera.panBy(dx, dy);
        lastDragX = e.clientX;
        lastDragY = e.clientY;
        canvasApi.invalidateBase();
        drawNow();
      }
      return;
    }

    const hit = canvasApi.hitTest(sx, sy);
    canvasEl.style.cursor = hit ? 'pointer' : 'grab';
  });

  function cancelCanvasDrag(e) {
    if (!dragging) return;
    dragging = false;
    moved = false;
    if (e && canvasEl.hasPointerCapture(e.pointerId)) {
      canvasEl.releasePointerCapture(e.pointerId);
    }
  }

  canvasEl.addEventListener('pointercancel', cancelCanvasDrag);
  canvasEl.addEventListener('lostpointercapture', () => {
    dragging = false;
    moved = false;
  });

  canvasEl.addEventListener('pointerup', async (e) => {
    if (!dragging) return;
    dragging = false;
    if (canvasEl.hasPointerCapture(e.pointerId)) {
      canvasEl.releasePointerCapture(e.pointerId);
    }
    if (moved || sliderDragging || store.state.expired || store.state.error?.code === 'EXPIRED') {
      return;
    }
    const rect = canvasEl.getBoundingClientRect();
    const hit = canvasApi.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) return;

    if (hit.kind === 'mark' && hit.mark) {
      await store.selectMark(hit.key);
      if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
      const targetRef = hit.mark.evidence?.[0] ?? null;
      const cue = resolveCue(currentScene, hit.mark, targetRef, {
        weapon: store.state.query.weapons[0] || (adapter.mode === 'local' ? 'operator' : 'long-rifle'),
        focalId: store.state.focalId,
      });
      cursor.seek(cue.ms);
      access.announce(`Selected ${hit.mark.stat.hits} of ${hit.mark.stat.eligible} rounds.`);
      return;
    }

    if (hit.kind === 'event' || hit.kind === 'beat') {
      const ev = hit.event ?? currentScene?.primaryEvents?.byKey?.get(hit.key) ?? null;
      cursor.pause();
      store.setFocus(ev?.subject ?? store.state.focalId, hit.key);
      if (ev && Number.isFinite(ev.ms)) {
        cursor.seek(ev.ms);
      }
      access.announce(ev ? `Selected ${ev.verb} event.` : 'Selected round event.');
      return;
    }

    if (hit.kind === 'actor') {
      const actorId = hit.actor?.id ?? hit.id;
      if (actorId) {
        store.setFocus(actorId, store.state.selectedBeatKey);
        access.announce(`Focused player ${actorId}.`);
      }
      return;
    }

    if (hit.kind === 'volume' || hit.kind === 'cast') {
      const obj = hit.volume ?? hit.cast ?? null;
      if (obj?.owner || obj?.ref?.subject) {
        store.setFocus(obj.owner ?? obj.ref.subject, store.state.selectedBeatKey);
      }
      const startMs = obj?.startMs ?? obj?.ref?.ms;
      if (Number.isFinite(startMs)) {
        cursor.pause();
        cursor.seek(startMs);
      }
      access.announce(`Selected ${obj?.kind ?? obj?.ability ?? 'utility'}.`);
    }
  });

  canvasEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (store.state.expired || store.state.error?.code === 'EXPIRED') return;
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

  // Re-verify local license expiry right before print (§4.7)
  window.addEventListener('beforeprint', () => {
    expiryMonitor?.check();
  });

  store.subscribe((state, reason) => {
    if (reason === 'expired' || state.expired || state.error?.code === 'EXPIRED') {
      expiryMonitor?.stop();
      currentScene = null;
      lastRoundSig = '';
      lastLayer = '';
      cursor.reset({ lock: true });
      access.clear();
      if (compare.isActive()) compare.clear();
      canvasApi.purge();
      controls.purge();
      controls.sync(state, cursor.getState(), null);
      drawNow();
      return;
    }

    currentScene = resolveScene(state, adapter);
    if (compare.isActive() && !hasValidComparePair(currentScene)) {
      compare.clear();
    }
    const round = currentScene?.primaryRound ?? null;
    const nextRoundSig = round
      ? `${currentScene.source}|${round.key}|${currentScene.drillVariant ?? ''}`
      : '';
    const roundChanged = nextRoundSig !== lastRoundSig;
    const layerChanged = state.query.layer !== lastLayer;

    const shouldConfigureCursor = Boolean(round) && (
      roundChanged
      || reason === 'boot'
      || reason === 'query'
      || reason === 'mark'
      || reason === 'round'
      || reason === 'undo'
      || reason === 'reset'
      || reason === 'clear-filter'
      || reason === 'source'
      || reason === 'drill'
      || reason === 'focus'
    );

    if (shouldConfigureCursor) {
      const focal = resolveFocalForRound(state, currentScene, round);
      const shouldSeekCue = (
        roundChanged
        || reason === 'boot'
        || reason === 'mark'
        || reason === 'round'
        || reason === 'reset'
        || reason === 'undo'
        || reason === 'clear-filter'
        || reason === 'source'
        || (reason === 'query' && layerChanged)
      );

      let cueMs = null;
      if (shouldSeekCue) {
        const mark = store.getSelectedMark();
        const ref = mark?.evidence?.find((e) => e.round === round.key) ?? null;
        const defaultWeapon = adapter.mode === 'local' ? 'operator' : 'long-rifle';
        const activeWeapon = state.query.weapons[0] || defaultWeapon;
        const cue = resolveCue(currentScene, mark, ref, {
          selectedBeatKey: state.selectedBeatKey,
          weapon: activeWeapon,
          focalId: focal,
        });
        cueMs = cue.ms;
      }

      lastRoundSig = nextRoundSig;
      lastLayer = state.query.layer;
      cursor.configure(round, {
        cueMs,
        focalPlayer: focal,
        events: currentScene.primaryEvents,
      });
    }

    controls.sync(state, cursor.getState(), currentScene);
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
        const rawLayer = params.get('layer');
        if (rawLayer && ['origin', 'hold', 'estimate'].includes(rawLayer)) {
          patch.layer = rawLayer;
          if (patch.layer === 'hold') {
            patch.phase = null;
            patch.weapons = ['long-rifle'];
          }
        }
        const normalizedMap = normalizeMapInput('fiction', params.get('map'));
        if (normalizedMap && ['quarry', 'foundry', 'canal'].includes(normalizedMap)) {
          patch.map = normalizedMap;
        }
        const rawTeam = params.get('team');
        if (rawTeam && ['northline', 'northline_b'].includes(rawTeam)) {
          patch.team = rawTeam;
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

  // Expose read-only QA telemetry hook (zero mutation of private state, zero secrets/local data)
  window.__HALFSTEP_QA__ = {
    getState: () => {
      const cs = cursor.getState();
      return {
        mode: store.state.mode,
        expired: Boolean(store.state.expired || store.state.error?.code === 'EXPIRED'),
        revision: store.state.revision,
        digest: store.state.view?.digest ?? null,
        layer: store.state.query.layer,
        lens: store.state.lens,
        source: currentScene?.source ?? store.state.source,
        drillVariant: currentScene?.drillVariant ?? (store.state.source === 'drill' ? store.state.drillVariant : null),
        focalId: store.state.focalId,
        team: store.state.query.team,
        map: store.state.query.map,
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
