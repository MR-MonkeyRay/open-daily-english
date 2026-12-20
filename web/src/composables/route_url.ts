/**
 * @fileoverview Pure bidirectional mapping between path-based page URLs
 * (`/`, `/daily/<date>`, `/explore`, `/word/<headword>`, `/quiz`, `/stats`, `/docs`)
 * and the internal route parameter representation, plus per-page document titles.
 */

import type {ActiveView} from '../types';

/** Non-home SPA views that have dedicated top-level paths. */
export const PAGE_VIEWS = ['explore', 'quiz', 'stats', 'docs'] as const;

/** Union of views with dedicated top-level paths. */
export type PageView = (typeof PAGE_VIEWS)[number];

const PAGE_VIEW_SET: ReadonlySet<string> = new Set(PAGE_VIEWS);

/** Returns true when `value` is a recognized `ActiveView` identifier. */
export function isActiveView(value: string | null): value is ActiveView {
  return (
    value === 'today' ||
    value === 'explore' ||
    value === 'quiz' ||
    value === 'stats' ||
    value === 'docs'
  );
}

/** Builds the canonical path for an exact-word page (`/word/<encoded>`). */
export function buildWordPath(word: string): string {
  return `/word/${encodeURIComponent(word.trim())}`;
}

/** Builds the canonical path for a daily edition page (`/daily/<encoded>`). */
export function buildDailyPath(date: string): string {
  return `/daily/${encodeURIComponent(date.trim())}`;
}

/**
 * Parses `pathname` and `search` into normalized route parameters.
 * Path-derived view/word/date values take precedence over legacy query parameters.
 */
export function readRouteParams(pathname: string, search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  if (normalized === '/daily') {
    params.delete('view');
    params.delete('word');
    params.delete('date');
    return params;
  }

  if (normalized.startsWith('/daily/')) {
    const segment = normalized.slice('/daily/'.length);
    params.delete('view');
    params.delete('word');
    if (segment.length > 0 && !segment.includes('/')) {
      try {
        const decoded = decodeURIComponent(segment);
        if (decoded.trim().length > 0) {
          params.set('date', decoded);
        } else {
          params.delete('date');
        }
      } catch {
        params.delete('date');
      }
    } else {
      params.delete('date');
    }
    return params;
  }

  if (normalized === '/word') {
    params.set('view', 'explore');
    params.delete('word');
    return params;
  }

  if (normalized.startsWith('/word/')) {
    const segment = normalized.slice('/word/'.length);
    params.set('view', 'explore');
    if (segment.length > 0 && !segment.includes('/')) {
      try {
        const decoded = decodeURIComponent(segment);
        if (decoded.trim().length > 0) {
          params.set('word', decoded);
        } else {
          params.delete('word');
        }
      } catch {
        params.delete('word');
      }
    } else {
      params.delete('word');
    }
    return params;
  }

  const bare = normalized.startsWith('/') ? normalized.slice(1) : normalized;
  if (PAGE_VIEW_SET.has(bare)) {
    params.set('view', bare);
    if (bare !== 'explore') {
      params.delete('word');
    }
    return params;
  }

  return params;
}

/** Builds a canonical path-based URL (with query string and hash) from route params. */
export function buildRouteUrl(params: URLSearchParams, hash = ''): string {
  const next = new URLSearchParams(params);
  const rawView = next.get('view');
  next.delete('view');

  let pathname = '/';
  if (rawView === 'explore') {
    const rawWord = next.get('word')?.trim() ?? '';
    next.delete('word');
    next.delete('date');
    pathname = rawWord.length > 0 ? buildWordPath(rawWord) : '/explore';
  } else if (rawView && PAGE_VIEW_SET.has(rawView)) {
    next.delete('word');
    next.delete('date');
    pathname = `/${rawView}`;
  } else {
    next.delete('word');
    const rawDate = next.get('date')?.trim() ?? '';
    next.delete('date');
    if (rawDate.length > 0) {
      pathname = buildDailyPath(rawDate);
    }
  }

  const query = next.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

/** Returns the document `<title>` for the given view and optional word or date. */
export function pageTitle(
  view: ActiveView,
  word?: string | null,
  date?: string | null,
): string {
  const trimmedWord = word?.trim() ?? '';
  const trimmedDate = date?.trim() ?? '';
  switch (view) {
    case 'explore':
      return trimmedWord
        ? `${trimmedWord} — 释义、音标与例句 | Open Daily English`
        : '探索与查词 | Open Daily English';
    case 'quiz':
      return '词汇测验 | Open Daily English';
    case 'stats':
      return '公开统计 | Open Daily English';
    case 'docs':
      return 'API 文档 | Open Daily English';
    case 'today':
    default:
      return trimmedDate ? `${trimmedDate} 每日一词 | Open Daily English` : 'Open Daily English';
  }
}
