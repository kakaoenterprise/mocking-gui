// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scrollRangeIntoView } from './scrollRangeIntoView';

/** jsdom has no layout, so boxes are stubbed. Each rect is `{ top, height }` at scrollTop 0. */
const setBox = (element: Element, top: number, height: number) => {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 0, y: top, width: 100, height }),
  );
};

const setScrollable = (element: HTMLElement, clientHeight: number, scrollHeight: number) => {
  element.style.overflowY = 'auto';
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: scrollHeight });
};

const createRange = (top: number, text: Text) => {
  const range = document.createRange();
  range.selectNodeContents(text);
  range.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: 10, height: 20 });
  return range;
};

describe('scrollRangeIntoView', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const setup = () => {
    const boundary = document.createElement('div');
    const scroller = document.createElement('div');
    const text = document.createTextNode('match');
    scroller.appendChild(text);
    boundary.appendChild(scroller);
    document.body.appendChild(boundary);
    setScrollable(scroller, 200, 2000);
    setBox(scroller, 100, 200);
    return { boundary, scroller, text };
  };

  it('centers a match below the visible area of its scroll container', () => {
    const { boundary, scroller, text } = setup();
    scrollRangeIntoView(createRange(700, text), boundary);
    // 700 - 100 - (200 - 20) / 2
    expect(scroller.scrollTop).toBe(510);
  });

  it('leaves the container alone when the match is already visible', () => {
    const { boundary, scroller, text } = setup();
    scrollRangeIntoView(createRange(150, text), boundary);
    expect(scroller.scrollTop).toBe(0);
  });

  it('does not scroll containers outside the boundary', () => {
    const { boundary, scroller, text } = setup();
    setScrollable(document.body, 200, 2000);
    setBox(document.body, 0, 200);
    scrollRangeIntoView(createRange(700, text), boundary);
    expect(scroller.scrollTop).toBe(510);
    expect(document.body.scrollTop).toBe(0);
  });

  it('treats a match under a sticky header as hidden and centers it below the header', () => {
    const { boundary, scroller, text } = setup();
    scroller.scrollTop = 500;
    // The header covers 100..180, so the match at 150 is hidden although it is in the box.
    scrollRangeIntoView(createRange(150, text), boundary, { obscuredTop: 180 });
    // Visible height 200 - 80 = 120. 150 - 180 - (120 - 20) / 2 = -80
    expect(scroller.scrollTop).toBe(420);
  });

  it('leaves a match below the sticky header alone', () => {
    const { boundary, scroller, text } = setup();
    scrollRangeIntoView(createRange(200, text), boundary, { obscuredTop: 180 });
    expect(scroller.scrollTop).toBe(0);
  });

  it('does nothing when ranges have no layout API', () => {
    const { boundary, scroller, text } = setup();
    const range = document.createRange();
    range.selectNodeContents(text);
    expect(() => scrollRangeIntoView(range, boundary)).not.toThrow();
    expect(scroller.scrollTop).toBe(0);
  });
});
