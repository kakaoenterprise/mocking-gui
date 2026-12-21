// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import MockingGUIPanel from './MockingGUIPanel';

describe('MockingGUIPanel find shortcut', () => {
  let container: HTMLDivElement;
  let root: Root;

  const getFindInput = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Find in panel"]');

  const pressCtrlF = (target: Element) => {
    const event = new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  };

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<MockingGUIPanel onClosePanel={() => {}} />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('lets the panel itself take focus, so a click on blank space keeps the shortcut working', () => {
    const panel = container.firstElementChild as HTMLElement;
    // A div without the attribute also reports tabIndex -1, so check the attribute itself.
    expect(panel.getAttribute('tabindex')).toBe('-1');
  });

  const getApiSearchInput = () =>
    container.querySelector<HTMLInputElement>(
      'input[placeholder="Search APIs by method, name or url"]',
    );

  const switchTab = (name: string) => {
    const trigger = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      tab => tab.textContent === name,
    );
    if (!trigger) throw new Error(`No tab named ${name}`);
    act(() => {
      trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
  };

  it('focuses the API search input on Ctrl+F in the API tab, instead of the floating bar', () => {
    const panel = container.firstElementChild as HTMLElement;
    const event = pressCtrlF(panel);

    expect(event.defaultPrevented).toBe(true);
    expect(getFindInput()).toBeNull();
    expect(document.activeElement).toBe(getApiSearchInput());
  });

  it('opens the floating find bar on Ctrl+F in a tab without a search input', () => {
    switchTab('Setting');
    const panel = container.firstElementChild as HTMLElement;
    const event = pressCtrlF(panel);

    expect(event.defaultPrevented).toBe(true);
    expect(getFindInput()).not.toBeNull();
  });

  it('closes the floating find bar when a tab with a search input is shown', () => {
    switchTab('Setting');
    pressCtrlF(container.firstElementChild as HTMLElement);
    expect(getFindInput()).not.toBeNull();

    switchTab('API');

    expect(getFindInput()).toBeNull();
  });

  it('leaves Ctrl+F alone outside the panel', () => {
    const event = pressCtrlF(document.body);

    expect(event.defaultPrevented).toBe(false);
    expect(getFindInput()).toBeNull();
  });
});
