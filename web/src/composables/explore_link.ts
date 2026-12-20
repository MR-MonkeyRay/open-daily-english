/**
 * @fileoverview Shared helpers for Explore exact-word deep links
 * (`/word/<headword>`) and SPA plain-click interception.
 */

import {buildWordPath} from './route_url';

/** Builds an encoded Explore deep-link URL for a headword. */
export function buildExploreWordHref(word: string): string {
  const trimmed = word.trim();
  return trimmed.length > 0 ? buildWordPath(trimmed) : '/explore';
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
