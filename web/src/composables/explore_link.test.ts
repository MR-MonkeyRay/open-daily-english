/**
 * @fileoverview Unit tests for shared Explore deep-link URL builder and
 * plain primary-click interception guard (`explore_link.ts`).
 */

import {describe, expect, it} from 'vitest';
import {buildExploreWordHref, isPlainPrimaryClick} from './explore_link';

describe('explore_link', () => {
  it('builds encoded Explore deep-link hrefs for plain and special-character headwords', () => {
    expect(buildExploreWordHref('serendipity')).toBe('/?view=explore&word=serendipity');
    expect(buildExploreWordHref('  serendipity  ')).toBe('/?view=explore&word=serendipity');
    expect(buildExploreWordHref('C++')).toBe('/?view=explore&word=C%2B%2B');
    expect(buildExploreWordHref('foo/bar.md')).toBe('/?view=explore&word=foo%2Fbar.md');
    expect(buildExploreWordHref('node.json')).toBe('/?view=explore&word=node.json');
    expect(buildExploreWordHref('a&b=c')).toBe('/?view=explore&word=a%26b%3Dc');
    expect(buildExploreWordHref('   ')).toBe('/?view=explore');
  });

  it('intercepts only unmodified primary-button clicks that are not already defaultPrevented', () => {
    expect(isPlainPrimaryClick(new MouseEvent('click', {button: 0, cancelable: true}))).toBe(true);
    expect(isPlainPrimaryClick(new MouseEvent('click', {button: 1, cancelable: true}))).toBe(false);
    expect(isPlainPrimaryClick(new MouseEvent('click', {button: 2, cancelable: true}))).toBe(false);
    expect(
      isPlainPrimaryClick(new MouseEvent('click', {button: 0, ctrlKey: true, cancelable: true})),
    ).toBe(false);
    expect(
      isPlainPrimaryClick(new MouseEvent('click', {button: 0, metaKey: true, cancelable: true})),
    ).toBe(false);
    expect(
      isPlainPrimaryClick(new MouseEvent('click', {button: 0, shiftKey: true, cancelable: true})),
    ).toBe(false);
    expect(
      isPlainPrimaryClick(new MouseEvent('click', {button: 0, altKey: true, cancelable: true})),
    ).toBe(false);

    const prevented = new MouseEvent('click', {button: 0, cancelable: true});
    prevented.preventDefault();
    expect(isPlainPrimaryClick(prevented)).toBe(false);
  });
});
