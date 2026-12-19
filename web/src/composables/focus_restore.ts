/**
 * @fileoverview Shared keyboard focus guards and pending focus restoration for
 * buttons that briefly wait for data or disappear during async reloads.
 */

import {getCurrentScope, inject, onScopeDispose, provide, type InjectionKey, type Ref} from 'vue';

export const PAGE_HEADING_REF_KEY: InjectionKey<Ref<HTMLElement | null>> =
  Symbol('ode-page-heading-ref');

/** Exposes the `<main>` page heading ref from `App.vue` to routed views. */
export function providePageHeadingRef(headingRef: Ref<HTMLElement | null>): void {
  provide(PAGE_HEADING_REF_KEY, headingRef);
}

/** Injects the `<main>` page heading ref provided by `App.vue`, or `null` when standalone. */
export function injectPageHeadingRef(): Ref<HTMLElement | null> | null {
  return inject(PAGE_HEADING_REF_KEY, null);
}

/**
 * Suppresses Enter / Space activation on a button while `busy` is true
 * (`aria-disabled="true"` / `aria-busy="true"`), and suppresses auto-repeated
 * Enter / Space keydowns (`event.repeat`) so a held key cannot send extra
 * requests while loading or immediately after loading finishes.
 */
export function guardBusyKeydown(event: KeyboardEvent, busy = false): void {
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') {
    return;
  }
  if (busy || event.repeat) {
    event.preventDefault();
  }
}

function isFocusableElement(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) {
    return false;
  }
  if (el.hasAttribute('disabled') || el.closest('[inert], [hidden], [aria-hidden="true"]')) {
    return false;
  }
  return true;
}

/**
 * Moves focus to `el` without scrolling the viewport, skipping disconnected,
 * disabled, hidden, or inert targets.
 */
export function focusWithoutScroll(el: HTMLElement | null | undefined): boolean {
  if (!isFocusableElement(el)) {
    return false;
  }
  el.focus({preventScroll: true});
  return true;
}

export interface PendingFocusArmOptions {
  /**
   * Also arm when focus is already on `document.body` / `document.documentElement`
   * (e.g., global keyboard shortcuts or native file-picker returns), while still
   * disarming if focus subsequently moves to any element outside `trigger`.
   */
  allowBody?: boolean;
}

export interface PendingFocusRestore {
  /** True while a focus restoration is still waiting for its target. */
  isArmed: () => boolean;
  /**
   * Arms focus restoration when focus currently sits on (or inside) `trigger`
   * (or on `document.body` when `options.allowBody` is true). Any subsequent
   * `focusin` onto an element outside `trigger` disarms immediately so reader
   * navigation or opening a modal is never interrupted.
   */
  arm: (trigger: HTMLElement | null | undefined, options?: PendingFocusArmOptions) => boolean;
  /** Disarms and detaches any active `focusin` listener. */
  cancel: () => void;
  /**
   * Moves focus to `target` without scrolling if still armed and focus stayed
   * on the original trigger or fell back to `document.body` / a detached node.
   */
  restore: (target: HTMLElement | null | undefined) => boolean;
}

/**
 * Tracks a pending focus restoration across async updates or Vue transitions,
 * automatically cancelling if the reader moves focus elsewhere or opens a modal.
 */
export function usePendingFocusRestore(): PendingFocusRestore {
  let armed = false;
  let armedTrigger: HTMLElement | null = null;

  function onFocusIn(event: FocusEvent): void {
    if (!armed) {
      return;
    }
    const next = event.target;
    if (next instanceof Node && armedTrigger && armedTrigger.contains(next)) {
      return;
    }
    cancel();
  }

  function cancel(): void {
    if (!armed && armedTrigger === null) {
      return;
    }
    armed = false;
    armedTrigger = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('focusin', onFocusIn, true);
    }
  }

  function arm(
    trigger: HTMLElement | null | undefined,
    options?: PendingFocusArmOptions,
  ): boolean {
    cancel();
    if (typeof document === 'undefined' || !trigger) {
      return false;
    }
    const activeEl = document.activeElement;
    const inTrigger = activeEl instanceof Node && trigger.contains(activeEl);
    const onLostRoot =
      Boolean(options?.allowBody) &&
      (!activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        !activeEl.isConnected);
    if (!inTrigger && !onLostRoot) {
      return false;
    }
    armed = true;
    armedTrigger = trigger;
    document.addEventListener('focusin', onFocusIn, true);
    return true;
  }

  function canTakeFocus(): boolean {
    if (typeof document === 'undefined') {
      return false;
    }
    const activeEl = document.activeElement;
    if (
      !activeEl ||
      activeEl === document.body ||
      activeEl === document.documentElement ||
      !activeEl.isConnected
    ) {
      return true;
    }
    if (armedTrigger && armedTrigger.contains(activeEl)) {
      return true;
    }
    return false;
  }

  function restore(target: HTMLElement | null | undefined): boolean {
    if (!armed) {
      return false;
    }
    if (!canTakeFocus()) {
      cancel();
      return false;
    }
    if (!isFocusableElement(target)) {
      cancel();
      return false;
    }
    cancel();
    target.focus({preventScroll: true});
    return true;
  }

  if (getCurrentScope()) {
    onScopeDispose(cancel);
  }

  return {
    isArmed: () => armed,
    arm,
    cancel,
    restore,
  };
}
