// @vitest-environment jsdom
import { act, StrictMode } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStorage } from '../test/memoryStorage';

/**
 * Session identity start-up tests (ADR-0015)
 * Validates: importing the store or the hook opens no BroadcastChannel; the
 * boundary's mount starts the identity exactly once, StrictMode's double
 * effect pass and remounts included (AC18)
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
  // One object for every render, as the real hook memoizes its handler list.
  const ready = { swaggerHandlers: [], isSwaggerReady: true };
  return { default: () => ready };
});

const SESSION_ID_KEY = 'MOCKING_GUI_SESSION_ID';
const SESSION_CHANNEL = 'mocking-gui:session';

let constructed: string[];
/**
 * Channels this library opened. MSW opens its own
 * (`msw:websocket-client-manager`) when its module is evaluated — and `unref`s
 * it in Node — so it is not counted here.
 */
const sessionChannels = () => constructed.filter(name => name === SESSION_CHANNEL);
const originalSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage');

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  constructed = [];
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
      constructor(name: string) {
        constructed.push(name);
      }
      postMessage() {}
      close() {}
    },
  );
});

afterEach(() => {
  if (originalSession) Object.defineProperty(window, 'sessionStorage', originalSession);
  vi.unstubAllGlobals();
});

describe('useSetupMockingGUIWorker session identity', () => {
  it('opens no channel at import and one on the first StrictMode mount (AC18)', async () => {
    const session = createMemoryStorage();
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => session.storage,
    });
    vi.resetModules();

    await import('../store/useHandlerStore');
    const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
    expect(sessionChannels()).toEqual([]);

    const Boundary = () => {
      useSetupMockingGUIWorker({ mocks: [] });
      return null;
    };
    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <StrictMode>
          <Boundary />
        </StrictMode>,
      );
    });
    const id = session.storage.getItem(SESSION_ID_KEY);

    expect(sessionChannels()).toHaveLength(1);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // Unmount and mount again: the ID belongs to the document, not the component.
    await act(async () => root.unmount());
    const remount = createRoot(container);
    await act(async () => {
      remount.render(<Boundary />);
    });
    await act(async () => remount.unmount());

    expect(sessionChannels()).toHaveLength(1);
    expect(session.storage.getItem(SESSION_ID_KEY)).toBe(id);
  });
});
