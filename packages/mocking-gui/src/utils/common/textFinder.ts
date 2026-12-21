/**
 * Text search over rendered DOM, used by the panel find bar.
 * The DOM is never modified: matches are returned as `Range`s for the CSS Custom Highlight API.
 */

export type TextIndex = {
  /** Visible text of the root. Text in different blocks is joined with `\n`. */
  text: string;
  nodes: Text[];
  /** Offset of each node's first character in `text`. Sorted ascending. */
  starts: number[];
};

export type TextMatch = { start: number; end: number };

export type FindResult = { matches: TextMatch[]; truncated: boolean };

type BuildTextIndexOptions = {
  /** Subtrees to leave out, such as the find bar itself. */
  isExcluded?: (element: Element) => boolean;
};

const BLOCK_SEPARATOR = '\n';

/** Elements whose text is not page text, or lives in a form control the Highlight API can't paint. */
const SKIPPED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'INPUT',
  'SELECT',
]);

const INLINE_DISPLAYS = new Set(['inline', 'contents']);

/**
 * Collects the visible text under `root`, the way the browser find bar sees it:
 * text split across inline elements is joined, text in different blocks is not.
 */
export const buildTextIndex = (root: Element, options: BuildTextIndexOptions = {}): TextIndex => {
  const { isExcluded } = options;
  const view = root.ownerDocument.defaultView;
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const getStyle = (element: Element): CSSStyleDeclaration | null => {
    if (!view) return null;
    let style = styleCache.get(element);
    if (!style) {
      style = view.getComputedStyle(element);
      styleCache.set(element, style);
    }
    return style;
  };

  /** Nearest ancestor that is not inline. Text in different blocks never forms one match. */
  const getBlock = (element: Element): Element => {
    let current: Element = element;
    while (current !== root && current.parentElement) {
      const display = getStyle(current)?.display ?? 'inline';
      if (!INLINE_DISPLAYS.has(display)) return current;
      current = current.parentElement;
    }
    return root;
  };

  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: node => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const element = node as Element;
          if (SKIPPED_TAGS.has(element.tagName)) return NodeFilter.FILTER_REJECT;
          if (isExcluded?.(element)) return NodeFilter.FILTER_REJECT;
          if (getStyle(element)?.display === 'none') return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_SKIP;
        }
        if (!node.nodeValue) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        const visibility = parent ? getStyle(parent)?.visibility : undefined;
        if (visibility === 'hidden' || visibility === 'collapse') return NodeFilter.FILTER_SKIP;
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  let previousBlock: Element | null = null;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    const block = textNode.parentElement ? getBlock(textNode.parentElement) : root;
    if (previousBlock && block !== previousBlock) text += BLOCK_SEPARATOR;
    previousBlock = block;

    nodes.push(textNode);
    starts.push(text.length);
    text += textNode.data;
  }

  return { text, nodes, starts };
};

/**
 * Lowercases one character at a time, keeping characters whose lowercase form has a
 * different length (such as `İ`). This keeps offsets into the folded text valid for the original.
 */
const foldCase = (value: string): string => {
  let folded = '';
  for (const char of value) {
    const lower = char.toLowerCase();
    folded += lower.length === char.length ? lower : char;
  }
  return folded;
};

/** Case-insensitive, non-overlapping matches of `query` in `text`, at most `limit` of them. */
export const findMatches = (text: string, query: string, limit: number): FindResult => {
  if (!query) return { matches: [], truncated: false };

  const haystack = foldCase(text);
  const needle = foldCase(query);
  const matches: TextMatch[] = [];

  let from = haystack.indexOf(needle);
  while (from !== -1) {
    if (matches.length === limit) return { matches, truncated: true };
    matches.push({ start: from, end: from + needle.length });
    from = haystack.indexOf(needle, from + needle.length);
  }
  return { matches, truncated: false };
};

/** Index of the node that holds the character at `offset`. */
const findNodeIndex = (starts: number[], offset: number): number => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
};

/** Converts a match in `index.text` to a `Range` over the original text nodes. */
export const toRange = (index: TextIndex, match: TextMatch): Range => {
  const startNode = findNodeIndex(index.starts, match.start);
  const endNode = findNodeIndex(index.starts, match.end - 1);
  const range = index.nodes[startNode].ownerDocument.createRange();
  range.setStart(index.nodes[startNode], match.start - index.starts[startNode]);
  range.setEnd(index.nodes[endNode], match.end - index.starts[endNode]);
  return range;
};
