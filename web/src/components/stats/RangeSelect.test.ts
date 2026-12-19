/**
 * @fileoverview Unit tests for `RangeSelect.vue`: one-click range preset
 * pills (`today`, `24h`, `7d`, `30d`), custom-range pill highlight, grouped
 * 12-option dialog popover in exact order, accessible labeling, keyboard focus
 * management, and `v-model` emission.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {nextTick} from 'vue';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from '../../composables/i18n';
import {STATS_RANGES} from '../../types';
import RangeSelect from './RangeSelect.vue';

describe('RangeSelect.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['zh-CN']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'zh-CN'});
    initLocalePreference();
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('renders 4 quick preset pills without a duplicate hidden select and lists all 12 ranges in exact order in the popover', async () => {
    const wrapper = mount(RangeSelect);
    const pills = wrapper.findAll('button.stats-range-pill');
    expect(pills).toHaveLength(4);
    expect(pills.map((p) => p.text())).toEqual(['今天', '24h', '7天', '30天']);
    expect(pills[2]!.attributes('aria-pressed')).toBe('true');

    await pills[3]!.trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['30d']]);

    expect(wrapper.find('select').exists()).toBe(false);

    const moreBtn = wrapper.find('button.stats-range-more-btn');
    expect(moreBtn.attributes('aria-label')).toBe('选择统计时间段');
    expect(moreBtn.attributes('aria-haspopup')).toBe('dialog');
    expect(moreBtn.attributes('aria-expanded')).toBe('false');
    expect(moreBtn.attributes('aria-controls')).toBeUndefined();

    await moreBtn.trigger('click');
    expect(moreBtn.attributes('aria-expanded')).toBe('true');
    expect(moreBtn.attributes('aria-controls')).toBe('stats-range-select-popover');

    const popover = wrapper.find('#stats-range-select-popover');
    expect(popover.exists()).toBe(true);
    expect(popover.attributes('role')).toBe('dialog');

    const groups = popover.findAll('.stats-range-popover-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.find('.stats-range-popover-heading').text()).toBe('滚动');
    expect(groups[1]!.find('.stats-range-popover-heading').text()).toBe('日历');

    const rollingValues = groups[0]!
      .findAll('button.stats-range-option')
      .map((o) => o.attributes('data-range'));
    const calendarValues = groups[1]!
      .findAll('button.stats-range-option')
      .map((o) => o.attributes('data-range'));
    expect(rollingValues).toEqual(['24h', '3d', '7d', '14d', '30d', '90d', '180d', '1y']);
    expect(calendarValues).toEqual(['today', 'week', 'month', 'year']);
    expect([...rollingValues, ...calendarValues]).toEqual([...STATS_RANGES]);
    expect(popover.find('button.stats-range-option[data-range="7d"]').attributes('aria-pressed')).toBe('true');

    wrapper.unmount();
  });

  it('highlights the more slot when a long-tail range is selected and updates labels in English', async () => {
    setLocale('en');
    const wrapper = mount(RangeSelect, {
      props: {modelValue: '90d'},
    });

    expect(wrapper.find('.stats-range-more').classes()).toContain('is-active');
    expect(wrapper.find('.stats-range-more-text').text()).toBe('Last 90 days');

    const moreBtn = wrapper.find('button.stats-range-more-btn');
    expect(moreBtn.attributes('aria-label')).toBe('Select statistics time range');
    await moreBtn.trigger('click');

    const groups = wrapper.findAll('.stats-range-popover-group');
    expect(groups[0]!.find('.stats-range-popover-heading').text()).toBe('Rolling');
    expect(groups[1]!.find('.stats-range-popover-heading').text()).toBe('Calendar');
    expect(wrapper.find('button.stats-range-option[data-range="90d"]').attributes('aria-pressed')).toBe('true');

    await wrapper.find('button.stats-range-option[data-range="year"]').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['year']]);
    expect(wrapper.find('.stats-range-popover').exists()).toBe(false);

    wrapper.unmount();
  });

  it('manages keyboard focus across open, Escape, option selection, blur, internal navigation, and outside focusout', async () => {
    const outsideBtn = document.createElement('button');
    outsideBtn.type = 'button';
    outsideBtn.textContent = 'Outside';
    document.body.appendChild(outsideBtn);

    const wrapper = mount(RangeSelect, {attachTo: document.body});
    try {
      const moreBtn = wrapper.find<HTMLButtonElement>('button.stats-range-more-btn');
      moreBtn.element.focus();
      expect(document.activeElement).toBe(moreBtn.element);
      expect(moreBtn.attributes('aria-controls')).toBeUndefined();

      // Opening binds aria-controls to the rendered dialog and moves focus onto the selected option.
      await moreBtn.trigger('click');
      await nextTick();
      const controlledId = moreBtn.attributes('aria-controls');
      expect(controlledId).toBeTruthy();
      const dialogEl = document.getElementById(controlledId!);
      expect(dialogEl).not.toBeNull();
      expect(dialogEl?.getAttribute('role')).toBe('dialog');
      const selectedOpt = wrapper.find<HTMLButtonElement>('button.stats-range-option.is-selected');
      expect(selectedOpt.attributes('data-range')).toBe('7d');
      expect(document.activeElement).toBe(selectedOpt.element);

      // Moving focus to another option inside the popover keeps it open.
      const opt90 = wrapper.find<HTMLButtonElement>('button.stats-range-option[data-range="90d"]');
      opt90.element.focus();
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(true);
      expect(document.activeElement).toBe(opt90.element);

      // Pressing Escape closes the popover, drops aria-controls, and restores focus to the trigger.
      await opt90.trigger('keydown.esc');
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(moreBtn.attributes('aria-expanded')).toBe('false');
      expect(moreBtn.attributes('aria-controls')).toBeUndefined();
      expect(document.activeElement).toBe(moreBtn.element);

      // Selecting an option inside the popover emits, closes, drops aria-controls, and restores focus to the trigger.
      await moreBtn.trigger('click');
      await nextTick();
      const opt90Again = wrapper.find<HTMLButtonElement>('button.stats-range-option[data-range="90d"]');
      await opt90Again.trigger('click');
      await nextTick();
      expect(wrapper.emitted('update:modelValue')).toEqual([['90d']]);
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(moreBtn.attributes('aria-controls')).toBeUndefined();
      expect(document.activeElement).toBe(moreBtn.element);

      // Explicit blur (focusout with relatedTarget=null) closes the dialog cleanly.
      await moreBtn.trigger('click');
      await nextTick();
      const activeOpt = wrapper.find<HTMLButtonElement>('button.stats-range-option.is-selected');
      expect(document.activeElement).toBe(activeOpt.element);
      activeOpt.element.blur();
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(moreBtn.attributes('aria-expanded')).toBe('false');
      expect(moreBtn.attributes('aria-controls')).toBeUndefined();

      // Moving focus outside the popover closes it without stealing focus back to the trigger.
      await moreBtn.trigger('click');
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(true);
      outsideBtn.focus();
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(document.activeElement).toBe(outsideBtn);

      // Moving focus from the popover to a quick preset pill also closes it cleanly.
      await moreBtn.trigger('click');
      await nextTick();
      const pill30d = wrapper.find<HTMLButtonElement>('button.stats-range-pill[data-range="30d"]');
      pill30d.element.focus();
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
      expect(document.activeElement).toBe(pill30d.element);

      // Clicking a quick preset pill keeps focus on the pill rather than moving to More.
      await pill30d.trigger('click');
      await nextTick();
      expect(wrapper.emitted('update:modelValue')).toEqual([['90d'], ['30d']]);
      expect(document.activeElement).toBe(pill30d.element);
    } finally {
      wrapper.unmount();
      outsideBtn.remove();
    }
  });

  it('stays open when its heading or padding is clicked while still closing on outside clicks', async () => {
    const outsideEl = document.createElement('div');
    outsideEl.textContent = 'Outside text';
    document.body.appendChild(outsideEl);

    const wrapper = mount(RangeSelect, {attachTo: document.body});
    try {
      const moreBtn = wrapper.find<HTMLButtonElement>('button.stats-range-more-btn');
      await moreBtn.trigger('click');
      await nextTick();

      const popover = wrapper.get<HTMLElement>('.stats-range-popover');
      const heading = wrapper.get<HTMLElement>('.stats-range-popover-heading');
      const activeOpt = wrapper.get<HTMLButtonElement>('button.stats-range-option.is-selected');
      expect(document.activeElement).toBe(activeOpt.element);
      expect(popover.attributes('tabindex')).toBe('-1');

      // Mousedown on heading or popover padding prevents the browser from blurring the focused option.
      for (const target of [heading.element, popover.element]) {
        const md = new MouseEvent('mousedown', {bubbles: true, cancelable: true});
        target.dispatchEvent(md);
        expect(md.defaultPrevented).toBe(true);
        if (!md.defaultPrevented) {
          activeOpt.element.blur();
        }
        target.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
        await nextTick();
        expect(wrapper.find('.stats-range-popover').exists()).toBe(true);
        expect(document.activeElement).toBe(activeOpt.element);
      }

      // Focusing the popover dialog container itself also keeps it open, and Escape still closes it.
      popover.element.focus();
      await nextTick();
      expect(document.activeElement).toBe(popover.element);
      expect(wrapper.find('.stats-range-popover').exists()).toBe(true);

      // Mousedown on an option button is not prevented so normal activation works.
      const opt90 = wrapper.get<HTMLButtonElement>('button.stats-range-option[data-range="90d"]');
      const optMd = new MouseEvent('mousedown', {bubbles: true, cancelable: true});
      opt90.element.dispatchEvent(optMd);
      expect(optMd.defaultPrevented).toBe(false);

      // Clicking outside still dismisses the popover.
      await new Promise((resolve) => setTimeout(resolve, 0));
      outsideEl.dispatchEvent(new Event('pointerdown', {bubbles: true, composed: true}));
      outsideEl.dispatchEvent(new MouseEvent('click', {bubbles: true, composed: true}));
      await nextTick();
      expect(wrapper.find('.stats-range-popover').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      outsideEl.remove();
    }
  });
});
