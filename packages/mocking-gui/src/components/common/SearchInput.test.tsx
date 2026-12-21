// @vitest-environment jsdom
import { act, useRef, useState } from 'react';

import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import SearchInput from './SearchInput';
import { FIND_EXCLUDE_PROPS, FIND_HIGHLIGHT } from '../../constants/find';

const ControlledSearchInput = ({ initialValue }: { initialValue: string }) => {
  const [value, setValue] = useState(initialValue);
  return <SearchInput value={value} onChange={setValue} aria-label="Search" />;
};

describe('SearchInput clear button', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (initialValue: string) => {
    act(() => {
      root.render(<ControlledSearchInput initialValue={initialValue} />);
    });
  };

  const getInput = () => container.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  const getClearButton = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');

  const typeValue = (value: string) => {
    const input = getInput();
    if (!input) throw new Error('Search input is not rendered');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setValue?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('S1: should not show the clear button while the input is empty', () => {
    render('');

    expect(getClearButton()).toBeNull();
  });

  it('S2: should show the clear button once something is typed', () => {
    render('');

    typeValue('users');

    const button = getClearButton();
    expect(button).not.toBeNull();
    expect(button?.type).toBe('button');
  });

  it('S3: should empty the input, hide the button and keep focus in the input when clicked', () => {
    render('users');

    act(() => {
      getClearButton()?.click();
    });

    expect(getInput()?.value).toBe('');
    expect(getClearButton()).toBeNull();
    expect(document.activeElement).toBe(getInput());
  });
});

/** jsdom has no CSS Custom Highlight API. This stands in for `CSS.highlights` and `Highlight`. */
class FakeHighlight {
  readonly ranges: AbstractRange[];
  constructor(...ranges: AbstractRange[]) {
    this.ranges = ranges;
  }
}

const ITEMS = ['GET /v1/reports/export.csv', 'GET /v1/reports/feed.xml', 'POST /v1/users'];

const SearchableList = ({ initialValue }: { initialValue: string }) => {
  const [value, setValue] = useState(initialValue);
  const listRef = useRef<HTMLUListElement>(null);
  // Trims the keyword like the real list filters do.
  const keyword = value.trim().toLowerCase();
  const visible = ITEMS.filter(item => item.toLowerCase().includes(keyword));
  return (
    <div>
      <SearchInput value={value} onChange={setValue} aria-label="Search" findScopeRef={listRef} />
      <ul ref={listRef}>
        {visible.map(item => (
          <li key={item}>{item}</li>
        ))}
        {visible.length === 0 && <li {...FIND_EXCLUDE_PROPS}>No items match "{value}".</li>}
      </ul>
    </div>
  );
};

describe('SearchInput find controls', () => {
  let container: HTMLDivElement;
  let root: Root;
  const highlights = new Map<string, FakeHighlight>();

  const highlightedTexts = (name: string) =>
    (highlights.get(name)?.ranges ?? []).map(range => (range as Range).toString());

  const getInput = () => container.querySelector<HTMLInputElement>('input[aria-label="Search"]')!;
  const getCount = () => container.querySelector('[data-testid="search-match-count"]')?.textContent;

  const typeValue = (value: string) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setValue?.call(getInput(), value);
      getInput().dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => {
      getInput().dispatchEvent(event);
    });
    return event;
  };

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<SearchableList initialValue="" />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    highlights.clear();
    vi.unstubAllGlobals();
  });

  it('highlights the query in the list it filters, not in the input, and shows the count', () => {
    typeValue('reports');

    expect(getCount()).toBe('1/2');
    expect(highlightedTexts(FIND_HIGHLIGHT.active)).toEqual(['reports']);
    expect(highlightedTexts(FIND_HIGHLIGHT.match)).toEqual(['reports']);
  });

  it('steps with Enter and Shift+Enter, wrapping around', () => {
    typeValue('reports');

    const enter = press({ key: 'Enter' });
    expect(enter.defaultPrevented).toBe(true);
    expect(getCount()).toBe('2/2');

    press({ key: 'Enter' });
    expect(getCount()).toBe('1/2');

    press({ key: 'Enter', shiftKey: true });
    expect(getCount()).toBe('2/2');
  });

  it('leaves Enter to the IME while composing', () => {
    typeValue('reports');
    press({ key: 'Enter', isComposing: true });

    expect(getCount()).toBe('1/2');
  });

  it('clears the query and the highlights on Escape', () => {
    typeValue('reports');
    press({ key: 'Escape' });

    expect(getInput().value).toBe('');
    expect(getCount()).toBeUndefined();
    expect(highlights.size).toBe(0);
  });

  it('keeps focus in the input when a step button is pressed', () => {
    typeValue('reports');
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!;
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => {
      next.dispatchEvent(mouseDown);
      next.click();
    });

    expect(mouseDown.defaultPrevented).toBe(true);
    expect(getCount()).toBe('2/2');
  });

  it('shows no count and disables the step buttons when nothing matches', () => {
    typeValue('zzz');

    expect(getCount()).toBe('');
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!.disabled,
    ).toBe(true);
  });

  it('leaves out the empty-state message that repeats the query', () => {
    typeValue('zzz');

    expect(container.textContent).toContain('No items match "zzz".');
    expect(highlights.size).toBe(0);
  });

  it('trims the query like the list filter, so a trailing space still highlights', () => {
    typeValue('reports ');

    expect(getCount()).toBe('1/2');
    expect(highlightedTexts(FIND_HIGHLIGHT.active)).toEqual(['reports']);
  });
});
