// @vitest-environment jsdom
import { act } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStorage } from '../test/memoryStorage';
import { HandlerType } from '../types/handler';

import type { MockingConfig } from '../types/config';
import type { Root } from 'react-dom/client';

/**
 * SSR sync cookie re-sync tests (PR #52 review)
 * Validates: handler state is per tab but `mocking_gui_sync` is shared by every
 * tab, so a tab that becomes visible again writes its own state back to the
 * cookie; nothing is written while hidden or with `ssrSync: false`
 */

vi.mock('../utils/browser/workerManager', () => ({
  default: {
    isStarted: true,
    getWorker: () => ({ resetHandlers: vi.fn() }),
    start: vi.fn(async () => undefined),
    reactivate: vi.fn(),
  },
}));

vi.mock('./useSwaggerHandlerSetup', () => {
  const ready = { swaggerHandlers: [], isSwaggerReady: true };
  return { default: () => ready };
});

const COOKIE = 'mocking_gui_sync';
const HANDLER_KEY = 'get./api/users';

const readCookie = () =>
  document.cookie
    .split('; ')
    .find(entry => entry.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1) ?? null;

/** What another tab does to the shared cookie when it loads with the defaults. */
const overwriteFromAnotherTab = (value: string | null) => {
  document.cookie =
    value === null
      ? `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
      : `${COOKIE}=${value}; path=/`;
};

const showTab = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

const originalSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
let root: Root | null = null;

const mountWithErrorHandler = async (config: MockingConfig) => {
  vi.resetModules();
  const { useHandlerStore } = await import('../store/useHandlerStore');
  const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');

  const Boundary = () => {
    useSetupMockingGUIWorker(config);
    return null;
  };
  root = createRoot(document.createElement('div'));
  await act(async () => {
    root?.render(<Boundary />);
  });
  await act(async () => {
    useHandlerStore.setState({
      handlerConfigs: {
        [HANDLER_KEY]: { active: true, type: HandlerType.MANUAL, variant: 'Error' },
      },
    });
  });
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  const session = createMemoryStorage();
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    get: () => session.storage,
  });
  overwriteFromAnotherTab(null);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  Reflect.deleteProperty(document, 'visibilityState');
  if (originalSession) Object.defineProperty(window, 'sessionStorage', originalSession);
});

describe('useSetupMockingGUIWorker SSR cookie re-sync', () => {
  it("writes this tab's state back when the tab becomes visible again", async () => {
    await mountWithErrorHandler({ mocks: [] });
    const own = readCookie();
    expect(own).not.toBeNull();

    showTab('hidden');
    overwriteFromAnotherTab(null);
    expect(readCookie()).toBeNull();

    showTab('visible');
    expect(readCookie()).toBe(own);
  });

  it("replaces another tab's value, not only a missing cookie", async () => {
    await mountWithErrorHandler({ mocks: [] });
    const own = readCookie();

    showTab('hidden');
    overwriteFromAnotherTab('v2.other-tab');

    showTab('visible');
    expect(readCookie()).toBe(own);
  });

  it('leaves the cookie alone while the tab stays hidden', async () => {
    await mountWithErrorHandler({ mocks: [] });

    overwriteFromAnotherTab('v2.other-tab');
    showTab('hidden');

    expect(readCookie()).toBe('v2.other-tab');
  });

  it('writes no cookie with ssrSync: false', async () => {
    await mountWithErrorHandler({ mocks: [], ssrSync: false });
    expect(readCookie()).toBeNull();

    showTab('hidden');
    showTab('visible');

    expect(readCookie()).toBeNull();
  });
});
