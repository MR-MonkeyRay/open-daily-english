/**
 * @fileoverview Shared reduced-motion preference check and scroll helpers.
 */

/**
 * Returns true when `prefers-reduced-motion: reduce` currently matches.
 * Queried dynamically on each call so runtime OS changes take effect immediately.
 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Scrolls `el` into view using `'auto'` when reduced motion is preferred and `'smooth'` otherwise.
 */
export function scrollElementIntoView(
  el: Element | null | undefined,
  options: {block?: ScrollLogicalPosition} = {},
): void {
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: options.block ?? 'start',
    });
  }
}

/**
 * Scrolls the element matching `id` into view while honoring `prefers-reduced-motion`.
 */
export function scrollToElementById(
  id: string,
  options: {block?: ScrollLogicalPosition} = {},
): void {
  if (typeof document === 'undefined') {
    return;
  }
  scrollElementIntoView(document.getElementById(id), options);
}
