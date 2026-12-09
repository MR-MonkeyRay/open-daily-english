/**
 * @fileoverview Unit tests for `CefrRadarChart.vue`: canonical 6-axis CEFR
 * normalization, empty polygon handling, vertex & capsule cross-filter toggle
 * emissions, selected visual state, and Explore jump emissions.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {initLocalePreference, LOCALE_STORAGE_KEY} from '../../composables/i18n';
import CefrRadarChart from './CefrRadarChart.vue';

describe('CefrRadarChart.vue', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    Object.defineProperty(navigator, 'languages', {configurable: true, value: ['en']});
    Object.defineProperty(navigator, 'language', {configurable: true, value: 'en'});
    initLocalePreference();
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    initLocalePreference();
  });

  it('normalizes inputs onto all 6 canonical CEFR axes and lists only positive levels sorted descending', () => {
    const wrapper = mount(CefrRadarChart, {
      props: {
        items: [
          {id: ' c1 ', fullLabel: 'Advanced', count: 45},
          {id: 'b1', fullLabel: 'Intermediate', count: 120},
          {id: 'A2', fullLabel: 'Elementary', count: 0},
        ],
        selectedCefr: null,
        ariaLabel: 'Hot CEFR radar',
      },
    });

    // Always renders 6 SVG axes in canonical order A1..C2.
    const axisLabels = wrapper.findAll('text.cefr-radar-label').map((el) => el.text().trim());
    expect(axisLabels).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    expect(wrapper.find('polygon.cefr-radar-area').exists()).toBe(true);

    // Only positive levels render capsules, ordered by descending count (B1 then C1).
    const pills = wrapper.findAll('button.cefr-radar-pill');
    expect(pills).toHaveLength(2);
    expect(pills[0]!.text()).toContain('B1');
    expect(pills[0]!.text()).toContain('120');
    expect(pills[1]!.text()).toContain('C1');
    expect(pills[1]!.text()).toContain('45');

    expect(wrapper.find('[role="img"]').attributes('aria-label')).toBe(
      'Hot CEFR radar: B1 120, C1 45',
    );
    wrapper.unmount();
  });

  it('omits filled polygon and pills when all CEFR counts are zero', () => {
    const wrapper = mount(CefrRadarChart, {
      props: {
        items: [{id: 'B1', fullLabel: 'Intermediate', count: 0}],
        selectedCefr: null,
        ariaLabel: 'Hot CEFR radar',
      },
    });

    expect(wrapper.find('polygon.cefr-radar-area').exists()).toBe(false);
    expect(wrapper.findAll('button.cefr-radar-pill')).toHaveLength(0);
    expect(wrapper.find('[role="img"]').attributes('aria-label')).toBe('Hot CEFR radar');
    wrapper.unmount();
  });

  it('emits update:selectedCefr on capsule/vertex clicks, reflects selected state, and emits explore on jump click', async () => {
    const wrapper = mount(CefrRadarChart, {
      props: {
        items: [
          {id: 'B1', fullLabel: 'Intermediate', count: 150},
          {id: 'C1', fullLabel: 'Advanced', count: 80},
        ],
        selectedCefr: null,
        ariaLabel: 'Hot CEFR radar',
      },
    });

    // Clicking the B1 capsule selects B1.
    const b1Pill = wrapper.findAll('button.cefr-radar-pill')[0]!;
    await b1Pill.trigger('click');
    expect(wrapper.emitted('update:selectedCefr')).toEqual([['B1']]);

    // Updating selectedCefr prop marks pill pressed, highlights vertex, and enlarges dot radius.
    await wrapper.setProps({selectedCefr: 'B1'});
    expect(b1Pill.attributes('aria-pressed')).toBe('true');
    const b1Vertex = wrapper.findAll('.cefr-radar-vertex-group')[2]!;
    expect(b1Vertex.classes()).toContain('is-selected');
    expect(b1Vertex.find('circle.cefr-radar-dot').attributes('r')).toBe('5');

    // Clicking the already-selected SVG vertex toggles selection off (emits null).
    await b1Vertex.trigger('click');
    expect(wrapper.emitted('update:selectedCefr')).toEqual([['B1'], [null]]);

    // Clicking the jump arrow emits explore with the CEFR level without toggling filter.
    const jumpBtn = wrapper.findAll('button.cefr-radar-jump-btn')[1]!;
    expect(jumpBtn.attributes('aria-label')).toContain('C1');
    await jumpBtn.trigger('click');
    expect(wrapper.emitted('explore')).toEqual([['C1']]);

    wrapper.unmount();
  });
});
