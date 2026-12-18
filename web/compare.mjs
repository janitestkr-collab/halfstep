/**
 * Hold-to-Compare controller (§1 & §7.3).
 * - Hold Space to swap/overlay paired exception round at identical camera & timestamp t.
 * - Release Space to restore seamlessly.
 * - Also supports pointer press-and-hold and click/touch latch for mobile/keyboard users.
 * - Explicitly reports "Other round ended" when t exceeds the exception round's duration.
 */

export function createCompareController({ onChange }) {
  let heldByKey = false;
  let heldByPointer = false;
  let latched = false;

  function isActive() {
    return heldByKey || heldByPointer || latched;
  }

  function notify() {
    onChange({
      active: isActive(),
      latched,
      heldByKey,
      heldByPointer,
    });
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function handleKeyDown(e) {
    if (e.code !== 'Space' || e.altKey || e.ctrlKey || e.metaKey) return;
    if (isEditableTarget(e.target)) return;
    // Allow buttons/links to keep native Space activation only if focused on a non-compare button?
    // When focused on canvas, body, or compare trigger, Space drives Hold-to-Compare immediately.
    const roleButton = e.target?.tagName === 'BUTTON' && !e.target.hasAttribute('data-compare-trigger');
    if (roleButton) return;
    e.preventDefault();
    if (!heldByKey) {
      heldByKey = true;
      notify();
    }
  }

  function handleKeyUp(e) {
    if (e.code !== 'Space') return;
    if (heldByKey) {
      heldByKey = false;
      notify();
    }
  }

  function handleWindowBlur() {
    if (heldByKey || heldByPointer) {
      heldByKey = false;
      heldByPointer = false;
      notify();
    }
  }

  return {
    attach(win) {
      win.addEventListener('keydown', handleKeyDown);
      win.addEventListener('keyup', handleKeyUp);
      win.addEventListener('blur', handleWindowBlur);
      return () => {
        win.removeEventListener('keydown', handleKeyDown);
        win.removeEventListener('keyup', handleKeyUp);
        win.removeEventListener('blur', handleWindowBlur);
      };
    },

    setPointerHold(down) {
      if (heldByPointer !== Boolean(down)) {
        heldByPointer = Boolean(down);
        notify();
      }
    },

    toggleLatch() {
      latched = !latched;
      notify();
    },

    clear() {
      heldByKey = false;
      heldByPointer = false;
      latched = false;
      notify();
    },

    getCompareStatus(compareRound, tMs) {
      if (!compareRound) {
        return { available: false, ended: false, label: 'No comparable exception in this filter' };
      }
      if (tMs > compareRound.end) {
        return { available: true, ended: true, label: `Other round ended at +${(compareRound.end / 1000).toFixed(1)} s` };
      }
      return { available: true, ended: false, label: `Comparing Round ${compareRound.number}` };
    },

    isActive,
  };
}
