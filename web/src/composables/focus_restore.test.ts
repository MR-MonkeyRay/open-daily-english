import {effectScope} from 'vue';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  focusWithoutScroll,
  guardBusyKeydown,
  usePendingFocusRestore,
} from './focus_restore';

describe('focus_restore composable', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('guardBusyKeydown suppresses Enter/Space while busy or auto-repeating, and allows normal presses', () => {
    const allowedEnter = new KeyboardEvent('keydown', {key: 'Enter', cancelable: true});
    guardBusyKeydown(allowedEnter, false);
    expect(allowedEnter.defaultPrevented).toBe(false);

    const busyEnter = new KeyboardEvent('keydown', {key: 'Enter', cancelable: true});
    guardBusyKeydown(busyEnter, true);
    expect(busyEnter.defaultPrevented).toBe(true);

    const busySpace = new KeyboardEvent('keydown', {key: ' ', cancelable: true});
    guardBusyKeydown(busySpace, true);
    expect(busySpace.defaultPrevented).toBe(true);

    const repeatEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      cancelable: true,
    });
    guardBusyKeydown(repeatEnter, false);
    expect(repeatEnter.defaultPrevented).toBe(true);

    const repeatTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      repeat: true,
      cancelable: true,
    });
    guardBusyKeydown(repeatTab, true);
    expect(repeatTab.defaultPrevented).toBe(false);
  });

  it('arms only when focus is on the trigger and restores with preventScroll when the trigger disappears', () => {
    const trigger = document.createElement('button');
    const target = document.createElement('h1');
    target.tabIndex = -1;
    document.body.append(trigger, target);

    const tracker = usePendingFocusRestore();
    // Not focused on trigger -> does not arm.
    expect(tracker.arm(trigger)).toBe(false);
    expect(tracker.isArmed()).toBe(false);

    trigger.focus();
    expect(tracker.arm(trigger)).toBe(true);
    expect(tracker.isArmed()).toBe(true);

    // Removing the trigger drops focus to body; restore moves focus without scrolling.
    trigger.remove();
    expect(document.activeElement).toBe(document.body);
    const focusSpy = vi.spyOn(target, 'focus');
    expect(tracker.restore(target)).toBe(true);
    expect(document.activeElement).toBe(target);
    expect(focusSpy).toHaveBeenCalledWith({preventScroll: true});
    expect(tracker.isArmed()).toBe(false);
  });

  it('disarms immediately if the reader moves focus elsewhere before restore runs', () => {
    const trigger = document.createElement('button');
    const other = document.createElement('button');
    const target = document.createElement('h1');
    target.tabIndex = -1;
    document.body.append(trigger, other, target);

    const tracker = usePendingFocusRestore();
    trigger.focus();
    expect(tracker.arm(trigger)).toBe(true);

    trigger.remove();
    other.focus();
    expect(tracker.isArmed()).toBe(false);

    // Even if focus later falls back to body, restore stays disarmed.
    other.blur();
    expect(tracker.restore(target)).toBe(false);
    expect(document.activeElement).not.toBe(target);
  });

  it('skips inert, hidden, or disabled targets and cleans up on scope dispose', () => {
    const container = document.createElement('main');
    container.setAttribute('inert', '');
    const heading = document.createElement('h1');
    heading.tabIndex = -1;
    container.append(heading);
    const trigger = document.createElement('button');
    document.body.append(container, trigger);

    expect(focusWithoutScroll(heading)).toBe(false);

    const scope = effectScope();
    let tracker!: ReturnType<typeof usePendingFocusRestore>;
    scope.run(() => {
      tracker = usePendingFocusRestore();
    });
    trigger.focus();
    expect(tracker.arm(trigger)).toBe(true);

    // Inert target must not receive focus.
    expect(tracker.restore(heading)).toBe(false);
    expect(document.activeElement).toBe(trigger);

    expect(tracker.arm(trigger)).toBe(true);
    scope.stop();
    expect(tracker.isArmed()).toBe(false);
  });

  it('supports allowBody container arming that stays armed inside the container and disarms on outside focusin', () => {
    const container = document.createElement('section');
    const insideBtn = document.createElement('button');
    const target = document.createElement('h2');
    target.tabIndex = -1;
    container.append(insideBtn, target);
    const outsideBtn = document.createElement('button');
    document.body.append(container, outsideBtn);

    const tracker = usePendingFocusRestore();
    // Focus starts on body -> arms when allowBody is true.
    expect(document.activeElement).toBe(document.body);
    expect(tracker.arm(container, {allowBody: true})).toBe(true);
    // Moving focus inside the container keeps it armed.
    insideBtn.focus();
    expect(tracker.isArmed()).toBe(true);
    // Moving focus outside the container disarms immediately.
    outsideBtn.focus();
    expect(tracker.isArmed()).toBe(false);
    expect(tracker.restore(target)).toBe(false);
    expect(document.activeElement).toBe(outsideBtn);
  });

  it('rejects targets hidden by CSS display: none (self or ancestor) or visibility: hidden', () => {
    const displayNoneBtn = document.createElement('button');
    displayNoneBtn.style.display = 'none';

    const hiddenParent = document.createElement('div');
    hiddenParent.style.display = 'none';
    const childInHiddenParent = document.createElement('input');
    hiddenParent.append(childInHiddenParent);

    const visibilityHiddenBtn = document.createElement('button');
    visibilityHiddenBtn.style.visibility = 'hidden';

    const hiddenVisParent = document.createElement('div');
    hiddenVisParent.style.visibility = 'hidden';
    const childInHiddenVisParent = document.createElement('button');
    hiddenVisParent.append(childInHiddenVisParent);

    const trigger = document.createElement('button');
    document.body.append(displayNoneBtn, hiddenParent, visibilityHiddenBtn, hiddenVisParent, trigger);

    expect(focusWithoutScroll(displayNoneBtn)).toBe(false);
    expect(focusWithoutScroll(childInHiddenParent)).toBe(false);
    expect(focusWithoutScroll(visibilityHiddenBtn)).toBe(false);
    expect(focusWithoutScroll(childInHiddenVisParent)).toBe(false);

    const tracker = usePendingFocusRestore();
    for (const hiddenTarget of [
      displayNoneBtn,
      childInHiddenParent,
      visibilityHiddenBtn,
      childInHiddenVisParent,
    ]) {
      trigger.focus();
      expect(tracker.arm(trigger)).toBe(true);
      expect(tracker.restore(hiddenTarget)).toBe(false);
      expect(document.activeElement).toBe(trigger);
      expect(tracker.isArmed()).toBe(false);
    }
  });

  it('scopes begin() tokens so cancelling an older token never clobbers a newer arming, while still disarming on early return', () => {
    const trigger1 = document.createElement('button');
    const trigger2 = document.createElement('button');
    const target = document.createElement('h2');
    target.tabIndex = -1;
    document.body.append(trigger1, trigger2, target);

    const tracker = usePendingFocusRestore();

    // 1. Early return cancelling the active token disarms cleanly.
    trigger1.focus();
    const t1 = tracker.begin(trigger1);
    expect(t1.isActive()).toBe(true);
    expect(tracker.isArmed()).toBe(true);
    t1.cancel();
    expect(t1.isActive()).toBe(false);
    expect(tracker.isArmed()).toBe(false);

    // 2. When a second begin() supersedes the first, cancelling or restoring the first token is a no-op.
    trigger1.focus();
    const first = tracker.begin(trigger1);
    trigger2.focus();
    const second = tracker.begin(trigger2);
    expect(first.isActive()).toBe(false);
    expect(second.isActive()).toBe(true);

    first.cancel();
    expect(second.isActive()).toBe(true);
    expect(tracker.isArmed()).toBe(true);
    expect(first.restore(target)).toBe(false);
    expect(second.isActive()).toBe(true);

    trigger2.remove();
    expect(second.restore(target)).toBe(true);
    expect(document.activeElement).toBe(target);
    expect(second.isActive()).toBe(false);
    expect(tracker.isArmed()).toBe(false);
  });
});
