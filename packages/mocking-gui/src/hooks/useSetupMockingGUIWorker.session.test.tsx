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

/** Whether the Swagger handlers are ready; a test turns it off to hold the handler setup back. */
const swaggerState = vi.hoisted(() => ({
  ready: { swaggerHandlers: [], isSwaggerReady: true },
  pending: { swaggerHandlers: [], isSwaggerReady: false },
  isReady: true,
}));

vi.mock('./useSwaggerHandlerSetup', () => ({
  default: () => (swaggerState.isReady ? swaggerState.ready : swaggerState.pending),
}));

const forwardMarker = { kind: 'forward' };
const createSessionForwardHandlers = vi.fn(() => [forwardMarker]);
type Probe = { id: string | null; known: boolean; mounted: boolean };
const noSession: Probe = { id: null, known: false, mounted: true };
const inSession: Probe = { id: 'abc123', known: true, mounted: true };
let probeAnswer: Promise<Probe> = Promise.resolve(noSession);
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
    value: createMemoryStorage().storage,
  });
  document.cookie.split('; ').forEach(pair => {
    const name = pair.split('=')[0];
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
  tabFetch.mockClear();
  vi.stubGlobal('fetch', tabFetch);
  tabBeacon.mockClear();
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: tabBeacon });
  resetHandlers.mockClear();
  createSessionForwardHandlers.mockClear();
  probeSession.mockClear();
  probeAnswer = Promise.resolve(noSession);
  swaggerState.isReady = true;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  vi.unstubAllGlobals();
});

const tabFetch = vi.fn(async (_input: RequestInfo | URL) => new Response(null, { status: 200 }));
const tabBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
const tabSends = () => tabBeacon.mock.calls.filter(([url]) => url.includes('/__mogu/tabs/'));
const hasCookie = (name: string) =>
  document.cookie.split('; ').some(pair => pair.startsWith(`${name}=`));
/** The tab header handler is the only one built from its own class; mock handlers are plain `HttpHandler`s. */
const isTabHeaderHandler = (handler: unknown) =>
  (handler as { constructor?: { name?: string } }).constructor?.name === 'TabHeaderHandler';

