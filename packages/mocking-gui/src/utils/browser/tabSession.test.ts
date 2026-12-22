// @vitest-environment jsdom
import { getResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStorage } from '../../test/memoryStorage';

import type { StoredHandlerVariants } from '@mocking-gui-types/handler';

/**
 * Tab session, browser side (ADR-0018).
 * Validates: the tab names itself in the `mogu_tab` cookie before it sends its
 * state, sends the state as a beacon on load, show and change, rewrites only the
 * cookie on focus, and tags the app's own Next.js requests with `x-mogu-tab`.
 */

type TabSessionModule = typeof import('./tabSession');

const fetchSpy = vi.fn(async (_input: RequestInfo | URL) => new Response(null, { status: 200 }));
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

  it('takes the cookie back on focus without sending the state again', async () => {
    const module = await loadModules();
    const stop = start(module);
    document.cookie = 'mogu_tab=22222222-2222-4222-8222-222222222222.4; path=/';
    beaconSpy.mockClear();

    window.dispatchEvent(new Event('focus'));

    expect(cookieValue('mogu_tab')).toBe(`${module.tabId}.0`);
    expect(beaconSpy).not.toHaveBeenCalled();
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
