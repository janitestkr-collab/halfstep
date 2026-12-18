/**
 * Accessibility, keyboard navigation, focus restoration, and live announcements (§7.1 & §12.2).
 */

export function createAccessController({ liveEl, onStepTime, onStepEvent, onTogglePlay, onEscape, onFit }) {
  let lastTriggerEl = null;
  let lastFocusSelector = null;
  let pendingAnnounceRaf = null;

  function clear() {
    if (pendingAnnounceRaf != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(pendingAnnounceRaf);
    }
    pendingAnnounceRaf = null;
    if (liveEl) {
      liveEl.textContent = '';
    }
  }

  function announce(message) {
    if (!liveEl || !message) return;
    if (pendingAnnounceRaf != null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(pendingAnnounceRaf);
      pendingAnnounceRaf = null;
    }
    liveEl.textContent = '';
    // Re-assign on next frame so screen readers always announce repeated statuses
    if (typeof requestAnimationFrame !== 'undefined') {
      pendingAnnounceRaf = requestAnimationFrame(() => {
        pendingAnnounceRaf = null;
        liveEl.textContent = message;
      });
    } else {
      liveEl.textContent = message;
    }
  }

  function rememberFocus(triggerEl) {
    const el = triggerEl || document.activeElement;
    lastTriggerEl = el;
    if (el && el.id) {
      lastFocusSelector = `#${el.id}`;
    } else if (el?.dataset?.focusId) {
      lastFocusSelector = `[data-focus-id="${el.dataset.focusId}"]`;
    } else {
      lastFocusSelector = null;
    }
  }

  function restoreFocus() {
    let target = null;
    if (lastTriggerEl && lastTriggerEl.isConnected && typeof lastTriggerEl.focus === 'function') {
      target = lastTriggerEl;
    } else if (lastFocusSelector && typeof document !== 'undefined') {
      target = document.querySelector(lastFocusSelector);
    }
    if (target && typeof target.focus === 'function') {
      target.focus();
    }
    lastTriggerEl = null;
    lastFocusSelector = null;
  }

  function focusFirst(containerEl) {
    if (!containerEl) return;
    const focusable = containerEl.querySelector(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (focusable) focusable.focus();
  }

  function isEditable(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function handleKeyDown(e) {
    if (e.key === 'Escape') {
      onEscape?.();
      return;
    }
    if (isEditable(e.target)) return;

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onStepTime?.(-1000);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onStepTime?.(1000);
    } else if (e.key === '[') {
      e.preventDefault();
      onStepEvent?.(-1);
    } else if (e.key === ']') {
      e.preventDefault();
      onStepEvent?.(1);
    } else if (e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      onTogglePlay?.();
    } else if (e.key === '0' || e.key === 'f' || e.key === 'F') {
      if (!e.ctrlKey && !e.metaKey) {
        onFit?.();
      }
    }
  }

  return {
    attach(win) {
      win.addEventListener('keydown', handleKeyDown);
      return () => win.removeEventListener('keydown', handleKeyDown);
    },
    announce,
    clear,
    rememberFocus,
    restoreFocus,
    focusFirst,
  };
}