describe('useSetupMockingGUIWorker — session mode', () => {
  it('does not ask for a session when the option is not set', async () => {
    await mount({ mocks });

    expect(probeSession).not.toHaveBeenCalled();
    expect(createSessionForwardHandlers).not.toHaveBeenCalled();
    expect(resetHandlers).toHaveBeenCalled();
    expect(ready.at(-1)).toBe(true);
  });

  it('installs forwarding handlers when the page runs inside a session', async () => {
    probeAnswer = Promise.resolve(inSession);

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
    let answer: (probe: Probe) => void = () => {};
    probeAnswer = new Promise(resolve => {
      answer = resolve;
    });

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(resetHandlers).not.toHaveBeenCalled();
    expect(ready.at(-1)).toBe(false);

    await act(async () => {
      answer(inSession);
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

    let answer: (probe: Probe) => void = () => {};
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
      answer(inSession);
    });

    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
    expect(sessionIds.at(-1)).toBe('abc123');
  });

  it('keeps on-demand handlers after the forwarding handlers', async () => {
    probeAnswer = Promise.resolve(inSession);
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

describe('useSetupMockingGUIWorker — tab session (ADR-0018)', () => {
  it('keeps the panel state in a tab session when the page has no agent session', async () => {
    document.cookie = 'mocking_gui_sync=v2~stale; path=/';

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(tabSends()).toHaveLength(1);
    expect(hasCookie('mogu_tab')).toBe(true);
    expect(hasCookie('mocking_gui_sync')).toBe(false);
    expect(isTabHeaderHandler(resetHandlers.mock.calls.at(-1)?.at(-1))).toBe(true);
  });

  it('lets the tab’s own calls to the mock server through the worker, before the first one is sent', async () => {
    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    const withPassthrough = resetHandlers.mock.calls.findIndex(handlers =>
      handlers.some(
        handler => (handler as { info?: { path?: unknown } }).info?.path === '/mogu/__mogu/*',
      ),
    );
    expect(withPassthrough).toBeGreaterThanOrEqual(0);
    // A beacon cannot be marked for the worker, so the handler has to be there first.
    expect(tabBeacon.mock.invocationCallOrder[0]).toBeGreaterThan(
      resetHandlers.mock.invocationCallOrder[withPassthrough],
    );
  });

  it('lets them through before the first one is sent when the endpoint is set after mount, too', async () => {
    const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
    const Boundary = ({ config }: { config: MockingConfig }) => {
      ready.push(useSetupMockingGUIWorker(config).isReady);
      return null;
    };
    root = createRoot(document.createElement('div'));
    await act(async () => {
      root?.render(<Boundary config={{ mocks }} />);
    });
    expect(ready.at(-1)).toBe(true);
    expect(tabBeacon).not.toHaveBeenCalled();

    await act(async () => {
      root?.render(
        <Boundary config={{ mocks, experimental: { session: { endpoint: '/mogu' } } }} />,
      );
    });

    const withPassthrough = resetHandlers.mock.calls.findIndex(handlers =>
      handlers.some(
        handler => (handler as { info?: { path?: unknown } }).info?.path === '/mogu/__mogu/*',
      ),
    );
    expect(withPassthrough).toBeGreaterThanOrEqual(0);
    expect(tabSends()).toHaveLength(1);
    expect(tabBeacon.mock.invocationCallOrder[0]).toBeGreaterThan(
      resetHandlers.mock.invocationCallOrder[withPassthrough],
    );
  });

  it('does not start a tab session inside an agent session', async () => {
    probeAnswer = Promise.resolve(inSession);

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(tabSends()).toHaveLength(0);
    expect(hasCookie('mogu_tab')).toBe(false);
    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
  });

  it('stays on the sync cookie when the mock server is not mounted', async () => {
    probeAnswer = Promise.resolve({ id: null, known: false, mounted: false });

    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });

    expect(tabSends()).toHaveLength(0);
    expect(hasCookie('mogu_tab')).toBe(false);
    expect(resetHandlers.mock.calls.at(-1)?.some(isTabHeaderHandler)).toBe(false);
    expect(ready.at(-1)).toBe(true);
  });

  it('removes a tab cookie left behind when the page runs on the sync cookie', async () => {
    // The server reads `mogu_tab` before `mocking_gui_sync`: a leftover one would
    // keep the server render on a copy this page no longer updates.
    const leftover = 'mogu_tab=22222222-2222-4222-8222-222222222222.4; path=/';

    document.cookie = leftover;
    probeAnswer = Promise.resolve({ id: null, known: false, mounted: false });
    await mount({ mocks, experimental: { session: { endpoint: '/mogu' } } });
    expect(hasCookie('mogu_tab')).toBe(false);

    await act(async () => root?.unmount());
    document.cookie = leftover;
    await mount({ mocks });
    expect(hasCookie('mogu_tab')).toBe(false);
  });

  it('leaves a page without an endpoint on the sync cookie', async () => {
    await mount({ mocks });

    expect(tabFetch).not.toHaveBeenCalled();
    expect(tabBeacon).not.toHaveBeenCalled();
    expect(hasCookie('mogu_tab')).toBe(false);
    expect(resetHandlers.mock.calls.at(-1)?.some(isTabHeaderHandler)).toBe(false);
  });
});

describe('useSetupMockingGUIWorker — session edge cases', () => {
  const renderWith = async () => {
    vi.resetModules();
    const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
    const { useHandlerStore } = await import('../store/useHandlerStore');
    const Boundary = ({ config }: { config: MockingConfig }) => {
      const state = useSetupMockingGUIWorker(config);
      ready.push(state.isReady);
      return null;
    };
    root = createRoot(document.createElement('div'));
    const render = (config: MockingConfig) =>
      act(async () => {
        root?.render(<Boundary config={config} />);
      });
    return { render, useHandlerStore };
  };

  it('asks the mock server mounted at the root when the endpoint is the empty string', async () => {
    await mount({ mocks, experimental: { session: { endpoint: '' } } });

    expect(probeSession).toHaveBeenCalledWith('/');
    expect(tabSends()[0]?.[0]).toMatch(/^http:\/\/localhost:3000\/__mogu\/tabs\//);
  });

  it('reads `mogu` as `/mogu`', async () => {
    await mount({ mocks, experimental: { session: { endpoint: 'mogu' } } });

    expect(probeSession).toHaveBeenCalledWith('/mogu');
  });

  it('writes the sync cookie again as soon as the endpoint is taken away, not on the next change', async () => {
    const { render, useHandlerStore } = await renderWith();
    await render({ mocks, experimental: { session: { endpoint: '/mogu' } } });
    await act(async () => {
      useHandlerStore.getState().updateHandlerConfigs('get./api/users', {
        active: true,
        type: 'Manual',
        variant: 'Success',
      });
    });
    expect(hasCookie('mogu_tab')).toBe(true);
    expect(hasCookie('mocking_gui_sync')).toBe(false);
    const active = Object.values(useHandlerStore.getState().handlerConfigs).some(c => c.active);
    expect(active).toBe(true);

    await render({ mocks });

    expect(hasCookie('mogu_tab')).toBe(false);
    expect(hasCookie('mocking_gui_sync')).toBe(true);
  });

  it('tells a session the server does not know from one it knows', async () => {
    vi.resetModules();
    const { default: useSetupMockingGUIWorker } = await import('./useSetupMockingGUIWorker');
    const known: boolean[] = [];
    const Boundary = ({ config }: { config: MockingConfig }) => {
      known.push(useSetupMockingGUIWorker(config).sessionKnown);
      return null;
    };
    root = createRoot(document.createElement('div'));
    const config = { mocks, experimental: { session: { endpoint: '/mogu' } } };

    probeAnswer = Promise.resolve({ id: 'gone', known: false, mounted: true });
    await act(async () => {
      root?.render(<Boundary config={config} />);
    });

    expect(known.at(-1)).toBe(false);
    expect(resetHandlers.mock.calls.at(-1)).toEqual([forwardMarker]);
  });

  it('writes the sync cookie while the next endpoint has not answered yet: no render is left without a state', async () => {
    const { render, useHandlerStore } = await renderWith();
    await render({ mocks, experimental: { session: { endpoint: '/mogu' } } });
    await act(async () => {
      useHandlerStore.getState().updateHandlerConfigs('get./api/users', {
        active: true,
        type: 'Manual',
        variant: 'Success',
      });
    });
    expect(hasCookie('mocking_gui_sync')).toBe(false);

    probeAnswer = new Promise(() => {});
    await render({ mocks, experimental: { session: { endpoint: '/other' } } });

    // The tab cookie of the old endpoint is gone; until the new one answers the
    // server has only the sync cookie to render from.
    expect(hasCookie('mogu_tab')).toBe(false);
    expect(hasCookie('mocking_gui_sync')).toBe(true);
  });

  it('does not write the sync cookie from a state the handlers were not set up for yet', async () => {
    swaggerState.isReady = false;
    const { render, useHandlerStore } = await renderWith();
    // What a reload finds in the store before the setup ran: the persisted state only.
    useHandlerStore.setState({
      handlers: [{ ...mocks![0] }] as never,
      handlerConfigs: {
        'get./api/users': { active: true, type: 'Manual', variant: 'Success' },
      } as never,
    });
    await render({ mocks, experimental: { session: { endpoint: '/mogu' } } });
    // The tab session has not started (it waits for the handlers), so nothing
    // removed the cookie; take it away to see whether leaving writes one.
    document.cookie
      .split('; ')
      .map(pair => pair.split('=')[0])
      .filter(name => name.startsWith('mocking_gui_sync'))
      .forEach(name => {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
      });

    await render({ mocks });

    expect(hasCookie('mocking_gui_sync')).toBe(false);
  });

  it('does not install the handlers again when the page renders again with the same config', async () => {
    const { render } = await renderWith();
    // No `onDemandHandlers`: its default must not be a new array on every render.
    await render({ mocks });
    const installed = resetHandlers.mock.calls.length;

    for (let index = 0; index < 5; index += 1) await render({ mocks });

    expect(resetHandlers.mock.calls.length).toBe(installed);
  });
});
