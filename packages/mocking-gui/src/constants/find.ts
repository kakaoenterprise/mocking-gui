/** Names registered in `CSS.highlights`. Styled by `::highlight()` rules in `styles/index.css`. */
export const FIND_HIGHLIGHT = {
  match: 'mocking-gui-find-match',
  active: 'mocking-gui-find-active',
} as const;

/** Marks the find bar so its own text is left out of the search. */
export const FIND_BAR_ATTRIBUTE = 'data-mocking-gui-find-bar';

/** Matches past this count are not highlighted, and the count shows `1000+`. */
export const FIND_MATCH_LIMIT = 1000;

/** Delay before matches are recomputed after the panel content changes. */
export const FIND_REFRESH_DELAY_MS = 100;
