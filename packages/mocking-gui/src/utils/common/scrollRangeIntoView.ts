const SCROLLABLE_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

const canScroll = (element: Element, axis: 'x' | 'y'): boolean => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const overflow = axis === 'y' ? style?.overflowY : style?.overflowX;
  if (!overflow || !SCROLLABLE_OVERFLOW.has(overflow)) return false;
  return axis === 'y'
    ? element.scrollHeight > element.clientHeight
    : element.scrollWidth > element.clientWidth;
};

/**
 * Scrolls each scroll container between the range and `boundary` (inclusive) so that the
 * range is centered in it. Unlike `scrollIntoView`, nothing outside `boundary` moves,
 * so the host page keeps its scroll position.
 */
export const scrollRangeIntoView = (range: Range, boundary: Element): void => {
  if (typeof range.getBoundingClientRect !== 'function') return;

  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    const target = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();

    if (canScroll(element, 'y') && (target.top < box.top || target.bottom > box.bottom)) {
      element.scrollTop += target.top - box.top - (element.clientHeight - target.height) / 2;
    }
    if (canScroll(element, 'x') && (target.left < box.left || target.right > box.right)) {
      element.scrollLeft += target.left - box.left - (element.clientWidth - target.width) / 2;
    }

    if (element === boundary) return;
  }
};
