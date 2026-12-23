// @vitest-environment jsdom
import { act } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './Select';
import { SessionLockContext } from '../common/sessionLockContext';

import type { Root } from 'react-dom/client';

/**
 * The panel's select, a wrapper around the Radix one.
 * Validates: it passes the value and the choice through, and is locked by the
 * session lock: its list opens on `pointerdown`, which a disabled `fieldset`
 * does not stop.
 */

let root: Root | null = null;
let container: HTMLDivElement;
const chosen = vi.fn();

const render = async ({ locked = false, disabled }: { locked?: boolean; disabled?: boolean }) => {
  await act(async () => {
    root?.render(
      <SessionLockContext.Provider value={locked}>
        <Select value="b" onValueChange={chosen} disabled={disabled}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Alpha</SelectItem>
            <SelectItem value="b">Beta</SelectItem>
          </SelectContent>
        </Select>
      </SessionLockContext.Provider>,
    );
  });
};

const trigger = () => container.querySelector('[role="combobox"]') as HTMLElement;
const listbox = () => document.querySelector('[role="listbox"]');
const pointer = (type: string) =>
  new window.PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: 'mouse',
  } as PointerEventInit);
const press = async (element: Element) =>
  act(async () => {
    element.dispatchEvent(pointer('pointerdown'));
  });

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom lacks these; the Radix select calls them.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  if (!('PointerEvent' in window)) {
    (window as unknown as { PointerEvent: unknown }).PointerEvent = class extends MouseEvent {
      pointerType: string;
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? 'mouse';
        this.pointerId = init.pointerId ?? 1;
      }
    };
  }
});

beforeEach(() => {
  chosen.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
});

describe('Select', () => {
  it('shows the value it is given', async () => {
    await render({});

    expect(trigger().textContent).toContain('Beta');
  });

  it('opens on pointer down and reports the option that is chosen', async () => {
    await render({});

    await press(trigger());
    const option = [...document.querySelectorAll('[role="option"]')].find(
      element => element.textContent === 'Alpha',
    ) as HTMLElement;
    await act(async () => {
      option.dispatchEvent(pointer('pointermove'));
      option.dispatchEvent(pointer('pointerup'));
      option.focus();
      option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(chosen).toHaveBeenCalledWith('a');
  });

  it('does not open inside the session lock', async () => {
    await render({ locked: true });

    await press(trigger());

    expect(trigger().hasAttribute('data-disabled')).toBe(true);
    expect(listbox()).toBeNull();
  });

  it('stays disabled when its caller disables it, lock or not', async () => {
    await render({ disabled: true });

    await press(trigger());

    expect(trigger().hasAttribute('data-disabled')).toBe(true);
    expect(listbox()).toBeNull();
  });

  it('closes a list that is open when the lock turns on', async () => {
    await render({});
    await press(trigger());
    expect(listbox()).not.toBeNull();

    await render({ locked: true });

    expect(listbox()).toBeNull();
  });
});
