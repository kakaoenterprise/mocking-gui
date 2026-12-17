import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  FIND_BAR_ATTRIBUTE,
  FIND_HIGHLIGHT,
  FIND_MATCH_LIMIT,
  FIND_REFRESH_DELAY_MS,
} from '@constants/find';
import { getFindKeyAction, isMacPlatform } from '@utils/common/keyboard';
import { scrollRangeIntoView } from '@utils/common/scrollRangeIntoView';
import { buildTextIndex, findMatches, toRange } from '@utils/common/textFinder';

export type PanelFindBarProps = {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  activeIndex: number;
  matchCount: number;
  truncated: boolean;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
};

const isInsideFindBar = (node: Node): boolean => {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(`[${FIND_BAR_ATTRIBUTE}]`) != null;
};

/**
 * `HighlightRegistry` is a `Map` at runtime, but TypeScript only types its methods in
 * `lib.dom.iterable`, which this package does not load.
 */
type HighlightMap = Pick<Map<string, Highlight>, 'set' | 'delete'>;

/** `CSS.highlights`, or `null` in browsers without the CSS Custom Highlight API. */
const getHighlightRegistry = (): HighlightMap | null => {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  if (typeof Highlight !== 'function') return null;
  return CSS.highlights as unknown as HighlightMap;
};

/** The focused element in the tree that holds `root`, which may be a shadow root. */
const getFocusedElement = (root: HTMLElement): HTMLElement | null => {
  const tree = root.getRootNode() as Document | ShadowRoot;
  const focused = tree.activeElement;
  return focused instanceof HTMLElement ? focused : null;
};

/**
 * Browser-style find inside the panel: Cmd+F (macOS) or Ctrl+F opens a find bar that
 * highlights matches in the panel's visible text. Works on every tab.
 * Attach `handleKeyDown` to the panel root, which must be focusable (`tabIndex={-1}`).
 */
export const usePanelFind = (rootRef: RefObject<HTMLElement | null>) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [ranges, setRanges] = useState<Range[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  /**
   * Recomputes matches. A new query (`resetActive`) jumps to the first match. A refresh after
   * a content change keeps the active match and does not scroll, so the list stays where the
   * user left it.
   */
  const search = useCallback(
    (resetActive: boolean) => {
      const root = rootRef.current;
      if (!root || !query) {
        setRanges([]);
        setTruncated(false);
        setActiveIndex(0);
        return;
      }
      const index = buildTextIndex(root, { isExcluded: isInsideFindBar });
      const result = findMatches(index.text, query, FIND_MATCH_LIMIT);
      const nextRanges = result.matches.map(match => toRange(index, match));
      setRanges(nextRanges);
      setTruncated(result.truncated);
      setActiveIndex(previous =>
        resetActive ? 0 : Math.max(0, Math.min(previous, nextRanges.length - 1)),
      );
      if (resetActive && nextRanges[0]) scrollRangeIntoView(nextRanges[0], root);
    },
    [rootRef, query],
  );

  // Search again when the bar opens or the query changes, and jump to the first match.
  useEffect(() => {
    if (!isOpen) {
      setRanges([]);
      return;
    }
    search(true);
  }, [isOpen, search]);

  // Keep matches in sync with the panel content: lists render progressively, filters change.
  useEffect(() => {
    const root = rootRef.current;
    if (!isOpen || !query || !root || typeof MutationObserver === 'undefined') return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(records => {
      if (records.every(record => isInsideFindBar(record.target))) return;
      clearTimeout(timer);
      timer = setTimeout(() => search(false), FIND_REFRESH_DELAY_MS);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [isOpen, query, rootRef, search]);

  // Paint matches. Highlights don't touch the DOM, so scrolling happens where the match is chosen.
  useEffect(() => {
    const active = ranges[activeIndex];
    const registry = getHighlightRegistry();
    if (registry && ranges.length > 0) {
      registry.set(
        FIND_HIGHLIGHT.match,
        new Highlight(...ranges.filter((_, index) => index !== activeIndex)),
      );
      if (active) registry.set(FIND_HIGHLIGHT.active, new Highlight(active));
    }

    return () => {
      registry?.delete(FIND_HIGHLIGHT.match);
      registry?.delete(FIND_HIGHLIGHT.active);
    };
  }, [ranges, activeIndex]);

  // Focus the input and select the query, like the browser find bar.
  useEffect(() => {
    if (focusRequest === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  const open = useCallback(() => {
    const root = rootRef.current;
    if (!isOpen && root) restoreFocusRef.current = getFocusedElement(root);
    setIsOpen(true);
    setFocusRequest(request => request + 1);
  }, [isOpen, rootRef]);

  const close = useCallback(() => {
    setIsOpen(false);
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (target?.isConnected) target.focus();
    else rootRef.current?.focus();
  }, [rootRef]);

  /**
   * Moves to the next or previous match and always scrolls it into view, even when the index
   * does not change (a single match the user has scrolled away from).
   */
  const step = useCallback(
    (direction: 1 | -1) => {
      if (ranges.length === 0) return;
      const nextIndex = (activeIndex + direction + ranges.length) % ranges.length;
      setActiveIndex(nextIndex);
      const root = rootRef.current;
      if (root) scrollRangeIntoView(ranges[nextIndex], root);
    },
    [activeIndex, ranges, rootRef],
  );
  const next = useCallback(() => step(1), [step]);
  const previous = useCallback(() => step(-1), [step]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const action = getFindKeyAction(event.nativeEvent, isMacPlatform());
      if (!action) return;
      // Cmd+G and F3 belong to the browser find bar while ours is closed.
      if (action !== 'open' && !isOpen) return;

      event.preventDefault();
      event.stopPropagation();
      if (action === 'open') open();
      else if (action === 'next') next();
      else previous();
    },
    [isOpen, open, next, previous],
  );

  const findBarProps: PanelFindBarProps = {
    inputRef,
    query,
    onQueryChange: setQuery,
    activeIndex,
    matchCount: ranges.length,
    truncated,
    onNext: next,
    onPrevious: previous,
    onClose: close,
  };

  return { isOpen, handleKeyDown, findBarProps };
};
