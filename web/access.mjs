/**
 * Accessibility, keyboard navigation, focus restoration, and live announcements (§7.1 & §12.2).
 */

export function createAccessController({ liveEl, onStepTime, onStepEvent, onTogglePlay, onEscape, onFit }) {
  let lastTriggerEl = null;

  function announce(message) {
    if (!liveEl || !message) return;
    liveEl.textContent = '';
    // Re-assign on next frame so screen readers always announce repeated statuses
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => {
        liveEl.textContent = message;
      });
    } else {
      liveEl.textContent = message;
    }
  }

  function rememberFocus(triggerEl) {
    lastTriggerEl = triggerEl || document.activeElement;
  }

  function restoreFocus() {
    if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') {
      lastTriggerEl.focus();
      lastTriggerEl = null;
    }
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
    rememberFocus,
    restoreFocus,
    focusFirst,
  };
}
