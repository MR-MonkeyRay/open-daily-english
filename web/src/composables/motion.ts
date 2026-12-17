/**
 * @fileoverview Purposeful motion primitives, cancelable WAAPI helpers,
 * sub-pixel-accurate FLIP gliders, action-verb icon kinetics, numeric counter
 * rolls, and reduced-motion-aware scrolling.
 */

const activeElementAnimations = new WeakMap<Element, Animation>();

function roundSubpixel(value: number): number {
  return Math.round(value * 100) / 100;
}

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

/**
 * Plays a GPU-composited Web Animations API keyframe sequence on `el`,
 * cancelling any previously tracked animation on the same element so rapid
 * repeated clicks never stack or jump. Safely no-ops under `prefers-reduced-motion`
 * or in environments without `Element.prototype.animate` (e.g. jsdom).
 */
export function playWAAPI(
  el: HTMLElement | SVGElement | null | undefined,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | null {
  if (!el) {
    return null;
  }
  const prev = activeElementAnimations.get(el);
  if (prev) {
    try {
      prev.cancel();
    } catch {
      // Ignore cancellation errors on already finished animations.
    }
    activeElementAnimations.delete(el);
  }
  if (prefersReducedMotion() || typeof el.animate !== 'function') {
    return null;
  }
  try {
    const anim = el.animate(keyframes, options);
    activeElementAnimations.set(el, anim);
    const clear = (): void => {
      if (activeElementAnimations.get(el) === anim) {
        activeElementAnimations.delete(el);
      }
    };
    anim.onfinish = clear;
    anim.oncancel = clear;
    return anim;
  } catch {
    return null;
  }
}

/**
 * Positions a persistent glider pill (`gliderEl`) over `activeEl` inside
 * `trackEl` along horizontal (`'x'`) or vertical (`'y'`) axis using sub-pixel
 * bounding-box geometry (with `offsetLeft`/`offsetWidth` fallback for headless tests).
 * Snaps without transition on initial mount (`data-glider-ready !== '1'`) or under
 * `prefers-reduced-motion`, skips redundant writes when target geometry is unchanged
 * (so `ResizeObserver` callbacks never interrupt an in-flight glide), and glides
 * smoothly with zero overshoot on subsequent user selections.
 */
export function syncGliderTrack(
  trackEl: HTMLElement | null | undefined,
  gliderEl: HTMLElement | null | undefined,
  activeEl: HTMLElement | null | undefined,
  axis: 'x' | 'y' = 'x',
  options: {animate?: boolean} = {},
): void {
  if (!trackEl || !gliderEl) {
    return;
  }
  if (!activeEl) {
    delete trackEl.dataset.gliderTarget;
    gliderEl.style.opacity = '0';
    return;
  }

  const trackRect =
    typeof trackEl.getBoundingClientRect === 'function'
      ? trackEl.getBoundingClientRect()
      : null;
  const activeRect =
    typeof activeEl.getBoundingClientRect === 'function'
      ? activeEl.getBoundingClientRect()
      : null;

  let coord = 0;
  let extent = 0;
  if (axis === 'x') {
    const hasSubpixelLayout =
      trackRect !== null &&
      activeRect !== null &&
      trackRect.width > 0 &&
      activeRect.width > 0;
    const scaleX =
      hasSubpixelLayout && trackEl.offsetWidth > 0
        ? trackRect.width / trackEl.offsetWidth
        : 1;
    coord = hasSubpixelLayout
      ? roundSubpixel(
          (activeRect.left - trackRect.left) / scaleX - trackEl.clientLeft + trackEl.scrollLeft,
        )
      : activeEl.offsetLeft;
    extent = hasSubpixelLayout
      ? roundSubpixel(activeRect.width / scaleX)
      : activeEl.offsetWidth;
  } else {
    const hasSubpixelLayout =
      trackRect !== null &&
      activeRect !== null &&
      trackRect.height > 0 &&
      activeRect.height > 0;
    const scaleY =
      hasSubpixelLayout && trackEl.offsetHeight > 0
        ? trackRect.height / trackEl.offsetHeight
        : 1;
    coord = hasSubpixelLayout
      ? roundSubpixel(
          (activeRect.top - trackRect.top) / scaleY - trackEl.clientTop + trackEl.scrollTop,
        )
      : activeEl.offsetTop;
    extent = hasSubpixelLayout
      ? roundSubpixel(activeRect.height / scaleY)
      : activeEl.offsetHeight;
  }

  const isReady = trackEl.dataset.gliderReady === '1';
  const targetKey = `${axis}:${coord}:${extent}`;
  if (
    isReady &&
    trackEl.dataset.gliderTarget === targetKey &&
    gliderEl.style.opacity === '1'
  ) {
    return;
  }

  const shouldAnimate =
    isReady && options.animate !== false && !prefersReducedMotion();

  if (!shouldAnimate) {
    gliderEl.classList.add('is-instant');
  } else {
    gliderEl.classList.remove('is-instant');
  }

  if (axis === 'x') {
    gliderEl.style.width = `${extent}px`;
    gliderEl.style.transform = `translate3d(${coord}px, 0, 0)`;
  } else {
    gliderEl.style.height = `${extent}px`;
    gliderEl.style.transform = `translate3d(0, ${coord}px, 0)`;
  }
  gliderEl.style.opacity = '1';
  trackEl.dataset.gliderReady = '1';
  trackEl.dataset.gliderTarget = targetKey;

  if (!shouldAnimate) {
    // Flush layout so the next user-driven move animates cleanly.
    void gliderEl.offsetWidth;
    gliderEl.classList.remove('is-instant');
  }
}

export type VerbKineticKind = 'spin-cw' | 'spin-ccw' | 'riffle' | 'slot';

/**
 * Triggers verb-coupled kinetic micro-motion on a button's child icon or label:
 * - `'spin-cw'`: `+180deg` crisp clockwise rotation (e.g. refresh quote)
 * - `'spin-ccw'`: `-360deg` counter-clockwise reset spin (e.g. reset filters)
 * - `'riffle'`: card-deal horizontal/rotational riffle (e.g. next random word)
 * - `'slot'`: vertical slot-reel flip (e.g. EN / 中 locale toggle)
 */
export function pulseVerbIcon(
  containerEl: HTMLElement | null | undefined,
  kind: VerbKineticKind,
): void {
  if (!containerEl || prefersReducedMotion()) {
    return;
  }
  const target =
    kind === 'slot'
      ? (containerEl.querySelector<HTMLElement>('.locale-toggle-text') ?? containerEl)
      : (containerEl.querySelector<SVGElement>('svg') ?? containerEl);

  if (kind === 'spin-cw') {
    playWAAPI(
      target,
      [{transform: 'rotate(0deg)'}, {transform: 'rotate(180deg)'}],
      {duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'},
    );
  } else if (kind === 'spin-ccw') {
    playWAAPI(
      target,
      [{transform: 'rotate(0deg)'}, {transform: 'rotate(-360deg)'}],
      {duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'},
    );
  } else if (kind === 'riffle') {
    playWAAPI(
      target,
      [
        {transform: 'translate3d(0, 0, 0) rotate(0deg)'},
        {transform: 'translate3d(-2.5px, -1.5px, 0) rotate(-7deg)'},
        {transform: 'translate3d(2.5px, 0.5px, 0) rotate(6deg)'},
        {transform: 'translate3d(0, 0, 0) rotate(0deg)'},
      ],
      {duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'},
    );
  } else {
    playWAAPI(
      target,
      [
        {transform: 'translate3d(0, 7px, 0)', opacity: 0},
        {transform: 'translate3d(0, 0, 0)', opacity: 1},
      ],
      {duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'},
    );
  }
}

/**
 * Animates an integer or float counter smoothly from `fromValue` to `toValue`
 * using `requestAnimationFrame` with quartic ease-out, jumping immediately under
 * `prefers-reduced-motion` or when `requestAnimationFrame` is unavailable.
 * Returns a cancellation callback.
 */
export function animateNumberRoll(
  fromValue: number,
  toValue: number,
  onUpdate: (current: number) => void,
  durationMs = 420,
): () => void {
  if (
    !Number.isFinite(fromValue) ||
    !Number.isFinite(toValue) ||
    fromValue === toValue ||
    durationMs <= 0 ||
    prefersReducedMotion() ||
    typeof requestAnimationFrame !== 'function'
  ) {
    onUpdate(toValue);
    return () => {};
  }

  let rafId = 0;
  let cancelled = false;
  const startTime =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const step = (now: number): void => {
    if (cancelled) {
      return;
    }
    const elapsed = Math.max(0, now - startTime);
    const t = Math.min(1, elapsed / durationMs);
    const eased = 1 - Math.pow(1 - t, 4);
    const current = fromValue + (toValue - fromValue) * eased;
    onUpdate(t >= 1 ? toValue : current);
    if (t < 1) {
      rafId = requestAnimationFrame(step);
    }
  };

  rafId = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
  };
}
