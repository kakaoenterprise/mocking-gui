// @vitest-environment jsdom
import { act, type ReactNode, useRef } from 'react';

import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PanelFindBar from './PanelFindBar';
import { FIND_HIGHLIGHT, FIND_REFRESH_DELAY_MS } from '../../constants/find';
import { usePanelFind } from '../../hooks/usePanelFind';

/** jsdom has no CSS Custom Highlight API. This stands in for `CSS.highlights` and `Highlight`. */
class FakeHighlight {
  readonly ranges: AbstractRange[];
  constructor(...ranges: AbstractRange[]) {
    this.ranges = ranges;
  }
}

const highlights = new Map<string, FakeHighlight>();

const highlightedTexts = (name: string) =>
  (highlights.get(name)?.ranges ?? []).map(range => (range as Range).toString());

const Panel = ({ children }: { children: ReactNode }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const { isOpen, handleKeyDown, findBarProps } = usePanelFind(panelRef);
  return (
    <div ref={panelRef} tabIndex={-1} onKeyDown={handleKeyDown} data-testid="panel">
      {children}
      {isOpen && <PanelFindBar {...findBarProps} />}
    </div>
  );
};

describe('panel find', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (children: ReactNode) => {
    act(() => {
      root.render(<Panel>{children}</Panel>);
    });
  };

  const getPanel = () => container.querySelector<HTMLDivElement>('[data-testid="panel"]')!;
  const getInput = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Find in panel"]');
  const getCount = () => container.querySelector('[data-testid="find-count"]')?.textContent;

  const press = (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  };

  const openFind = (target: Element = getPanel()) =>
    press(target, { key: 'f', code: 'KeyF', ctrlKey: true });

  const type = (value: string) => {
    const input = getInput();
    if (!input) throw new Error('Find input is not rendered');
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
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    highlights.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens on Ctrl+F, focuses the input and keeps the browser find bar closed', () => {
    render(<p>GET /users</p>);
    const event = openFind();

    expect(event.defaultPrevented).toBe(true);
    expect(getInput()).not.toBeNull();
    expect(document.activeElement).toBe(getInput());
  });

  it('opens even when the panel has no list search input', () => {
    render(<p>Swagger sources</p>);
    openFind();
    expect(getInput()).not.toBeNull();
  });

  it('highlights every match and marks the first one active', () => {
    render(
      <>
        <p>GET /users</p>
        <p>POST /users</p>
        <p>GET /orders</p>
      </>,
    );
    openFind();
    type('users');

    expect(getCount()).toBe('1/2');
    expect(highlightedTexts(FIND_HIGHLIGHT.active)).toEqual(['users']);
    expect(highlightedTexts(FIND_HIGHLIGHT.match)).toEqual(['users']);
  });

  it('shows 0/0 when nothing matches', () => {
    render(<p>GET /users</p>);
    openFind();
    type('missing');
    expect(getCount()).toBe('0/0');
  });

  it('steps through matches with Enter and Shift+Enter, wrapping around', () => {
    render(<p>a-b a-b a-b</p>);
    openFind();
    type('a-b');
    const input = getInput()!;

    press(input, { key: 'Enter' });
    expect(getCount()).toBe('2/3');
    press(input, { key: 'Enter' });
    press(input, { key: 'Enter' });
    expect(getCount()).toBe('1/3');
    press(input, { key: 'Enter', shiftKey: true });
    expect(getCount()).toBe('3/3');
  });

  it('does not move on Enter while the IME is composing', () => {
    render(<p>검색 검색</p>);
    openFind();
    type('검색');
    press(getInput()!, { key: 'Enter', isComposing: true });
    expect(getCount()).toBe('1/2');
  });

  it('steps through matches with Ctrl+G from anywhere in the panel', () => {
    render(<p>x x</p>);
    openFind();
    type('x');
    const event = press(getPanel(), { key: 'g', code: 'KeyG', ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(getCount()).toBe('2/2');
  });

  it('leaves Ctrl+G to the browser while the find bar is closed', () => {
    render(<p>x</p>);
    const event = press(getPanel(), { key: 'g', code: 'KeyG', ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not search its own text', () => {
    render(<p>GET /users</p>);
    openFind();
    type('/');
    // The count label "1/1" also contains a slash.
    expect(getCount()).toBe('1/1');
  });

  it('selects the query again when Ctrl+F is pressed inside the open find bar', () => {
    render(<p>users</p>);
    openFind();
    type('users');
    const input = getInput()!;
    input.setSelectionRange(5, 5);

    openFind(input);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
  });

  it('closes on Escape, clears highlights and gives focus back', () => {
    render(<button type="button">users</button>);
    const button = container.querySelector('button')!;
    button.focus();
    openFind(button);
    type('users');

    press(getInput()!, { key: 'Escape' });

    expect(getInput()).toBeNull();
    expect(highlights.size).toBe(0);
    expect(document.activeElement).toBe(button);
  });

  it('keeps the query when the find bar opens again', () => {
    render(<p>users</p>);
    openFind();
    type('users');
    press(getInput()!, { key: 'Escape' });

    openFind();
    expect(getInput()?.value).toBe('users');
    expect(getCount()).toBe('1/1');
  });

  it('updates the matches when the panel content changes', async () => {
    vi.useFakeTimers();
    render(<p>users</p>);
    openFind();
    type('users');
    expect(getCount()).toBe('1/1');

    render(
      <>
        <p>users</p>
        <p>more users</p>
      </>,
    );
    // MutationObserver callbacks run as microtasks.
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(FIND_REFRESH_DELAY_MS);
    });

    expect(getCount()).toBe('1/2');
  });

  describe('scrolling', () => {
    /**
     * jsdom has no layout. The list is a 200px scroll container at y=100, and every match
     * sits at y=700 until it scrolls, so a match is in view only after the list scrolls.
     */
    const renderScrollableList = (children: ReactNode) => {
      render(<div data-testid="list">{children}</div>);
      const list = container.querySelector<HTMLDivElement>('[data-testid="list"]')!;
      list.style.overflowY = 'auto';
      Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 2000 });
      vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 100, width: 100, height: 200 }),
      );
      return list;
    };

    beforeEach(() => {
      Range.prototype.getBoundingClientRect = function () {
        return DOMRect.fromRect({ x: 0, y: 700, width: 10, height: 20 });
      };
    });

    afterEach(() => {
      delete (Range.prototype as Partial<Range>).getBoundingClientRect;
    });

    it('scrolls to the first match when the query changes', () => {
      const list = renderScrollableList(<p>tenant</p>);
      openFind();
      type('tenant');
      expect(list.scrollTop).toBe(510);
    });

    it('scrolls the only match back into view on Next after the user scrolled away', () => {
      const list = renderScrollableList(<p>tenant</p>);
      openFind();
      type('tenant');
      list.scrollTop = 0;

      act(() => {
        container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]')!.click();
      });

      expect(list.scrollTop).toBe(510);
    });

    it('scrolls the only match back into view on Previous after the user scrolled away', () => {
      const list = renderScrollableList(<p>tenant</p>);
      openFind();
      type('tenant');
      list.scrollTop = 0;

      press(getInput()!, { key: 'Enter', shiftKey: true });

      expect(list.scrollTop).toBe(510);
    });

    it('does not scroll when the panel content refreshes the matches', async () => {
      vi.useFakeTimers();
      const list = renderScrollableList(<p>tenant</p>);
      openFind();
      type('tenant');
      list.scrollTop = 0;

      render(
        <div data-testid="list">
          <p>tenant</p>
          <p>tenant again</p>
        </div>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        vi.advanceTimersByTime(FIND_REFRESH_DELAY_MS);
      });

      expect(getCount()).toBe('1/2');
      expect(list.scrollTop).toBe(0);
    });
  });

  it('still counts matches when the browser has no Highlight API', () => {
    vi.stubGlobal('CSS', {});
    render(<p>users</p>);
    openFind();
    type('users');
    expect(getCount()).toBe('1/1');
  });
});
