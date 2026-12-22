// @vitest-environment jsdom
import { act } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStorage } from '../test/memoryStorage';

import type { MockingConfig } from '../types/config';
import type { Root } from 'react-dom/client';

/**
 * Session mode of the worker hook.
 * Validates: with `experimental.session`, the hook asks the app's mock server
 * whether the page runs inside a session before it installs any handler. Inside a
 * session it installs forwarding handlers; otherwise the usual ones, unchanged.
 */

const resetHandlers = vi.fn();

vi.mock('../utils/browser/workerManager', () => ({
  default: {
    isStarted: true,
    getWorker: () => ({ resetHandlers }),
    start: vi.fn(async () => undefined),
    reactivate: vi.fn(),
  },
}));

vi.mock('./useSwaggerHandlerSetup', () => {
  const ready = { swaggerHandlers: [], isSwaggerReady: true };
  return { default: () => ready };
});

const forwardMarker = { kind: 'forward' };
const createSessionForwardHandlers = vi.fn(() => [forwardMarker]);
let probeAnswer: Promise<string | null> = Promise.resolve(null);
const probeSession = vi.fn(() => probeAnswer);

vi.mock('../utils/browser/sessionForward', () => ({
  createSessionForwardHandlers: (...args: unknown[]) =>
    (createSessionForwardHandlers as (...a: unknown[]) => unknown)(...args),
  probeSession: (...args: unknown[]) => (probeSession as (...a: unknown[]) => unknown)(...args),
}));

const mocks: MockingConfig['mocks'] = [
  {
    name: 'Get Users',
    url: '/api/users',
    method: 'get',
    responseVariants: [{ name: 'Success', status: 200, body: [] }],
  },
];

let root: Root | null = null;
let ready: boolean[] = [];
let sessionIds: (string | null)[] = [];

const mount = async (config: MockingConfig) => {
  vi.resetModules();
  const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
  ready = [];
  sessionIds = [];
  const Boundary = () => {
    const state = useSetupMockingGUIWorker(config);
    ready.push(state.isReady);
    sessionIds.push(state.sessionId);
    return null;
  };
  root = createRoot(document.createElement('div'));
  await act(async () => {
    root?.render(<Boundary />);
  });
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    value: createMemoryStorage(),
  });
  resetHandlers.mockClear();
  createSessionForwardHandlers.mockClear();
  probeSession.mockClear();
  probeAnswer = Promise.resolve(null);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
});

describe('useSetupMockingGUIWorker — session mode', () => {
  it('does not ask for a session when the option is not set', async () => {
    await mount({ mocks });

    expect(probeSession).not.toHaveBeenCalled();
    expect(createSessionForwardHandlers).not.toHaveBeenCalled();
    expect(resetHandlers).toHaveBeenCalled();
    expect(ready.at(-1)).toBe(true);
  });

  it('installs forwarding handlers when the page runs inside a session', async () => {
    probeAnswer = Promise.resolve('abc123');

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(probeSession).toHaveBeenCalledWith('/mogu');
    expect(createSessionForwardHandlers).toHaveBeenCalled();
    expect(createSessionForwardHandlers.mock.calls.at(-1)?.[1]).toBe('/mogu');
    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
    expect(ready.at(-1)).toBe(true);
    expect(sessionIds.at(-1)).toBe('abc123');
  });

  it('installs the usual handlers when the page has no session', async () => {
    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(probeSession).toHaveBeenCalledTimes(1);
    expect(createSessionForwardHandlers).not.toHaveBeenCalled();
    expect(resetHandlers).toHaveBeenCalled();
    expect(resetHandlers.mock.calls.at(-1)).not.toContain(forwardMarker);
    expect(ready.at(-1)).toBe(true);
    expect(sessionIds.at(-1)).toBeNull();
  });

  it('installs nothing and stays not ready until the session answer is known', async () => {
    let answer: (id: string | null) => void = () => {};
    probeAnswer = new Promise(resolve => {
      answer = resolve;
    });

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(resetHandlers).not.toHaveBeenCalled();
    expect(ready.at(-1)).toBe(false);

    await act(async () => {
      answer('abc123');
    });

    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
    expect(ready.at(-1)).toBe(true);
  });

  it('holds off the tab handlers when the endpoint is set after mount, until it answers', async () => {
    const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
    const Boundary = ({ config }: { config: MockingConfig }) => {
      const state = useSetupMockingGUIWorker(config);
      ready.push(state.isReady);
      sessionIds.push(state.sessionId);
      return null;
    };
    root = createRoot(document.createElement('div'));
    await act(async () => {
      root?.render(<Boundary config={{ mocks }} />);
    });
    expect(probeSession).not.toHaveBeenCalled();
    const installedBefore = resetHandlers.mock.calls.length;
    expect(installedBefore).toBeGreaterThan(0);

    let answer: (id: string | null) => void = () => {};
    probeAnswer = new Promise(resolve => {
      answer = resolve;
    });
    const withSession = { mocks, experimental: { session: { endpoint: '/mogu' } } };
    await act(async () => {
      root?.render(<Boundary config={withSession} />);
    });

    // Asked, and nothing installed from the tab's state while the answer is pending.
    expect(probeSession).toHaveBeenCalledWith('/mogu');
    expect(resetHandlers.mock.calls.length).toBe(installedBefore);

    await act(async () => {
      answer('abc123');
    });

    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
    expect(sessionIds.at(-1)).toBe('abc123');
  });

  it('keeps on-demand handlers after the forwarding handlers', async () => {
    probeAnswer = Promise.resolve('abc123');
    const onDemand = { kind: 'on-demand' } as unknown as NonNullable<
      MockingConfig['onDemandHandlers']
    >[number];

    await mount({
      mocks,
      onDemandHandlers: [onDemand],
      experimental: { session: { endpoint: '/mogu' } },
    });

    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker, onDemand]);
  });
});
