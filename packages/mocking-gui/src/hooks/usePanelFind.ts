import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { FIND_BAR_ATTRIBUTE } from '@constants/find';
import { getFindKeyAction, isMacPlatform } from '@utils/common/keyboard';

import { useFindMatches } from './useFindMatches';

import type { PanelFindContextValue, PanelFindTarget } from '@components/common/panelFindContext';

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

const isFindBar = (element: Element): boolean => element.hasAttribute(FIND_BAR_ATTRIBUTE);

/** The focused element in the tree that holds `root`, which may be a shadow root. */
const getFocusedElement = (root: HTMLElement): HTMLElement | null => {
  const tree = root.getRootNode() as Document | ShadowRoot;
  const focused = tree.activeElement;
  return focused instanceof HTMLElement ? focused : null;
};

/**
 * Browser-style find inside the panel. Cmd+F (macOS) or Ctrl+F focuses the current tab's
 * search input when it has one (see `PanelFindContext`), and otherwise opens a floating
 * find bar that highlights matches in the panel's visible text.
 * Attach `handleKeyDown` to the panel root, which must be focusable (`tabIndex={-1}`),
 * and provide `findContext` through `PanelFindContext`.
 */
export const usePanelFind = (rootRef: RefObject<HTMLElement | null>) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const targetRef = useRef<PanelFindTarget | null>(null);

  const { matchCount, truncated, activeIndex, step } = useFindMatches(rootRef, query, {
    enabled: isOpen,
    isExcluded: isFindBar,
  });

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

  const next = useCallback(() => void step(1), [step]);
  const previous = useCallback(() => void step(-1), [step]);

  const registerTarget = useCallback((target: PanelFindTarget) => {
    targetRef.current = target;
    // A tab with its own search input does not use the floating bar.
    setIsOpen(false);
    return () => {
      if (targetRef.current === target) targetRef.current = null;
    };
  }, []);

  const findContext = useMemo<PanelFindContextValue>(
    () => ({ rootRef, registerTarget }),
    [rootRef, registerTarget],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const action = getFindKeyAction(event.nativeEvent, isMacPlatform());
      if (!action) return;
      const target = targetRef.current;

      if (action === 'open') {
        if (target) target.focus();
        else open();
      } else {
        const direction = action === 'next' ? 1 : -1;
        if (isOpen) step(direction);
        // Cmd+G and F3 belong to the browser find bar when there is nothing of ours to step.
        else if (!target?.step(direction)) return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [isOpen, open, step],
  );

  const findBarProps: PanelFindBarProps = {
    inputRef,
    query,
    onQueryChange: setQuery,
    activeIndex,
    matchCount,
    truncated,
    onNext: next,
    onPrevious: previous,
    onClose: close,
  };

  return { isOpen, handleKeyDown, findBarProps, findContext };
};
