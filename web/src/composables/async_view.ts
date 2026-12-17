/**
 * @fileoverview Resilient async view loading and Vite stale-chunk preload recovery
 * for lazily split SPA tabs (`QuizView`, `StatsView`, and `DocsView`).
 */

import {
  getCurrentScope,
  onScopeDispose,
  reactive,
  ref,
  type AsyncComponentLoader,
  type Component,
  type Ref,
} from 'vue';

/** Lazily loaded top-level SPA tabs managed by `defineAsyncComponent`. */
export type AsyncViewId = 'quiz' | 'stats' | 'docs';

/** Delay before showing the loading skeleton so fast chunk loads never flash. */
export const ASYNC_VIEW_LOADING_DELAY_MS = 150;

/**
 * Runtime hooks for dynamic chunk imports and page reloads.
 * Kept on an exported object so integration tests can simulate chunk failures,
 * Vite preload errors, and reloads without patching non-configurable globals.
 */
export const asyncViewRuntime = {
  loadQuizView: (): Promise<unknown> => import('../components/QuizView.vue'),
  loadStatsView: (): Promise<unknown> => import('../components/StatsView.vue'),
  loadDocsView: (): Promise<unknown> => import('../components/DocsView.vue'),
  reloadPage: (): void => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  },
};

interface AsyncViewSlotState {
  attempt: number;
  failed: boolean;
  isPreloadError: boolean;
}

export interface AsyncViewRecovery {
  /** True when a `vite:preloadError` was not claimed by an async view loader failure. */
  standalonePreloadError: Ref<boolean>;
  /** Stable per-view key that increments on Retry so Vue remounts `AsyncComponentWrapper`. */
  viewKey: (view: AsyncViewId) => string;
  /** Whether the given view's latest load attempt failed. */
  isViewFailed: (view: AsyncViewId) => boolean;
  /** Whether the given view's failure came from a `vite:preloadError` stale-chunk event. */
  isPreloadError: (view: AsyncViewId) => boolean;
  /** Wraps a dynamic import loader to classify preload errors by original Error identity. */
  wrapLoader: (view: AsyncViewId, rawLoader: () => Promise<unknown>) => AsyncComponentLoader;
  /** Clears stale error state and increments the view key to force a fresh re-import. */
  retryView: (view: AsyncViewId) => void;
  /** Resets per-view error flags when navigating away from a failed view. */
  clearViewError: (view: AsyncViewId) => void;
  /** True for loader errors managed by this composable (used to filter `onErrorCaptured`). */
  isManagedError: (err: unknown) => boolean;
  /** Removes the `vite:preloadError` window listener. */
  dispose: () => void;
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function toError(value: unknown, fallback: string): Error {
  if (value instanceof Error) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return new Error(value);
  }
  return new Error(fallback);
}

/**
 * Coordinates async view loading, retry remounting, and `vite:preloadError` recovery.
 * Leaves `vite:preloadError` uncancelled so Vite rethrows the original error directly into
 * the failing `import()` promise (and Vue's `defineAsyncComponent` error path), and uses
 * original `event.payload` identity to classify preload failures per view.
 */
export function useAsyncViewRecovery(): AsyncViewRecovery {
  const views = reactive<Record<AsyncViewId, AsyncViewSlotState>>({
    quiz: {attempt: 0, failed: false, isPreloadError: false},
    stats: {attempt: 0, failed: false, isPreloadError: false},
    docs: {attempt: 0, failed: false, isPreloadError: false},
  });
  const standalonePreloadError = ref<boolean>(false);

  const preloadErrors = new WeakSet<object>();
  const managedErrors = new WeakSet<Error>();
  let latestPreloadPayload: unknown = null;
  let disposed = false;

  function handlePreloadError(event: Event): void {
    // Leave `vite:preloadError` uncancelled so Vite rethrows into the failing import's
    // Promise chain instead of swallowing it. Never trigger an automatic reload.
    const payload = (event as Event & {payload?: unknown}).payload;
    if (isObjectLike(payload)) {
      preloadErrors.add(payload);
    }

    latestPreloadPayload = payload ?? Symbol('preload');
    standalonePreloadError.value = true;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('vite:preloadError', handlePreloadError);
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('vite:preloadError', handlePreloadError);
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(dispose);
  }

  function wrapLoader(
    view: AsyncViewId,
    rawLoader: () => Promise<unknown>,
  ): AsyncComponentLoader {
    return async () => {
      views[view].failed = false;
      views[view].isPreloadError = false;
      try {
        const mod = await rawLoader();
        if (!isObjectLike(mod)) {
          throw new Error(`Async view "${view}" resolved to an empty module`);
        }
        views[view].failed = false;
        views[view].isPreloadError = false;
        standalonePreloadError.value = false;
        latestPreloadPayload = null;
        return mod as Component;
      } catch (rawErr) {
        const isPreload = isObjectLike(rawErr) && preloadErrors.has(rawErr);
        if (isPreload && rawErr === latestPreloadPayload) {
          standalonePreloadError.value = false;
          latestPreloadPayload = null;
        }
        const err = toError(rawErr, `Failed to load ${view} view`);
        views[view].failed = true;
        views[view].isPreloadError = isPreload;
        managedErrors.add(err);
        throw err;
      }
    };
  }

  function viewKey(view: AsyncViewId): string {
    return `${view}-${views[view].attempt}`;
  }

  function isViewFailed(view: AsyncViewId): boolean {
    return views[view].failed;
  }

  function isPreloadError(view: AsyncViewId): boolean {
    return views[view].isPreloadError;
  }

  function retryView(view: AsyncViewId): void {
    views[view].failed = false;
    views[view].isPreloadError = false;
    standalonePreloadError.value = false;
    latestPreloadPayload = null;
    views[view].attempt += 1;
  }

  function clearViewError(view: AsyncViewId): void {
    views[view].failed = false;
    views[view].isPreloadError = false;
  }

  function isManagedError(err: unknown): boolean {
    return err instanceof Error && managedErrors.has(err);
  }

  return {
    standalonePreloadError,
    viewKey,
    isViewFailed,
    isPreloadError,
    wrapLoader,
    retryView,
    clearViewError,
    isManagedError,
    dispose,
  };
}
