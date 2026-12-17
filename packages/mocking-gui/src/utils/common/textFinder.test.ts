// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { buildTextIndex, findMatches, toRange } from './textFinder';

const mount = (html: string): HTMLElement => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
};

const matchedTexts = (root: HTMLElement, query: string, isExcluded?: (el: Element) => boolean) => {
  const index = buildTextIndex(root, { isExcluded });
  return findMatches(index.text, query, 100).matches.map(match => toRange(index, match).toString());
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('findMatches', () => {
  it('finds every match regardless of case', () => {
    expect(findMatches('Get users, GET orders', 'get', 10).matches).toEqual([
      { start: 0, end: 3 },
      { start: 11, end: 14 },
    ]);
  });

  it('does not count overlapping matches twice', () => {
    expect(findMatches('aaaa', 'aa', 10).matches).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it('returns nothing for an empty query', () => {
    expect(findMatches('anything', '', 10)).toEqual({ matches: [], truncated: false });
  });

  it('keeps offsets aligned when lowercasing would change the string length', () => {
    // 'İ'.toLowerCase() is two code units long.
    expect(findMatches('İstanbul api', 'api', 10).matches).toEqual([{ start: 9, end: 12 }]);
  });

  it('stops at the limit and reports truncation', () => {
    const result = findMatches('a a a a', 'a', 3);
    expect(result.matches).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it('does not report truncation when the matches fit the limit exactly', () => {
    expect(findMatches('a a a', 'a', 3).truncated).toBe(false);
  });
});

describe('buildTextIndex and toRange', () => {
  it('matches across inline elements in the same block', () => {
    const root = mount('<p><span>/api/</span><strong>users</strong></p>');
    expect(matchedTexts(root, 'api/users')).toEqual(['api/users']);
  });

  it('does not match across separate blocks', () => {
    const root = mount('<div>GET</div><div>users</div>');
    expect(matchedTexts(root, 'getusers')).toEqual([]);
    expect(matchedTexts(root, 'users')).toEqual(['users']);
  });

  it('does not match across inline-block elements such as buttons', () => {
    const root = mount('<p><button>Save</button><button>All</button></p>');
    expect(matchedTexts(root, 'saveall')).toEqual([]);
  });

  it('skips hidden elements', () => {
    const root = mount('<p hidden>secret</p><p style="visibility: hidden">secret</p><p>shown</p>');
    expect(matchedTexts(root, 'secret')).toEqual([]);
    expect(matchedTexts(root, 'shown')).toEqual(['shown']);
  });

  it('skips form controls, scripts and styles', () => {
    const root = mount(
      '<textarea>needle</textarea><style>.needle{}</style><script>needle</script><p>needle</p>',
    );
    expect(matchedTexts(root, 'needle')).toEqual(['needle']);
  });

  it('skips excluded subtrees', () => {
    const root = mount('<div data-skip><p>needle</p></div><p>needle</p>');
    expect(matchedTexts(root, 'needle', el => el.hasAttribute('data-skip'))).toEqual(['needle']);
  });

  it('builds ranges on the original text nodes', () => {
    const root = mount('<p>Find <em>me</em> here</p>');
    const index = buildTextIndex(root);
    const [match] = findMatches(index.text, 'me here', 10).matches;
    const range = toRange(index, match);
    expect(range.startContainer.textContent).toBe('me');
    expect(range.startOffset).toBe(0);
    expect(range.endContainer.textContent).toBe(' here');
    expect(range.endOffset).toBe(5);
  });
});
