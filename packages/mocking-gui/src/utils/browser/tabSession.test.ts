// @vitest-environment jsdom
import { getResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStorage } from '../../test/memoryStorage';

import type { StoredHandlerVariants } from '@mocking-gui-types/handler';

/**
 * Tab session, browser side (ADR-0018).
 * Validates: the tab names itself in the `mogu_tab` cookie before it sends its
 * state, sends the state as a beacon on load, focus, show and change, sends it
 * again before a Next.js request once the last send is old, and tags the app's
 * own Next.js requests with `x-mogu-tab` without matching any other request.
 */

type TabSessionModule = typeof import('./tabSession');

const fetchSpy = vi.fn(
  async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }),
);
const beaconSpy = vi.fn((_url: string, _data?: BodyInit | null) => true);

const loadModules = async () => {
  vi.resetModules();
  const session = await import('./session');
  session.ensureSessionIdentity();
  const tabSession: TabSessionModule = await import('./tabSession');
  return { tabId: session.getSessionId() as string, ...tabSession };
};

const cookieValue = (name: string): string | null =>
  document.cookie
    .split('; ')
    .find(pair => pair.startsWith(`${name}=`))
    ?.slice(name.length + 1) ?? null;

const clearCookies = () => {
  document.cookie.split('; ').forEach(pair => {
    const name = pair.split('=')[0];
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
};

const sentRequests = () => fetchSpy.mock.calls.map(([input]) => input as Request);

const sentBodies = async () =>
  Promise.all(
    beaconSpy.mock.calls.map(
      async ([, data]) =>
        JSON.parse(await (data as Blob).text()) as {
          revision: number;
          configs: Record<string, StoredHandlerVariants>;
        },
    ),
  );

let configs: Record<string, StoredHandlerVariants> = {};
let notify: () => void = () => {};
/** Every session a test started, stopped after it even when it fails half way. */
const started: (() => void)[] = [];
const start = (module: TabSessionModule) => {
  const stop = module.startTabSession({
    endpoint: '/mogu/',
    readConfigs: () => configs,
    subscribe: onChange => {
      notify = onChange;
      return () => {
        notify = () => {};
      };
    },
  });
  started.push(stop);
  return stop;
};

beforeEach(() => {
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    value: createMemoryStorage().storage,
  });
  clearCookies();
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
  beaconSpy.mockReset();
  beaconSpy.mockImplementation(() => true);
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beaconSpy });
  configs = { 'get /a': { active: true, type: null } };
});

afterEach(() => {
  started.splice(0).forEach(stop => stop());
  vi.unstubAllGlobals();
  // Here rather than in a `finally`: a test that times out never reaches its own.
  vi.restoreAllMocks();
  vi.useRealTimers();
  fetchSpy.mockImplementation(async () => new Response(null, { status: 200 }));
});

