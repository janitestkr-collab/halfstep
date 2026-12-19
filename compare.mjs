/**
 * Hold-to-Compare & Latch controller (§1, §7).
 * - Space hold (>= 220 ms): temporary compare releasing cleanly on keyup, blur,
 *   pointercancel, or lostpointercapture.
 * - Short Space tap (< 220 ms) or Enter on compare trigger: latch toggle without duplicate click bounce.
 * - Ignores key auto-repeat, modifier chords, form inputs, links, and non-compare buttons.
 * - Explicitly reports "Other round ended at +X.X s" when t exceeds the paired round's duration.
 */

export const HOLD_THRESHOLD_MS = 220;

export function createCompareController({
  onChange,
  holdThresholdMs = HOLD_THRESHOLD_MS,
  nowFn = () => Date.now(),
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
} = {}) {
  let heldByKey = false;
  let heldByPointer = false;
  let latched = false;

  let keyPressActive = false;
  let keyHoldPromoted = false;
  let keyPressStartMs = 0;
  let keyTimerId = null;

  let pointerPressActive = false;
  let pointerHoldPromoted = false;
  let pointerPressStartMs = 0;
  let pointerTimerId = null;

  let suppressNextClick = false;

  function isActive() {
    return heldByKey || heldByPointer || latched;
  }

  function notify() {
    onChange?.({
      active: isActive(),
      latched,
      heldByKey,
      heldByPointer,
    });
  }

  function clearKeyTimer() {
    if (keyTimerId != null) {
      clearTimeoutFn(keyTimerId);
      keyTimerId = null;
    }
  }

  function clearPointerTimer() {
    if (pointerTimerId != null) {
      clearTimeoutFn(pointerTimerId);
      pointerTimerId = null;
    }
  }

  function isCompareTrigger(target) {
    return Boolean(target?.hasAttribute?.('data-compare-trigger'));
  }

  function isIgnoredKeyTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = String(target.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A') {
      return true;
    }
    const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : null;
    if (role === 'link') return true;
    return (tag === 'BUTTON' || role === 'button') && !isCompareTrigger(target);
  }

  function handleKeyDown(e) {
    if (!e || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;

    if (e.code === 'Enter') {
      if (!isCompareTrigger(e.target)) return;
      e.preventDefault?.();
      latched = !latched;
      suppressNextClick = true;
      notify();
      return;
    }

    if (e.code !== 'Space') return;
    if (isIgnoredKeyTarget(e.target)) return;
    e.preventDefault?.();

    if (keyPressActive) return;
    keyPressActive = true;
    keyHoldPromoted = false;
    keyPressStartMs = nowFn();
    clearKeyTimer();
    keyTimerId = setTimeoutFn(() => {
      keyTimerId = null;
      if (!keyPressActive) return;
      keyHoldPromoted = true;
      if (!heldByKey) {
        heldByKey = true;
        notify();
      }
    }, holdThresholdMs);
  }

  function handleKeyUp(e) {
    if (!e || e.code !== 'Space') return;
    if (!keyPressActive && !heldByKey) return;

    clearKeyTimer();
    const elapsed = nowFn() - keyPressStartMs;
    const wasHold = keyHoldPromoted || heldByKey || elapsed >= holdThresholdMs;
    keyPressActive = false;
    keyHoldPromoted = false;

    if (isCompareTrigger(e.target)) {
      suppressNextClick = true;
    }

    if (wasHold) {
      const changed = heldByKey;
      heldByKey = false;
      if (changed) notify();
    } else {
      latched = !latched;
      notify();
    }
  }

  function releaseTemporaryHolds() {
    clearKeyTimer();
    clearPointerTimer();
    keyPressActive = false;
    keyHoldPromoted = false;
    pointerPressActive = false;
    pointerHoldPromoted = false;
    if (heldByKey || heldByPointer) {
      heldByKey = false;
      heldByPointer = false;
      notify();
    }
  }

  function handlePointerDown(e) {
    if (e && e.button != null && e.button !== 0) return;
    clearPointerTimer();
    pointerPressActive = true;
    pointerHoldPromoted = false;
    pointerPressStartMs = nowFn();
    suppressNextClick = false;
    pointerTimerId = setTimeoutFn(() => {
      pointerTimerId = null;
      if (!pointerPressActive) return;
      pointerHoldPromoted = true;
      if (!heldByPointer) {
        heldByPointer = true;
        notify();
      }
    }, holdThresholdMs);
  }

  function handlePointerUp() {
    if (!pointerPressActive && !heldByPointer) return;
    clearPointerTimer();
    const elapsed = nowFn() - pointerPressStartMs;
    const wasHold = pointerHoldPromoted || heldByPointer || elapsed >= holdThresholdMs;
    pointerPressActive = false;
    pointerHoldPromoted = false;
    suppressNextClick = true;

    if (wasHold) {
      const changed = heldByPointer;
      heldByPointer = false;
      if (changed) notify();
    } else {
      latched = !latched;
      notify();
    }
  }

  function handlePointerCancel() {
    clearPointerTimer();
    pointerPressActive = false;
    pointerHoldPromoted = false;
    suppressNextClick = false;
    if (heldByPointer) {
      heldByPointer = false;
      notify();
    }
  }

  function handleClick() {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    latched = !latched;
    notify();
  }

  return {
    attach(win) {
      win.addEventListener('keydown', handleKeyDown);
      win.addEventListener('keyup', handleKeyUp);
      win.addEventListener('blur', releaseTemporaryHolds);
      win.addEventListener('pointercancel', handlePointerCancel);
      win.addEventListener('lostpointercapture', handlePointerCancel);
      return () => {
        clearKeyTimer();
        clearPointerTimer();
        win.removeEventListener('keydown', handleKeyDown);
        win.removeEventListener('keyup', handleKeyUp);
        win.removeEventListener('blur', releaseTemporaryHolds);
        win.removeEventListener('pointercancel', handlePointerCancel);
        win.removeEventListener('lostpointercapture', handlePointerCancel);
      };
    },

    bindTrigger(el) {
      if (!el) return () => {};
      el.addEventListener('pointerdown', handlePointerDown);
      el.addEventListener('pointerup', handlePointerUp);
      el.addEventListener('pointercancel', handlePointerCancel);
      el.addEventListener('lostpointercapture', handlePointerCancel);
      el.addEventListener('click', handleClick);
      return () => {
        clearPointerTimer();
        el.removeEventListener('pointerdown', handlePointerDown);
        el.removeEventListener('pointerup', handlePointerUp);
        el.removeEventListener('pointercancel', handlePointerCancel);
        el.removeEventListener('lostpointercapture', handlePointerCancel);
        el.removeEventListener('click', handleClick);
      };
    },

    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleLostPointerCapture: handlePointerCancel,
    handleClick,

    setPointerHold(down) {
      clearPointerTimer();
      pointerPressActive = false;
      pointerHoldPromoted = false;
      const next = Boolean(down);
      if (heldByPointer !== next) {
        heldByPointer = next;
        notify();
      }
    },

    toggleLatch() {
      latched = !latched;
      notify();
    },

    clear() {
      clearKeyTimer();
      clearPointerTimer();
      keyPressActive = false;
      keyHoldPromoted = false;
      pointerPressActive = false;
      pointerHoldPromoted = false;
      suppressNextClick = false;
      heldByKey = false;
      heldByPointer = false;
      latched = false;
      notify();
    },

    getCompareStatus(compareRound, tMs, options = {}) {
      if (!compareRound) {
        return { available: false, ended: false, label: 'No comparable exception in this filter' };
      }
      if (tMs > compareRound.end) {
        return {
          available: true,
          ended: true,
          endMs: compareRound.end,
          label: `Other round ended at +${(compareRound.end / 1000).toFixed(1)} s`,
        };
      }
      const label = options.clipLabel
        ? `Comparing ${options.clipLabel}`
        : `Comparing Round ${compareRound.number}`;
      return { available: true, ended: false, endMs: compareRound.end, label };
    },

    isActive,
  };
}
