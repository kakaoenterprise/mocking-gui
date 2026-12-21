const SCROLLABLE_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

const canScroll = (element: Element, axis: 'x' | 'y'): boolean => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const overflow = axis === 'y' ? style?.overflowY : style?.overflowX;
  if (!overflow || !SCROLLABLE_OVERFLOW.has(overflow)) return false;
  return axis === 'y'
    ? element.scrollHeight > element.clientHeight
    : element.scrollWidth > element.clientWidth;
};

export type ScrollRangeOptions = {
  /**
   * Viewport y coordinate above which content is covered, such as the bottom of a sticky
   * header. A match above it counts as hidden and is centered in the space below it.
   */
  obscuredTop?: number;
};

/**
 * Scrolls each scroll container between the range and `boundary` (inclusive) so that the
 * range is centered in it. Unlike `scrollIntoView`, nothing outside `boundary` moves,
 * so the host page keeps its scroll position.
 */
export const scrollRangeIntoView = (
  range: Range,
  boundary: Element,
  options: ScrollRangeOptions = {},
): void => {
  if (typeof range.getBoundingClientRect !== 'function') return;

  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    const target = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();

    if (canScroll(element, 'y')) {
      const top = Math.max(box.top, options.obscuredTop ?? box.top);
      if (target.top < top || target.bottom > box.bottom) {
        const visibleHeight = element.clientHeight - (top - box.top);
        element.scrollTop += target.top - top - (visibleHeight - target.height) / 2;
      }
    }
    if (canScroll(element, 'x') && (target.left < box.left || target.right > box.right)) {
      element.scrollLeft += target.left - box.left - (element.clientWidth - target.width) / 2;
    }

    if (element === boundary) return;
  }
};

/** Bottom edge of the nearest sticky ancestor of `element`, or `undefined` if there is none. */
export const getStickyAncestorBottom = (element: Element | null): number | undefined => {
  for (let current = element; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (style?.position === 'sticky') return current.getBoundingClientRect().bottom;
  }
  return undefined;
};
