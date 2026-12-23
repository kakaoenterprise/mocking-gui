// @vitest-environment jsdom
import { act } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import MockingGUIPanel from './MockingGUIPanel';
import { useHandlerStore } from '../store/useHandlerStore';
import { createMemoryStorage } from '../test/memoryStorage';

import type { Root } from 'react-dom/client';

/**
 * Panel inside a mock session.
 * Validates: a page that runs inside a session is answered by the session, not by
 * the tab's handler state, so the panel names the session and locks the tabs that
 * edit that state; outside a session nothing changes.
 */

let root: Root | null = null;
let container: HTMLDivElement;

const render = async (sessionId?: string | null, sessionKnown?: boolean) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <MockingGUIPanel
        onClosePanel={() => undefined}
        sessionId={sessionId}
        sessionKnown={sessionKnown}
      />,
    );
  });
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    value: createMemoryStorage().storage,
  });
  useHandlerStore.setState({
    handlers: [
      {
        name: 'Get Users',
        url: '/api/users',
        method: 'get',
        responseVariants: [{ name: 'Success', status: 200, body: [] }],
      },
    ],
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
});

describe('MockingGUIPanel inside a session', () => {
  it('names the session and locks the handler controls', async () => {
    await render('a1b2c3d4e5f6');

    expect(container.querySelector('[role="status"]')?.textContent).toContain('a1b2c3d4e5f6');
    const lock = container.querySelector<HTMLFieldSetElement>('fieldset[data-session-locked]');
    expect(lock?.disabled).toBe(true);
    const controls = lock?.querySelectorAll('button, input, select, textarea') ?? [];
    expect(controls.length).toBeGreaterThan(0);
    controls.forEach(control => expect(control.matches(':disabled')).toBe(true));
  });

  it('locks the selects themselves: their list opens on pointer down, which a disabled fieldset does not stop', async () => {
    await render('a1b2c3d4e5f6');

    const selects = container.querySelectorAll('fieldset[data-session-locked] [role="combobox"]');
    expect(selects.length).toBeGreaterThan(0);
    selects.forEach(select => expect(select.hasAttribute('data-disabled')).toBe(true));
  });

  it('leaves the selects open to use outside a session', async () => {
    await render(null);

    const selects = container.querySelectorAll('fieldset [role="combobox"]');
    expect(selects.length).toBeGreaterThan(0);
    selects.forEach(select => expect(select.hasAttribute('data-disabled')).toBe(false));
  });

  it('says so when the server does not know the session, and how to leave it', async () => {
    await render('a1b2c3d4e5f6', false);

    const notice = container.querySelector('[role="status"]')?.textContent ?? '';
    expect(notice).toContain('a1b2c3d4e5f6');
    expect(notice).toContain('does not know');
    expect(notice).toContain('unknown_session');
    expect(notice).toContain('mogu_session');
    expect(notice).toContain('reload');
    expect(notice).not.toContain('come from that session');
    // Still locked: the tab's own state answers nothing here either.
    expect(container.querySelector('fieldset[data-session-locked]')).not.toBeNull();
  });

  it('leaves the panel editable outside a session', async () => {
    await render(null);

    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('fieldset[data-session-locked]')).toBeNull();
    const controls = container.querySelectorAll('fieldset button, fieldset input');
    expect(controls.length).toBeGreaterThan(0);
    controls.forEach(control => expect(control.matches(':disabled')).toBe(false));
  });
});