describe('startTabSession', () => {
  it('names the tab in the cookie and sends its state on start', async () => {
    const module = await loadModules();

    const stop = start(module);

    expect(cookieValue('mogu_tab')).toBe(`${module.tabId}.0`);
    const [[url, data]] = beaconSpy.mock.calls;
    expect(url).toBe(`http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`);
    expect((data as Blob).type).toBe('application/json');
    expect(await sentBodies()).toEqual([{ revision: 0, configs }]);
    expect(fetchSpy).not.toHaveBeenCalled();
    stop();
  });

  it('removes the shared sync cookie: the tab session replaces it', async () => {
    document.cookie = 'mocking_gui_sync=v2~abc; path=/';
    const module = await loadModules();

    const stop = start(module);

    expect(cookieValue('mocking_gui_sync')).toBeNull();
    stop();
  });

  it('counts each change as a new revision, cookie first', async () => {
    const module = await loadModules();
    const stop = start(module);
    const cookieAtSend: (string | null)[] = [];
    beaconSpy.mockImplementation(() => {
      cookieAtSend.push(cookieValue('mogu_tab'));
      return true;
    });

    configs = { 'get /a': { active: false, type: null } };
    notify();
    notify();

    expect((await sentBodies()).map(body => body.revision)).toEqual([0, 1, 2]);
    expect(cookieAtSend).toEqual([`${module.tabId}.1`, `${module.tabId}.2`]);
    expect(module.readTabRevision()).toBe(2);
    stop();
  });

  it('keeps the revision in sessionStorage, so a reload continues it', async () => {
    const module = await loadModules();
    const stop = start(module);
    notify();
    stop();

    expect(window.sessionStorage.getItem('MOCKING_GUI_TAB_REVISION')).toBe('1');
    expect(module.currentTabRef()).toEqual({ id: module.tabId, revision: 1 });
  });

  it('goes on counting when the page clears sessionStorage, so the server does not take the next state for an old one', async () => {
    const module = await loadModules();
    const stop = start(module);
    notify();
    notify();
    notify();

    // The app's own code, a logout for one. The document and its tab ID live on.
    window.sessionStorage.clear();
    notify();

    expect((await sentBodies()).map(body => body.revision)).toEqual([0, 1, 2, 3, 4]);
    expect(cookieValue('mogu_tab')).toBe(`${module.tabId}.4`);
    // Written back, so a reload continues from it.
    expect(window.sessionStorage.getItem('MOCKING_GUI_TAB_REVISION')).toBe('4');
    stop();
  });

  it('writes the revision back after sessionStorage was cleared, so a reload without a change continues it too', async () => {
    const module = await loadModules();
    const stop = start(module);
    notify();
    notify();
    window.sessionStorage.clear();

    window.dispatchEvent(new Event('focus'));

    expect(window.sessionStorage.getItem('MOCKING_GUI_TAB_REVISION')).toBe('2');
    stop();
  });

  it('takes the cookie back on focus and sends the state again, in case the server lost its copy', async () => {
    const module = await loadModules();
    const stop = start(module);
    document.cookie = 'mogu_tab=22222222-2222-4222-8222-222222222222.4; path=/';
    beaconSpy.mockClear();

    window.dispatchEvent(new Event('focus'));

    expect(cookieValue('mogu_tab')).toBe(`${module.tabId}.0`);
    expect(beaconSpy).toHaveBeenCalledTimes(1);
    expect((await sentBodies())[0]).toEqual({ revision: 0, configs });
    stop();
  });

  it('sends the state again when the tab is shown', async () => {
    const module = await loadModules();
    const stop = start(module);
    beaconSpy.mockClear();

    document.dispatchEvent(new Event('visibilitychange'));

    expect(beaconSpy).toHaveBeenCalledTimes(1);
    stop();
  });

  it('falls back to fetch when the beacon is refused, as for a state over its quota', async () => {
    const module = await loadModules();
    beaconSpy.mockImplementation(() => false);

    const stop = start(module);

    const [request] = sentRequests();
    expect(request.method).toBe('POST');
    expect(request.url).toBe(`http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`);
    // Marked so the page's own worker lets it through.
    expect(request.headers.get('accept')).toContain('msw/passthrough');
    expect(await request.json()).toEqual({ revision: 0, configs });
    stop();
  });

  it('stops listening, and removes the cookie only while it names this tab', async () => {
    const module = await loadModules();
    const stop = start(module);
    stop();
    beaconSpy.mockClear();

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(beaconSpy).not.toHaveBeenCalled();
    expect(cookieValue('mogu_tab')).toBeNull();

    const again = start(module);
    document.cookie = 'mogu_tab=22222222-2222-4222-8222-222222222222.4; path=/';
    again();
    expect(cookieValue('mogu_tab')).toBe('22222222-2222-4222-8222-222222222222.4');
  });
});

