import { createContext, type RefObject } from 'react';

/**
 * A search input that takes over the find shortcuts while it is mounted. Cmd+F / Ctrl+F
 * focuses it instead of opening the floating find bar, and Cmd+G / F3 step its matches.
 */
export type PanelFindTarget = {
  focus: () => void;
  /** Returns false when there are no matches, so the browser keeps the key. */
  step: (direction: 1 | -1) => boolean;
};

export type PanelFindContextValue = {
  /** The panel root: the boundary for scrolling a match into view. */
  rootRef: RefObject<HTMLElement | null>;
  /** Registers the tab's search input. Returns the function that unregisters it. */
  registerTarget: (target: PanelFindTarget) => () => void;
};

export const PanelFindContext = createContext<PanelFindContextValue | null>(null);
