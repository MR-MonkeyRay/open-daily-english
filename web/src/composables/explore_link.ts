/**
 * @fileoverview Shared helpers for Explore exact-word deep links
 * (`/?view=explore&word=...`) and SPA plain-click interception.
 */

/** Builds an encoded Explore deep-link URL for a headword. */
export function buildExploreWordHref(word: string): string {
  const params = new URLSearchParams();
  params.set('view', 'explore');
  const trimmed = word.trim();
  if (trimmed.length > 0) {
    params.set('word', trimmed);
  }
  return `/?${params.toString()}`;
}

/**
 * Returns true only for unmodified primary-button clicks whose default action
 * has not already been prevented, allowing Ctrl/Cmd/Shift/Alt/middle clicks
 * to fall through to native browser navigation.
 */
export function isPlainPrimaryClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
