import {describe, expect, it} from 'vitest';
import {buildRouteUrl, buildWordPath, pageTitle, readRouteParams} from './route_url';

describe('route_url', () => {
  it('round-trips standard pages and query parameters', () => {
    for (const [pathname, search, expected] of [
      ['/', '', '/'],
      ['/', '?date=2026-11-28', '/?date=2026-11-28'],
      ['/explore', '', '/explore'],
      ['/quiz', '?tab=wrong', '/quiz?tab=wrong'],
      ['/stats', '?range=30d', '/stats?range=30d'],
      ['/docs', '', '/docs'],
      ['/word/serendipity', '', '/word/serendipity'],
    ] as const) {
      const params = readRouteParams(pathname, search);
      expect(buildRouteUrl(params)).toBe(expected);
    }
  });

  it('handles spaces, slashes (%2F), CJK characters, trailing slashes, and malformed % escapes', () => {
    const spaceParams = readRouteParams('/word/ice%20cream', '');
    expect(spaceParams.get('view')).toBe('explore');
    expect(spaceParams.get('word')).toBe('ice cream');
    expect(buildRouteUrl(spaceParams)).toBe('/word/ice%20cream');

    const slashParams = readRouteParams('/word/and%2For', '');
    expect(slashParams.get('word')).toBe('and/or');
    expect(buildRouteUrl(slashParams)).toBe('/word/and%2For');

    const cjkParams = readRouteParams('/word/%E4%B8%AD%E6%96%87', '');
    expect(cjkParams.get('word')).toBe('中文');
    expect(buildRouteUrl(cjkParams)).toBe(buildWordPath('中文'));

    const trailingParams = readRouteParams('/word/serendipity/', '');
    expect(trailingParams.get('word')).toBe('serendipity');
    expect(buildRouteUrl(trailingParams)).toBe('/word/serendipity');

    const trailingDocs = readRouteParams('/docs/', '');
    expect(trailingDocs.get('view')).toBe('docs');
    expect(buildRouteUrl(trailingDocs)).toBe('/docs');

    const badEscape = readRouteParams('/word/%E0%A4%A', '');
    expect(badEscape.get('view')).toBe('explore');
    expect(badEscape.get('word')).toBeNull();
    expect(buildRouteUrl(badEscape)).toBe('/explore');

    const bareWord = readRouteParams('/word/', '');
    expect(bareWord.get('view')).toBe('explore');
    expect(buildRouteUrl(bareWord)).toBe('/explore');
  });

  it('rewrites legacy ?view= URLs to canonical paths while preserving view params and hash', () => {
    expect(buildRouteUrl(readRouteParams('/', '?view=explore&word=serendipity'))).toBe(
      '/word/serendipity',
    );
    expect(buildRouteUrl(readRouteParams('/', '?view=explore'))).toBe('/explore');
    expect(buildRouteUrl(readRouteParams('/', '?view=stats&range=30d'))).toBe('/stats?range=30d');
    expect(buildRouteUrl(readRouteParams('/', '?view=quiz&tab=wrong'))).toBe('/quiz?tab=wrong');
    expect(buildRouteUrl(readRouteParams('/', '?view=docs'), '#ep-daily')).toBe('/docs#ep-daily');
    expect(buildRouteUrl(readRouteParams('/', '?view=today&date=2026-11-28'))).toBe(
      '/?date=2026-11-28',
    );
  });

  it('lets path-derived view override conflicting ?view= query parameter', () => {
    const params = readRouteParams('/word/serendipity', '?view=stats&word=other');
    expect(params.get('view')).toBe('explore');
    expect(params.get('word')).toBe('serendipity');
    expect(buildRouteUrl(params)).toBe('/word/serendipity');
  });

  it('builds localized document titles for all views', () => {
    expect(pageTitle('today')).toBe('Open Daily English');
    expect(pageTitle('explore')).toBe('探索与查词 | Open Daily English');
    expect(pageTitle('explore', 'serendipity')).toBe(
      'serendipity — 释义、音标与例句 | Open Daily English',
    );
    expect(pageTitle('quiz')).toBe('词汇测验 | Open Daily English');
    expect(pageTitle('stats')).toBe('公开统计 | Open Daily English');
    expect(pageTitle('docs')).toBe('API 文档 | Open Daily English');
  });
});
