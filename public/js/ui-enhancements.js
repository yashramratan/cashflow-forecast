/**
 * Loads the Temporal polyfill only when native Temporal is unavailable.
 */
export async function ensureTemporal() {
  if (typeof globalThis.Temporal !== 'undefined') {
    return globalThis.Temporal;
  }
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/temporal-polyfill.js';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Failed to load Temporal polyfill'));
    document.head.appendChild(script);
  });
  return globalThis.Temporal;
}

/**
 * Fallback light-dismiss for <dialog closedby="any"> on browsers without closedBy support (e.g. Safari).
 */
export function initDialogLightDismissFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const isOutside = (event, dialog) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e, dialog)) {
        dialog.close('cancel');
      }
      pressedOutside = false;
    });
  }
}

/**
 * Syncs aria-invalid and aria-describedby with :user-invalid (and fallback) + polite error announcements.
 */
export function initFormValidationAccessibility() {
  const supportsUserInvalid = typeof CSS !== 'undefined' && CSS.supports('selector(:user-invalid)');
  const dirtyState = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();

  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.className = 'visually-hidden';
  document.body.appendChild(announcer);

  let announceTimer = null;
  let announcedField = null;

  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const spokenText = (node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
      n.replaceWith(`${n.getAttribute('aria-label')}: `);
    });
    return copy.textContent.replace(/\s+/g, ' ').trim();
  };

  const announceError = (el) => {
    const error = document.getElementById(el.dataset.error);
    if (!error) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(error);
    }, 500);
  };

  const isFieldInvalid = (el) => {
    if (supportsUserInvalid) {
      return el.matches(':user-invalid');
    }
    const state = dirtyState.get(el);
    return Boolean(state?.hasBlurred && !el.validity.valid);
  };

  const syncAria = (el, shouldAnnounce = false) => {
    if (!el?.matches?.('input, select, textarea')) return;
    const invalid = isFieldInvalid(el);

    if (!supportsUserInvalid) {
      const state = dirtyState.get(el);
      const showFallback = Boolean(state?.hasBlurred);
      el.classList.toggle('user-invalid-fallback', showFallback && !el.validity.valid);
      el.classList.toggle('user-valid-fallback', showFallback && el.validity.valid);
    }

    if (invalid) {
      if (shouldAnnounce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  document.querySelectorAll('input, select, textarea').forEach((el) => {
    el.setAttribute('aria-invalid', 'false');
  });

  document.addEventListener('blur', (e) => {
    const el = e.target;
    if (!el?.matches?.('input, select, textarea')) return;
    if (!supportsUserInvalid) {
      const st = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      dirtyState.set(el, st);
    }
    syncAria(el, true);
  }, true);

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el?.matches?.('input, select, textarea')) return;
    if (!supportsUserInvalid) {
      const st = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      dirtyState.set(el, st);
    }
    if (el.hasAttribute('aria-invalid')) {
      syncAria(el, false);
    }
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el?.matches?.('input, select, textarea')) return;
    if (!supportsUserInvalid) {
      dirtyState.set(el, { hasInteracted: true, hasBlurred: true });
    }
    syncAria(el, true);
  }, true);

  document.addEventListener('invalid', (e) => {
    const el = e.target;
    if (!supportsUserInvalid) {
      dirtyState.set(el, { hasInteracted: true, hasBlurred: true });
    }
    announced.add(el);
    syncAria(el, false);
  }, true);

  document.addEventListener('reset', (e) => {
    const form = e.target;
    setTimeout(() => {
      for (const el of form.elements || []) {
        dirtyState.delete(el);
        el.classList.remove('user-invalid-fallback', 'user-valid-fallback');
        syncAria(el, false);
      }
    });
  }, true);
}
