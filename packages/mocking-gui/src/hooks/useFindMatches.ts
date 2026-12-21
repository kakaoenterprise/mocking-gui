import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { FIND_HIGHLIGHT, FIND_MATCH_LIMIT, FIND_REFRESH_DELAY_MS } from '@constants/find';
import { scrollRangeIntoView } from '@utils/common/scrollRangeIntoView';
import { buildTextIndex, findMatches, toRange } from '@utils/common/textFinder';

/**
 * `HighlightRegistry` is a `Map` at runtime, but TypeScript only types its methods in
 * `lib.dom.iterable`, which this package does not load.
 */
type HighlightMap = Pick<Map<string, Highlight>, 'get' | 'set' | 'delete'>;

/** `CSS.highlights`, or `null` in browsers without the CSS Custom Highlight API. */
const getHighlightRegistry = (): HighlightMap | null => {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  if (typeof Highlight !== 'function') return null;
  return CSS.highlights as unknown as HighlightMap;
};

const NO_RANGES: Range[] = [];

type UseFindMatchesOptions = {
  /** Searches only while true. Highlights are removed when it turns false. */
  enabled: boolean;
  /** Element whose scroll containers may move to show a match. Defaults to the scope. */
  scrollBoundaryRef?: RefObject<HTMLElement | null>;
  /** Subtrees to leave out of the search. */
  isExcluded?: (element: Element) => boolean;
  /** Scroll to the first match when the query changes. Defaults to true. */
  scrollOnQueryChange?: boolean;
  /** Viewport y coordinate above which content is covered (a sticky header). */
  getObscuredTop?: () => number | undefined;
};

/**
 * Finds `query` in the visible text under `scopeRef`, paints the matches with the CSS Custom
 * Highlight API and steps through them. Shared by the panel find bar and the list search inputs.
 */
export const useFindMatches = (
  scopeRef: RefObject<HTMLElement | null>,
  query: string,
  options: UseFindMatchesOptions,
) => {
  const {
    enabled,
    scrollBoundaryRef,
    isExcluded,
    scrollOnQueryChange = true,
    getObscuredTop,
  } = options;
  const [foundRanges, setRanges] = useState<Range[]>([]);
  // Read as empty as soon as the search is turned off, so highlights go in the same commit.
  const ranges = enabled ? foundRanges : NO_RANGES;
  const [truncated, setTruncated] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // Read through refs so callers can pass inline functions without restarting the search.
  const isExcludedRef = useRef(isExcluded);
  const getObscuredTopRef = useRef(getObscuredTop);
  useEffect(() => {
    isExcludedRef.current = isExcluded;
    getObscuredTopRef.current = getObscuredTop;
  });

  const scrollTo = useCallback(
    (range: Range) => {
      const boundary = scrollBoundaryRef?.current ?? scopeRef.current;
      if (!boundary) return;
      scrollRangeIntoView(range, boundary, { obscuredTop: getObscuredTopRef.current?.() });
    },
    [scopeRef, scrollBoundaryRef],
  );

  /**
   * Recomputes matches. A new query (`resetActive`) jumps to the first match. A refresh after
   * a content change keeps the active match and does not scroll, so the list stays where the
   * user left it.
   */
  const search = useCallback(
    (resetActive: boolean) => {
      const scope = scopeRef.current;
      if (!scope || !query) {
        setRanges([]);
        setTruncated(false);
        setActiveIndex(0);
        return;
      }
      const index = buildTextIndex(scope, { isExcluded: isExcludedRef.current });
      const result = findMatches(index.text, query, FIND_MATCH_LIMIT);
      const nextRanges = result.matches.map(match => toRange(index, match));
      setRanges(nextRanges);
      setTruncated(result.truncated);
      setActiveIndex(previous =>
        resetActive ? 0 : Math.max(0, Math.min(previous, nextRanges.length - 1)),
      );
      if (resetActive && scrollOnQueryChange && nextRanges[0]) scrollTo(nextRanges[0]);
    },
    [scopeRef, query, scrollOnQueryChange, scrollTo],
  );

  // Search again when enabled or the query changes, and jump to the first match.
  useEffect(() => {
    if (!enabled) {
      setRanges([]);
      return;
    }
    search(true);
  }, [enabled, search]);

  // Keep matches in sync with the content: lists render progressively, filters change.
  useEffect(() => {
    const scope = scopeRef.current;
    if (!enabled || !query || !scope || typeof MutationObserver === 'undefined') return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(records => {
      const exclude = isExcludedRef.current;
      if (exclude && records.every(record => isInside(record.target, exclude))) return;
      clearTimeout(timer);
      timer = setTimeout(() => search(false), FIND_REFRESH_DELAY_MS);
    });
    observer.observe(scope, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [enabled, query, scopeRef, search]);

  // Paint matches. Only this hook's own highlights are removed, so two finders can hand over.
  useEffect(() => {
    const registry = getHighlightRegistry();
    if (!registry || ranges.length === 0) return;

    const active = ranges[activeIndex];
    const matchHighlight = new Highlight(...ranges.filter((_, index) => index !== activeIndex));
    const activeHighlight = active ? new Highlight(active) : null;
    registry.set(FIND_HIGHLIGHT.match, matchHighlight);
    if (activeHighlight) registry.set(FIND_HIGHLIGHT.active, activeHighlight);

    return () => {
      if (registry.get(FIND_HIGHLIGHT.match) === matchHighlight) {
        registry.delete(FIND_HIGHLIGHT.match);
      }
      if (activeHighlight && registry.get(FIND_HIGHLIGHT.active) === activeHighlight) {
        registry.delete(FIND_HIGHLIGHT.active);
      }
    };
  }, [ranges, activeIndex]);

  /**
   * Moves to the next or previous match and always scrolls it into view, even when the index
   * does not change (a single match the user has scrolled away from). Returns false when
   * there is nothing to step through.
   */
  const step = useCallback(
    (direction: 1 | -1): boolean => {
      if (ranges.length === 0) return false;
      const nextIndex = (activeIndex + direction + ranges.length) % ranges.length;
      setActiveIndex(nextIndex);
      scrollTo(ranges[nextIndex]);
      return true;
    },
    [activeIndex, ranges, scrollTo],
  );

  return { matchCount: ranges.length, truncated: enabled && truncated, activeIndex, step };
};

const isInside = (node: Node, isExcluded: (element: Element) => boolean): boolean => {
  for (
    let element: Element | null = node instanceof Element ? node : node.parentElement;
    element;
    element = element.parentElement
  ) {
    if (isExcluded(element)) return true;
  }
  return false;
};
