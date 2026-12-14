/**
 * @fileoverview Unit tests for async view loading recovery (`async_view.ts`),
 * `AsyncViewError.vue`, and `DocsSkeleton.vue`.
 */

import {mount} from '@vue/test-utils';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {defineComponent, h} from 'vue';
import AsyncViewError from '../components/AsyncViewError.vue';
import DocsSkeleton from '../components/DocsSkeleton.vue';
import QuizSkeleton from '../components/QuizSkeleton.vue';
import {useAsyncViewRecovery, type AsyncViewRecovery} from './async_view';
import {initLocalePreference, LOCALE_STORAGE_KEY, setLocale} from './i18n';

function createPreloadErrorEvent(payload?: Error): Event & {payload?: Error} {
  const event = new Event('vite:preloadError', {cancelable: true}) as Event & {
    payload?: Error;
  };
  if (payload) {
    event.payload = payload;
  }
  return event;
}

/** Mirrors Vite's `handlePreloadError`: dispatches `vite:preloadError` and rethrows unless cancelled. */
function simulateVitePreloadFailure(err: Error): Event {
  const event = createPreloadErrorEvent(err);
  window.dispatchEvent(event);
  if (!event.defaultPrevented) {
    throw err;
  }
  return event;
}

const StubComp = defineComponent({
  name: 'StubComp',
  setup() {
    return () => h('div', 'stub');
  },
});

describe('AsyncViewError.vue & DocsSkeleton.vue', () => {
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

  it('renders localized generic and stale-preload error copy and emits retry/reload', async () => {
    const wrapper = mount(AsyncViewError, {
      props: {view: 'stats', isPreloadError: false},
    });
    expect(wrapper.attributes('role')).toBe('alert');
    expect(wrapper.find('.async-view-error-title').text()).toContain('统计');
    expect(wrapper.find('.async-view-error-title').text()).toContain('无法加载');

    const buttons = wrapper.findAll('button');
    expect(buttons).toHaveLength(2);
    await buttons[0]!.trigger('click');
    await buttons[1]!.trigger('click');
    expect(wrapper.emitted('retry')).toHaveLength(1);
    expect(wrapper.emitted('reload')).toHaveLength(1);

    await wrapper.setProps({isPreloadError: true});
    expect(wrapper.find('.async-view-error-title').text()).toContain('资源已更新或失效');

    setLocale('en');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.async-view-error-title').text()).toContain('Stats');
    expect(wrapper.findAll('button')[0]!.text()).toContain('Retry');
    expect(wrapper.findAll('button')[1]!.text()).toContain('Reload page');
    wrapper.unmount();
  });

  it('renders DocsSkeleton with accessible busy status and locale-aware aria-label', () => {
    const zh = mount(DocsSkeleton);
    expect(zh.find('.docs-skeleton').attributes('role')).toBe('status');
    expect(zh.find('.docs-skeleton').attributes('aria-busy')).toBe('true');
    expect(zh.find('.docs-skeleton').attributes('aria-label')).toBe('正在加载接口文档');
    zh.unmount();

    setLocale('en');
    const en = mount(DocsSkeleton);
    expect(en.find('.docs-skeleton').attributes('aria-label')).toBe('Loading API documentation');
    en.unmount();

    const custom = mount(DocsSkeleton, {props: {label: 'Custom docs label'}});
    expect(custom.find('.docs-skeleton').attributes('aria-label')).toBe('Custom docs label');
    custom.unmount();
  });

  it('renders AsyncViewError for quiz view and QuizSkeleton with locale-aware aria-label', async () => {
    const err = mount(AsyncViewError, {
      props: {view: 'quiz', isPreloadError: false},
    });
    expect(err.find('.async-view-error-title').text()).toContain('测验');
    setLocale('en');
    await err.vm.$nextTick();
    expect(err.find('.async-view-error-title').text()).toContain('Quiz');
    err.unmount();

    setLocale('zh-CN');
    const zh = mount(QuizSkeleton);
    expect(zh.find('.quiz-skeleton').attributes('role')).toBe('status');
    expect(zh.find('.quiz-skeleton').attributes('aria-busy')).toBe('true');
    expect(zh.find('.quiz-skeleton').attributes('aria-label')).toBe('正在加载词汇测验');
    zh.unmount();

    setLocale('en');
    const en = mount(QuizSkeleton);
    expect(en.find('.quiz-skeleton').attributes('aria-label')).toBe('Loading vocabulary quiz');
    en.unmount();
  });
});