describe('createMockServerPassthroughHandler', () => {
  it('lets the page’s own calls to the mock server through, so the worker does not report them', async () => {
    const module = await loadModules();
    const handler = module.createMockServerPassthroughHandler('/mogu/');
    const run = (request: Request) => handler.run({ request, requestId: 'test' });

    // A beacon cannot carry the `msw/passthrough` mark, so it needs a handler of its own.
    const beacon = await run(
      new Request('http://localhost:3000/mogu/__mogu/tabs/abc', { method: 'POST', body: '{}' }),
    );
    expect(beacon?.response?.headers.get('x-msw-intention')).toBe('passthrough');
    expect(await run(new Request('http://localhost:3000/mogu/other'))).toBeNull();
    expect(await run(new Request('http://localhost:3000/api/users'))).toBeNull();
  });
});

describe('createTabHeaderHandler', () => {
  const nextRequest = (url: string, headers: Record<string, string>) =>
    new Request(url, { method: 'POST', headers, body: 'a=1' });

  it('adds the tab to the app’s own Next.js requests and keeps the body', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();

    await getResponse([handler], nextRequest('http://localhost:3000/page', { 'next-action': 'x' }));
    await getResponse(
      [handler],
      new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } }),
    );

    const [action, refresh] = sentRequests();
    expect(action.headers.get('x-mogu-tab')).toBe(`${module.tabId}.0`);
    expect(action.headers.get('next-action')).toBe('x');
    expect(await action.text()).toBe('a=1');
    expect(refresh.headers.get('x-mogu-tab')).toBe(`${module.tabId}.0`);
  });

  it('does not match other requests, so the worker still reports them as unhandled', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();
    const run = (request: Request) => handler.run({ request, requestId: 'test' });

    // `null` is "this handler does not apply"; anything else counts as handled for MSW.
    expect(await run(new Request('http://localhost:3000/api/users'))).toBeNull();
    expect(
      await run(nextRequest('https://elsewhere.test/page', { 'next-action': 'x' })),
    ).toBeNull();
    expect(
      await run(new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } })),
    ).not.toBeNull();
  });

  it('answers the match with a plain boolean: msw before 2.11 does not await it', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler() as unknown as {
      predicate(args: { request: Request }): unknown;
    };

    expect(handler.predicate({ request: new Request('http://localhost:3000/api/users') })).toBe(
      false,
    );
    expect(
      handler.predicate({
        request: new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } }),
      }),
    ).toBe(true);
  });

  describe('in a browser that cannot hand a stream to the worker', () => {
    // msw reads such a response to its end before the page gets any of it
    // (WebKit 26.0), so a streamed page would arrive in one piece.
    const withoutStreamTransfer = () => {
      vi.stubGlobal(
        'MessageChannel',
        class {
          port1 = {
            postMessage() {
              throw new DOMException('ReadableStream is not transferable', 'DataCloneError');
            },
          };
          port2 = {};
        },
      );
    };
    const rscRequest = () =>
      new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } });

    it('does not send the request itself, so the worker does and the response streams', async () => {
      withoutStreamTransfer();
      const module = await loadModules();
      const stop = start(module);
      const handler = module.createTabHeaderHandler();

      const result = await handler.run({ request: rscRequest(), requestId: 'test' });

      // Matched, so it is not reported as unhandled, but answered by the network.
      expect(result).not.toBeNull();
      expect(result?.response).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
      stop();
    });

    it('still sends the state first when the last send is old', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        withoutStreamTransfer();
        const module = await loadModules();
        const stop = start(module);
        const handler = module.createTabHeaderHandler();
        vi.advanceTimersByTime(module.TAB_RESEND_MS + 1);

        const result = await handler.run({ request: rscRequest(), requestId: 'test' });

        expect(result?.response).toBeUndefined();
        expect(sentRequests().map(request => `${request.method} ${request.url}`)).toEqual([
          `POST http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`,
        ]);
        stop();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('does not hold the request when the state sent before it gets no answer in time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    try {
      const module = await loadModules();
      const stop = start(module);
      const handler = module.createTabHeaderHandler();
      // The mock server never answers; only the time limit ends the wait.
      fetchSpy.mockImplementation((input, init) => {
        if (!(input as Request).url.includes('/__mogu/tabs/')) {
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        return new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) reject(init.signal.reason);
        });
      });
      vi.advanceTimersByTime(module.TAB_RESEND_MS + 1);

      await getResponse(
        [handler],
        new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } }),
      );

      expect(timeout).toHaveBeenCalledWith(1000);
      expect(sentRequests().map(request => request.url)).toEqual([
        `http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`,
        'http://localhost:3000/page?_rsc=1',
      ]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the state first when the last send is old, so a copy the server lost is back for the render', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const module = await loadModules();
      const stop = start(module);
      const handler = module.createTabHeaderHandler();
      const rscRequest = () =>
        new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } });

      // Fresh: the state went out on start, nothing is sent again.
      await getResponse([handler], rscRequest());
      expect(sentRequests().map(request => request.url)).toEqual([
        'http://localhost:3000/page?_rsc=1',
      ]);

      fetchSpy.mockClear();
      vi.advanceTimersByTime(module.TAB_RESEND_MS + 1);
      await getResponse([handler], rscRequest());

      const [state, page] = sentRequests();
      expect(state.method).toBe('POST');
      expect(state.url).toBe(`http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`);
      expect(await state.json()).toEqual({ revision: 0, configs });
      expect(page.url).toBe('http://localhost:3000/page?_rsc=1');
      expect(sentRequests()).toHaveLength(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send the state from a page that keeps no tab session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const module = await loadModules();
      const handler = module.createTabHeaderHandler();
      vi.advanceTimersByTime(60_000);

      await getResponse(
        [handler],
        new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } }),
      );

      expect(sentRequests().map(request => request.url)).toEqual([
        'http://localhost:3000/page?_rsc=1',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a redirected navigation through untouched, so the page sees where the request ended', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();
    const redirected = new Response('payload of /to', { status: 200 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    Object.defineProperty(redirected, 'url', { value: 'http://localhost:3000/to?_rsc=1' });
    fetchSpy.mockResolvedValueOnce(redirected);
    const request = new Request('http://localhost:3000/from?_rsc=1', { headers: { rsc: '1' } });

    // A response the worker builds is never `redirected`, and Next.js reads that
    // flag: no response here means the worker sends the original request itself.
    expect(await getResponse([handler], request)).toBeUndefined();
  });

  it('returns a redirected server action as it came: the browser must not send its body again', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();
    const redirected = new Response('done', { status: 200 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    Object.defineProperty(redirected, 'url', { value: 'http://localhost:3000/to' });
    fetchSpy.mockResolvedValueOnce(redirected);

    const response = await getResponse(
      [handler],
      nextRequest('http://localhost:3000/page', { 'next-action': 'x' }),
    );

    expect(response?.status).toBe(200);
  });

  it('is built without a function predicate, which msw before 2.11 does not accept', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();

    // The package supports msw ^2.8.0, where `http.all(fn, …)` throws when the handler is created.
    expect(typeof (handler.info as { path: unknown }).path).not.toBe('function');
  });

  it('lets the request through when the forward fails, instead of answering with an error', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const response = await getResponse(
      [handler],
      new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' } }),
    );

    expect(response).toBeUndefined();
  });

  it('releases the response it does not use when a redirected navigation is let through', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();
    const redirected = new Response('payload of /to', { status: 200 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    const cancel = vi.spyOn(redirected.body as ReadableStream, 'cancel');
    fetchSpy.mockResolvedValueOnce(redirected);

    await getResponse(
      [handler],
      new Request('http://localhost:3000/from?_rsc=1', { headers: { rsc: '1' } }),
    );

    expect(cancel).toHaveBeenCalled();
  });

  it('leaves other requests to the next handler', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();

    const plain = await getResponse([handler], new Request('http://localhost:3000/api/users'));
    const otherOrigin = await getResponse(
      [handler],
      nextRequest('https://elsewhere.test/page', { 'next-action': 'x' }),
    );

    expect(plain).toBeUndefined();
    expect(otherOrigin).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('tab session edge cases', () => {
  const rscRequest = (init: RequestInit = {}) =>
    new Request('http://localhost:3000/page?_rsc=1', { headers: { rsc: '1' }, ...init });

  it.each([204, 205, 304])(
    'hands a %i on without the empty stream the page got with it: the worker cannot build that response',
    async status => {
      const module = await loadModules();
      const handler = module.createTabHeaderHandler();
      // What a page gets for such a status through its worker: a body that is
      // there but empty. `new Response(stream, { status: 204 })` throws.
      const answered = new Response(null, {
        status,
        statusText: 'As Sent',
        headers: { 'x-from': 'server' },
      });
      Object.defineProperty(answered, 'body', { value: new ReadableStream() });
      fetchSpy.mockResolvedValueOnce(answered);

      const response = await getResponse([handler], rscRequest());

      expect(response?.status).toBe(status);
      expect(response?.body).toBeNull();
      expect(response?.statusText).toBe('As Sent');
      expect(response?.headers.get('x-from')).toBe('server');
    },
  );

  it('still tags a request that asks for an error on a redirect: it fails or succeeds like the original', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();

    await getResponse([handler], rscRequest({ redirect: 'error' }));

    expect(sentRequests()[0].headers.get('x-mogu-tab')).toBe(`${module.tabId}.0`);
  });

  it('keeps the largest revision the server reads', async () => {
    const { MAX_TAB_REVISION, parseTabRef } = await import('../../api/standalone/tabRef');
    window.sessionStorage.setItem('MOCKING_GUI_TAB_REVISION', String(MAX_TAB_REVISION));
    const module = await loadModules();

    start(module);

    expect(parseTabRef(cookieValue('mogu_tab'))?.revision).toBe(MAX_TAB_REVISION);
  });

  it('leaves a request that asks not to follow redirects to the worker: its answer cannot be rebuilt', async () => {
    const module = await loadModules();
    const handler = module.createTabHeaderHandler();

    // `redirect: 'manual'` ends in an `opaqueredirect` response (status 0), which
    // no code can construct: answering from here would be a network error.
    const response = await getResponse([handler], rscRequest({ redirect: 'manual' }));

    expect(response).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['1000000000000000', '9007199254740991', '1e15', '0x38D7EA4C68000'])(
    'starts from 0 when the stored revision %s is longer than the server reads',
    async stored => {
      const { parseTabRef } = await import('../../api/standalone/tabRef');
      window.sessionStorage.setItem('MOCKING_GUI_TAB_REVISION', stored);
      const module = await loadModules();

      start(module);

      expect(parseTabRef(cookieValue('mogu_tab'))).toEqual({ id: module.tabId, revision: 0 });
    },
  );

  it('reads `mogu` as `/mogu`, like `mountMockServer` reads its base path', async () => {
    window.history.pushState({}, '', '/shop/items/1');
    try {
      const module = await loadModules();

      module.startTabSession({
        endpoint: 'mogu',
        readConfigs: () => configs,
        subscribe: () => () => {},
      })();
      const handler = module.createMockServerPassthroughHandler('mogu');
      await getResponse(
        [module.createTabHeaderHandler()],
        new Request('http://localhost:3000/x', { headers: { rsc: '1' } }),
      );

      expect(beaconSpy.mock.calls[0][0]).toBe(
        `http://localhost:3000/mogu/__mogu/tabs/${module.tabId}`,
      );
      expect((handler.info as { path: unknown }).path).toBe('/mogu/__mogu/*');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });
});
