import {describe, expect, it} from 'vitest';
import {
  buildDailyPath,
  buildRouteUrl,
  buildWordPath,
  pageTitle,
  readRouteParams,
} from './route_url';

describe('route_url', () => {
  it('round-trips standard pages and query parameters', () => {
    for (const [pathname, search, expected] of [
      ['/', '', '/'],
      ['/daily/2026-11-28', '', '/daily/2026-11-28'],
      ['/daily/2026-11-28', '?ref=nav', '/daily/2026-11-28?ref=nav'],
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

    const trailingDaily = readRouteParams('/daily/2026-11-28/', '');
    expect(trailingDaily.get('date')).toBe('2026-11-28');
    expect(buildRouteUrl(trailingDaily)).toBe(buildDailyPath('2026-11-28'));

    const bareDaily = readRouteParams('/daily/', '?date=2026-11-28&view=stats');
    expect(bareDaily.get('view')).toBeNull();
    expect(bareDaily.get('date')).toBeNull();
    expect(buildRouteUrl(bareDaily)).toBe('/');

    const bareDailyNoSlash = readRouteParams('/daily', '?date=2026-11-28');
    expect(bareDailyNoSlash.get('date')).toBeNull();
    expect(buildRouteUrl(bareDailyNoSlash)).toBe('/');

    const blankDaily = readRouteParams('/daily/%20%20', '');
    expect(blankDaily.get('date')).toBeNull();
    expect(buildRouteUrl(blankDaily)).toBe('/');

    const badDailyEscape = readRouteParams('/daily/%E0%A4%A', '?date=2026-11-28');
    expect(badDailyEscape.get('date')).toBeNull();
    expect(buildRouteUrl(badDailyEscape)).toBe('/');

    const nestedDaily = readRouteParams('/daily/2026-11-28/extra', '');
    expect(nestedDaily.get('date')).toBeNull();
    expect(buildRouteUrl(nestedDaily)).toBe('/');
  });

  it('rewrites legacy ?view= and ?date= URLs to canonical paths while preserving other params and hash', () => {
    expect(buildRouteUrl(readRouteParams('/', '?view=explore&word=serendipity'))).toBe(
      '/word/serendipity',
    );
    expect(buildRouteUrl(readRouteParams('/', '?view=explore'))).toBe('/explore');
    expect(buildRouteUrl(readRouteParams('/', '?view=stats&range=30d&date=2026-11-28'))).toBe(
      '/stats?range=30d',
    );
    expect(buildRouteUrl(readRouteParams('/', '?view=quiz&tab=wrong'))).toBe('/quiz?tab=wrong');
    expect(buildRouteUrl(readRouteParams('/', '?view=docs'), '#ep-daily')).toBe('/docs#ep-daily');
    expect(buildRouteUrl(readRouteParams('/', '?date=2026-11-28'))).toBe('/daily/2026-11-28');
    expect(buildRouteUrl(readRouteParams('/', '?date='))).toBe('/');
    expect(buildRouteUrl(readRouteParams('/', '?date=%20&ref=nav'))).toBe('/?ref=nav');
    expect(buildRouteUrl(readRouteParams('/', '?view=today&date=2026-11-28&ref=nav'), '#top')).toBe(
      '/daily/2026-11-28?ref=nav#top',
    );
  });

  it('lets path-derived route override conflicting query parameters', () => {
    const params = readRouteParams('/word/serendipity', '?view=stats&word=other');
    expect(params.get('view')).toBe('explore');
    expect(params.get('word')).toBe('serendipity');
    expect(buildRouteUrl(params)).toBe('/word/serendipity');

    const dailyParams = readRouteParams('/daily/2026-11-28', '?view=stats&word=foo&date=2026-01-01');
    expect(dailyParams.get('view')).toBeNull();
    expect(dailyParams.get('word')).toBeNull();
    expect(dailyParams.get('date')).toBe('2026-11-28');
    expect(buildRouteUrl(dailyParams)).toBe('/daily/2026-11-28');
  });

  it('builds localized document titles for all views', () => {
    expect(pageTitle('today')).toBe('Open Daily English');
    expect(pageTitle('today', null, '   ')).toBe('Open Daily English');
    expect(pageTitle('today', null, '2026-11-28')).toBe('2026-11-28 每日一词 | Open Daily English');
    expect(pageTitle('explore', null, '2026-11-28')).toBe('探索与查词 | Open Daily English');
    expect(pageTitle('explore', 'serendipity')).toBe(
      'serendipity — 释义、音标与例句 | Open Daily English',
    );
    expect(pageTitle('quiz')).toBe('词汇测验 | Open Daily English');
    expect(pageTitle('stats')).toBe('公开统计 | Open Daily English');
    expect(pageTitle('docs')).toBe('API 文档 | Open Daily English');
  });
});