describe('useAsyncViewRecovery', () => {
  let recovery: AsyncViewRecovery | null = null;

  afterEach(() => {
    recovery?.dispose();
    recovery = null;
  });

  it('leaves vite:preloadError uncancelled and classifies the rethrown error by original Error identity', async () => {
    recovery = useAsyncViewRecovery();
    const originalErr = new Error('Unable to preload CSS for /assets/StatsView-old.css');
    let observedEvent: Event | null = null;

    const loader = recovery.wrapLoader('stats', async () => {
      const event = createPreloadErrorEvent(originalErr);
      observedEvent = event;
      window.dispatchEvent(event);
      if (!event.defaultPrevented) {
        throw originalErr;
      }
      return undefined;
    });

    let caught: unknown;
    try {
      await loader();
    } catch (err) {
      caught = err;
    }

    expect(observedEvent).not.toBeNull();
    expect(observedEvent!.defaultPrevented).toBe(false);
    expect(caught).toBe(originalErr);
    expect(recovery.isViewFailed('stats')).toBe(true);
    expect(recovery.isPreloadError('stats')).toBe(true);
    expect(recovery.isManagedError(caught)).toBe(true);
    expect(recovery.standalonePreloadError.value).toBe(false);
  });

  it('attributes preload errors per view without misattributing a pending stats failure to docs', async () => {
    recovery = useAsyncViewRecovery();

    let rejectStats!: (err: Error) => void;
    let resolveDocs!: (value: unknown) => void;
    const statsLoader = recovery.wrapLoader(
      'stats',
      () =>
        new Promise((resolve, reject) => {
          void resolve;
          rejectStats = reject;
        }),
    );
    const docsLoader = recovery.wrapLoader(
      'docs',
      () =>
        new Promise((resolve) => {
          resolveDocs = resolve;
        }),
    );

    const statsPromise = statsLoader();
    const docsPromise = docsLoader();

    const statsPreloadErr = new Error('Failed to fetch /assets/StatsView-old.js');
    try {
      simulateVitePreloadFailure(statsPreloadErr);
    } catch (err) {
      rejectStats(err as Error);
    }
    resolveDocs({default: StubComp});

    await expect(statsPromise).rejects.toBe(statsPreloadErr);
    await expect(docsPromise).resolves.toEqual({default: StubComp});
    expect(recovery.isViewFailed('stats')).toBe(true);
    expect(recovery.isPreloadError('stats')).toBe(true);
    expect(recovery.isViewFailed('docs')).toBe(false);
    expect(recovery.isPreloadError('docs')).toBe(false);

    // A concurrent ordinary network failure on docs is not misclassified as a preload error.
    let rejectStats2!: (err: Error) => void;
    let rejectDocs2!: (err: Error) => void;
    const statsLoader2 = recovery.wrapLoader(
      'stats',
      () =>
        new Promise((resolve, reject) => {
          void resolve;
          rejectStats2 = reject;
        }),
    );
    const docsLoader2 = recovery.wrapLoader(
      'docs',
      () =>
        new Promise((resolve, reject) => {
          void resolve;
          rejectDocs2 = reject;
        }),
    );

    const pStats2 = statsLoader2();
    const pDocs2 = docsLoader2();
    const statsErr2 = new Error('Unable to preload CSS for /assets/StatsView-old.css');
    const docsNetworkErr = new TypeError('Failed to fetch');
    try {
      simulateVitePreloadFailure(statsErr2);
    } catch (err) {
      rejectStats2(err as Error);
    }
    rejectDocs2(docsNetworkErr);

    await expect(pStats2).rejects.toBe(statsErr2);
    await expect(pDocs2).rejects.toBe(docsNetworkErr);
    expect(recovery.isPreloadError('stats')).toBe(true);
    expect(recovery.isPreloadError('docs')).toBe(false);
  });

  it('removes the vite:preloadError listener on dispose', () => {
    recovery = useAsyncViewRecovery();
    recovery.dispose();

    window.dispatchEvent(createPreloadErrorEvent(new Error('after dispose')));
    expect(recovery.standalonePreloadError.value).toBe(false);
  });
});
