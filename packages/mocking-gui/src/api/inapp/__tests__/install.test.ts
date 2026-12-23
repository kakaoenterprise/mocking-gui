// @vitest-environment node
import http from 'node:http';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { HandlerType } from '../../../types/handler';
import { encodeSyncState } from '../../../utils/browser/cookie';
import { getHandlerKey } from '../../../utils/common/keys';
import { createMockServer } from '../../standalone';
import { contextFromHeaders, currentMockingContext, withMockingContext } from '../context';
import { installMockingServer, loadSetupServer } from '../install';

import type { HandlerConfigOption } from '../../../types/config';
import type { HandlerState, Scenario, StoredHandlerVariants } from '../../../types/handler';
import type { InstalledMockingServer } from '../install';
import type { AddressInfo } from 'node:net';

/**
 * The interceptor is installed once and decides per request. These tests run a
 * real backend on a local port so that "not mocked" is observable as the
 * backend's own answer.
 */

let backend: http.Server;
let BACKEND = '';
let userHandler: HandlerConfigOption;
let installed: InstalledMockingServer | null = null;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const TAB_A = '11111111-1111-4111-8111-111111111111';
const TAB_B = '22222222-2222-4222-8222-222222222222';

const cookieFor = (variant: string): string => {
  const configs: Record<string, StoredHandlerVariants> = {
    [getHandlerKey(userHandler)]: { active: true, type: HandlerType.MANUAL, variant, delay: 0 },
  };
  const value = encodeSyncState(configs, [userHandler] as HandlerState[]);
  return `other=1; mocking_gui_sync=${value}`;
};

const scenarioOf = (id: string, variant: string): Scenario => ({
  id,
  name: id,
  createdAt: '1970-01-01T00:00:00.000Z',
  configs: {
    [getHandlerKey(userHandler)]: { active: true, type: HandlerType.MANUAL, variant, delay: 0 },
  },
});

const fetchUser = async () => {
  const response = await fetch(`${BACKEND}/user/1`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  backend = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ source: 'real' }));
  });
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
  BACKEND = `http://127.0.0.1:${(backend.address() as AddressInfo).port}/api`;
  userHandler = {
    name: 'Get User',
    url: `${BACKEND}/user/:id`,
    method: 'get',
    responseVariants: [
      { name: 'Success', status: 200, body: { source: 'mock', variant: 'Success' } },
      { name: 'Error', status: 400, body: { source: 'mock', variant: 'Error' } },
    ],
  };
});

afterAll(async () => {
  await new Promise(resolve => backend.close(resolve));
});

afterEach(() => {
  installed?.close();
  installed = null;
});

/** The same route as `userHandler`, written without a host. */
const pathOnlyHandler = (): HandlerConfigOption => ({ ...userHandler, url: '/api/user/:id' });

describe('installMockingServer — panel cookie state', () => {
  it('answers a path-only handler url on the origin of the backend request', async () => {
    const handler = pathOnlyHandler();
    installed = await installMockingServer({ mocks: [handler] });
    const configs: Record<string, StoredHandlerVariants> = {
      [getHandlerKey(handler)]: {
        active: true,
        type: HandlerType.MANUAL,
        variant: 'Error',
        delay: 0,
      },
    };
    const cookie = `mocking_gui_sync=${encodeSyncState(configs, [handler] as HandlerState[])}`;

    const result = await withMockingContext({ cookie }, fetchUser);

    expect(result).toEqual({ status: 400, body: { source: 'mock', variant: 'Error' } });
  });

  it('leaves a request that is not http alone when a path-only handler is installed', async () => {
    installed = await installMockingServer({ mocks: [pathOnlyHandler()] });

    const data = await fetch('data:text/plain,hi');
    const blob = await fetch(URL.createObjectURL(new Blob(['there'])));

    expect(await data.text()).toBe('hi');
    expect(await blob.text()).toBe('there');
  });

  it('does not answer a url of another scheme whose path a path-only handler would match', async () => {
    const handler = pathOnlyHandler();
    installed = await installMockingServer({ mocks: [handler] });
    const configs: Record<string, StoredHandlerVariants> = {
      [getHandlerKey(handler)]: { active: true, type: HandlerType.MANUAL, variant: 'Error' },
    };
    const cookie = `mocking_gui_sync=${encodeSyncState(configs, [handler] as HandlerState[])}`;

    // `ftp:` has an origin of its own, so the path alone matches the handler.
    // Node's fetch refuses the scheme; a mock answer here would hide that.
    const outcome = await withMockingContext({ cookie }, () =>
      fetch('ftp://127.0.0.1/api/user/1').then(
        response => `answered ${response.status}`,
        () => 'refused',
      ),
    );

    expect(outcome).toBe('refused');
  });

  it('lets a url with a malformed escape reach the backend instead of failing the fetch', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    const response = await fetch(`${BACKEND}/user/%E0%A4%A`);

    expect(await response.json()).toEqual({ source: 'real' });
  });

  it('answers from the cookie of the browser request being rendered', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

    expect(result).toEqual({ status: 400, body: { source: 'mock', variant: 'Error' } });
  });

  it('keeps concurrent requests with different cookies apart', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, index) => {
        const variant = index % 2 ? 'Error' : 'Success';
        return withMockingContext({ cookie: cookieFor(variant) }, async () => {
          await sleep(Math.random() * 10);
          return { expected: variant, ...(await fetchUser()) };
        });
      }),
    );

    expect(results.filter(result => result.body.variant === result.expected)).toHaveLength(100);
  });

  it('lets the request through when the cookie turns no handler on', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    const result = await withMockingContext({ cookie: 'other=1' }, fetchUser);

    expect(result.body).toEqual({ source: 'real' });
  });

  it('lets a request made outside any browser request through', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    expect((await fetchUser()).body).toEqual({ source: 'real' });
  });

  it('uses the context resolver when one is given, and survives a throwing resolver', async () => {
    let cookie: string | null = cookieFor('Success');
    installed = await installMockingServer({
      mocks: [userHandler],
      context: () => {
        if (cookie === null) throw new Error('outside a request scope');
        return { cookie };
      },
    });

    expect((await fetchUser()).body).toEqual({ source: 'mock', variant: 'Success' });
    cookie = null;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await fetchUser()).body).toEqual({ source: 'real' });
    expect((await fetchUser()).body).toEqual({ source: 'real' });

    // The first failure is reported, with the request and the reason; not every one.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(`GET ${BACKEND}/user/1`);
    expect(String(warn.mock.calls[0][0])).toContain('outside a request scope');
    warn.mockRestore();
  });

  it('asks for the browser request only when a handler matches the method and url', async () => {
    // A context resolver like Next.js `headers()` fails a static or ISR render that
    // calls it, so a request no handler could answer must not call it at all.
    let calls = 0;
    installed = await installMockingServer({
      mocks: [userHandler],
      context: () => {
        calls += 1;
        return { cookie: cookieFor('Success') };
      },
    });

    const other = await fetch(`${BACKEND}/other/1`);
    expect(await other.json()).toEqual({ source: 'real' });
    const post = await fetch(`${BACKEND}/user/1`, { method: 'POST', body: '{}' });
    expect(await post.json()).toEqual({ source: 'real' });
    expect(calls).toBe(0);

    expect((await fetchUser()).body).toEqual({ source: 'mock', variant: 'Success' });
    expect(calls).toBe(1);
  });

  it('matches the handlers of the latest call once the options are replaced', async () => {
    let calls = 0;
    const context = () => {
      calls += 1;
      return { cookie: cookieFor('Error') };
    };
    installed = await installMockingServer({ mocks: [], context });
    expect((await fetchUser()).body).toEqual({ source: 'real' });
    expect(calls).toBe(0);

    await installMockingServer({ mocks: [userHandler], context });
    expect((await fetchUser()).body).toEqual({ source: 'mock', variant: 'Error' });
    expect(calls).toBe(1);
  });

  it('a second call replaces the options of the running installation', async () => {
    installed = await installMockingServer({ mocks: [] });
    const again = await installMockingServer({ mocks: [userHandler] });

    expect(again).toBe(installed);
    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);
    expect(result.body).toEqual({ source: 'mock', variant: 'Error' });
  });

  it('stops intercepting after close()', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });
    installed.close();
    installed = null;

    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);
    expect(result.body).toEqual({ source: 'real' });
  });
});

describe('installMockingServer — a dev server that puts the original fetch back', () => {
  // Next.js does on every server-side hot reload (`resetFetch` in its router
  // server): it assigns the `fetch` it saw when it started.
  it('keeps answering after the original fetch is assigned again', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });

    globalThis.fetch = original;

    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);
    expect(result).toEqual({ status: 400, body: { source: 'mock', variant: 'Error' } });
  });

  it('keeps a wrapper another library puts around fetch afterwards', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });
    const mocked = globalThis.fetch;
    let wrapped = 0;
    const wrapper: typeof fetch = (input, init) => {
      wrapped += 1;
      return mocked(input, init);
    };

    globalThis.fetch = wrapper;
    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

    expect(globalThis.fetch).toBe(wrapper);
    expect(wrapped).toBe(1);
    expect(result.status).toBe(400);
    expect(original).not.toBe(mocked);
  });

  it('hands fetch back as a plain property when it is closed', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });

    installed.close();
    installed = null;

    expect(globalThis.fetch).toBe(original);
    expect(Object.getOwnPropertyDescriptor(globalThis, 'fetch')).toMatchObject({
      value: original,
      writable: true,
      configurable: true,
    });
    expect(await fetchUser()).toEqual({ status: 200, body: { source: 'real' } });
  });
});

describe('installMockingServer — the fetch property around an installation', () => {
  const descriptorOf = () => Object.getOwnPropertyDescriptor(globalThis, 'fetch');

  it('leaves fetch a plain property in production, where nothing reloads', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      installed = await installMockingServer({ mocks: [userHandler] });

      expect(descriptorOf()?.get).toBeUndefined();
      expect(descriptorOf()?.writable).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not answer for the original fetch any more once it is closed, even if its accessor comes back', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });
    // What a test runner's stub does: it keeps the property as it found it (the
    // installation's accessor) and puts that back later, after the close.
    const duringInstall = descriptorOf() as PropertyDescriptor;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () => new Response('stub'),
    });
    installed.close();
    installed = null;
    Object.defineProperty(globalThis, 'fetch', duringInstall);
    try {
      globalThis.fetch = original;

      expect(globalThis.fetch).toBe(original);
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  it('holds the original fetch after such a close even when nothing is assigned', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });
    const duringInstall = descriptorOf() as PropertyDescriptor;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () => new Response('stub'),
    });
    installed.close();
    installed = null;
    Object.defineProperty(globalThis, 'fetch', duringInstall);
    try {
      // MSW's fetch is closed: the accessor that came back must not hand it out.
      expect(globalThis.fetch).toBe(original);
    } finally {
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  it('can be installed again after such a close', async () => {
    const original = globalThis.fetch;
    installed = await installMockingServer({ mocks: [userHandler] });
    const duringInstall = descriptorOf() as PropertyDescriptor;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: async () => new Response('stub'),
    });
    installed.close();
    Object.defineProperty(globalThis, 'fetch', duringInstall);
    globalThis.fetch = original;

    installed = await installMockingServer({ mocks: [userHandler] });
    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

    expect(result.status).toBe(400);
  });

  it('leaves an accessor that was there before the installation alone', async () => {
    const original = descriptorOf() as PropertyDescriptor;
    let held = globalThis.fetch;
    const get = () => held;
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      get,
      set(next: typeof fetch) {
        held = next;
      },
    });
    try {
      installed = await installMockingServer({ mocks: [userHandler] });
      const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);
      installed.close();
      installed = null;

      expect(result.status).toBe(400);
      expect(descriptorOf()?.get).toBe(get);
    } finally {
      Object.defineProperty(globalThis, 'fetch', original);
    }
  });
});

describe('installMockingServer — sessions', () => {
  const createSessions = () =>
    createMockServer({
      mocks: [userHandler],
      scenarios: [scenarioOf('ok', 'Success'), scenarioOf('fail', 'Error')],
    });

  const createSession = async (
    sessions: ReturnType<typeof createSessions>,
    scenario: string,
  ): Promise<string> => {
    const response = await sessions.handle(
      new Request('http://mogu.test/__mogu/sessions', {
        method: 'POST',
        body: JSON.stringify({ scenario }),
      }),
    );
    return ((await response.json()) as { id: string }).id;
  };

  it('answers from the session and ignores the cookie state', async () => {
    const sessions = createSessions();
    const id = await createSession(sessions, 'fail');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const result = await withMockingContext(
      { sessionId: id, cookie: cookieFor('Success') },
      fetchUser,
    );

    expect(result).toEqual({ status: 400, body: { source: 'mock', variant: 'Error' } });
  });

  it('keeps concurrent requests of different sessions apart', async () => {
    const sessions = createSessions();
    const ids = {
      Success: await createSession(sessions, 'ok'),
      Error: await createSession(sessions, 'fail'),
    };
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, index) => {
        const expected = index % 2 ? 'Error' : 'Success';
        return withMockingContext({ sessionId: ids[expected] }, async () => {
          await sleep(Math.random() * 10);
          return { expected, ...(await fetchUser()) };
        });
      }),
    );

    expect(results.filter(result => result.body.variant === result.expected)).toHaveLength(100);
  });

  it('applies a change of one session to its next request only', async () => {
    const sessions = createSessions();
    const a = await createSession(sessions, 'ok');
    const b = await createSession(sessions, 'ok');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    await sessions.handle(
      new Request(`http://mogu.test/__mogu/sessions/${a}/scenario`, {
        method: 'PUT',
        body: JSON.stringify({ scenario: 'fail' }),
      }),
    );

    expect((await withMockingContext({ sessionId: a }, fetchUser)).body.variant).toBe('Error');
    expect((await withMockingContext({ sessionId: b }, fetchUser)).body.variant).toBe('Success');
  });

  it('answers with an error, not the real backend, when the session does not exist', async () => {
    installed = await installMockingServer({ mocks: [userHandler], sessions: createSessions() });

    const result = await withMockingContext({ sessionId: 'gone' }, fetchUser);

    expect(result.status).toBe(404);
    expect(result.body.error).toBe('unknown_session');
  });

  it('lets a request no handler matches through, even with an unknown session', async () => {
    installed = await installMockingServer({ mocks: [userHandler], sessions: createSessions() });

    const response = await withMockingContext({ sessionId: 'gone' }, () =>
      fetch(`${BACKEND}/other`),
    );

    expect(await response.json()).toEqual({ source: 'real' });
  });

  it('lets the request through when the session has the handler off', async () => {
    const sessions = createSessions();
    const response = await sessions.handle(
      new Request('http://mogu.test/__mogu/sessions', { method: 'POST', body: '{}' }),
    );
    const { id } = (await response.json()) as { id: string };
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    expect((await withMockingContext({ sessionId: id }, fetchUser)).body).toEqual({
      source: 'real',
    });
  });

  it('answers node:http requests the same way', async () => {
    const sessions = createSessions();
    const id = await createSession(sessions, 'fail');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const body = await withMockingContext(
      { sessionId: id },
      () =>
        new Promise<string>((resolve, reject) => {
          http
            .get(`${BACKEND}/user/1`, response => {
              let data = '';
              response.on('data', chunk => (data += chunk));
              response.on('end', () => resolve(data));
            })
            .on('error', reject);
        }),
    );

    expect(JSON.parse(body)).toEqual({ source: 'mock', variant: 'Error' });
  });
});

describe('installMockingServer — installed again', () => {
  it('answers a session with the handler the panel shows when two share a method and url', async () => {
    const generated: HandlerConfigOption = {
      ...userHandler,
      name: 'Generated',
      responseVariants: [
        { name: 'Generated', status: 200, body: { source: 'mock', from: 'first' } },
      ],
    };
    const written: HandlerConfigOption = {
      ...userHandler,
      name: 'Written',
      url: `${BACKEND}/user/:userId`,
      responseVariants: [{ name: 'Custom', status: 200, body: { source: 'mock', from: 'second' } }],
    };
    const mocks = [generated, written];
    const sessions = createMockServer({ mocks });
    installed = await installMockingServer({ mocks, sessions });
    const created = await sessions.handle(
      new Request('http://app.test/__mogu/sessions', {
        method: 'POST',
        body: JSON.stringify({
          configs: {
            [getHandlerKey(written)]: { active: true, type: HandlerType.MANUAL, variant: 'Custom' },
          },
        }),
      }),
    );
    const { id } = (await created.json()) as { id: string };

    const result = await withMockingContext({ sessionId: id }, fetchUser);

    expect(result.body).toEqual({ source: 'mock', from: 'second' });
  });

  it('takes edited handlers in without reading the Swagger documents again', async () => {
    let docReads = 0;
    const docs = http.createServer((_request, response) => {
      docReads += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ openapi: '3.0.0', paths: {} }));
    });
    await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
    const swagger = [
      {
        name: 'Docs',
        configUrl: `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`,
        serverUrl: BACKEND,
      },
    ];
    try {
      installed = await installMockingServer({ mocks: [userHandler], swagger });
      expect(docReads).toBe(1);
      const edited: HandlerConfigOption = {
        ...userHandler,
        responseVariants: [
          { name: 'Error', status: 418, body: { source: 'mock', variant: 'Edited' } },
        ],
      };

      // What a dev server does after a handler file changed: the same call, new handlers.
      const again = await installMockingServer({ mocks: [edited], swagger: [...swagger] });
      const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

      expect(again).toBe(installed);
      expect(result).toEqual({ status: 418, body: { source: 'mock', variant: 'Edited' } });
      expect(docReads).toBe(1);
    } finally {
      await new Promise(resolve => docs.close(resolve));
    }
  });

  it('gives the edited handlers to the session store in the same step, so the two never decide and build from different files', async () => {
    const sessions = createMockServer({ mocks: [userHandler] });
    installed = await installMockingServer({ mocks: [userHandler], sessions });
    const created = await sessions.handle(
      new Request('http://app.test/__mogu/sessions', { method: 'POST', body: '{}' }),
    );
    const { id } = (await created.json()) as { id: string };
    const edited: HandlerConfigOption = {
      ...userHandler,
      responseVariants: [{ name: 'Renamed', status: 418, body: { source: 'mock' } }],
    };

    await installMockingServer({ mocks: [edited], sessions });
    const picked = await sessions.handle(
      new Request(`http://app.test/__mogu/sessions/${id}/picks`, {
        method: 'POST',
        body: JSON.stringify({ handler: 'Get User', variant: 'Renamed' }),
      }),
    );
    const result = await withMockingContext({ sessionId: id }, fetchUser);

    // The store knows the renamed variant without a call of its own.
    expect(picked.status).toBe(201);
    expect(result).toEqual({ status: 418, body: { source: 'mock' } });
  });

  it('replaces the context resolver and the session store too', async () => {
    const first = createMockServer({ mocks: [userHandler], scenarios: [scenarioOf('s', 'Error')] });
    const second = createMockServer({
      mocks: [userHandler],
      scenarios: [scenarioOf('s', 'Success')],
    });
    const open = async (sessions: typeof first) => {
      const created = await sessions.handle(
        new Request('http://app.test/__mogu/sessions', {
          method: 'POST',
          body: JSON.stringify({ scenario: 's' }),
        }),
      );
      return ((await created.json()) as { id: string }).id;
    };
    const id = await open(second);
    installed = await installMockingServer({
      mocks: [userHandler],
      sessions: first,
      context: () => ({ cookie: null, sessionId: 'nobody' }),
    });

    await installMockingServer({
      mocks: [userHandler],
      sessions: second,
      context: () => ({ cookie: null, sessionId: id }),
    });

    expect(await fetchUser()).toEqual({
      status: 200,
      body: { source: 'mock', variant: 'Success' },
    });
  });

  it('reads the Swagger documents again when only the server url of a source changed', async () => {
    let docReads = 0;
    const docs = http.createServer((_request, response) => {
      docReads += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ openapi: '3.0.0', paths: {} }));
    });
    await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
    const configUrl = `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`;
    try {
      installed = await installMockingServer({
        mocks: [userHandler],
        swagger: [{ name: 'Docs', configUrl, serverUrl: BACKEND }],
      });

      await installMockingServer({
        mocks: [userHandler],
        swagger: [{ name: 'Docs', configUrl, serverUrl: `${BACKEND}/v2` }],
      });

      expect(docReads).toBe(2);
    } finally {
      await new Promise(resolve => docs.close(resolve));
    }
  });

  it('keeps the options of the later call when an earlier one is still reading its Swagger documents', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const docs = http.createServer(async (_request, response) => {
      await held;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ openapi: '3.0.0', paths: {} }));
    });
    await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
    const configUrl = `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`;
    const variantOf = (name: string): HandlerConfigOption => ({
      ...userHandler,
      responseVariants: [{ name: 'Error', status: 400, body: { source: 'mock', call: name } }],
    });
    try {
      installed = await installMockingServer({ mocks: [userHandler] });

      // The first call names a new Swagger source and waits for it; the second
      // names the sources already loaded and is applied at once.
      const slow = installMockingServer({
        mocks: [variantOf('first')],
        swagger: [{ name: 'Docs', configUrl, serverUrl: BACKEND }],
      });
      await installMockingServer({ mocks: [variantOf('second')] });
      release();
      await slow;
      const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

      expect(result.body).toEqual({ source: 'mock', call: 'second' });
    } finally {
      release();
      await new Promise(resolve => docs.close(resolve));
    }
  });

  describe('calls that overlap', () => {
    let docs: http.Server;
    let configUrl = '';
    let release: () => void = () => {};

    const variantOf = (name: string): HandlerConfigOption => ({
      ...userHandler,
      responseVariants: [{ name: 'Error', status: 400, body: { source: 'mock', call: name } }],
    });
    const answeredBy = async () =>
      (await withMockingContext({ cookie: cookieFor('Error') }, fetchUser)).body.call;
    /** A call that waits for a Swagger document until `release()`. */
    const slowCall = (name: string) =>
      installMockingServer({
        mocks: [variantOf(name)],
        swagger: [{ name: `Docs ${name}`, configUrl: `${configUrl}?${name}`, serverUrl: BACKEND }],
      });

    beforeAll(async () => {
      docs = http.createServer(async (_request, response) => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ openapi: '3.0.0', paths: {} }));
      });
      await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
      configUrl = `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`;
    });

    afterAll(async () => {
      await new Promise(resolve => docs.close(resolve));
    });

    it('keeps the later call when the earlier one was made before anything was installed', async () => {
      const slow = slowCall('first');
      await sleep(20);

      // Nothing is installed yet, so this call creates the installation.
      installed = await installMockingServer({ mocks: [variantOf('second')] });
      release();
      await slow;

      expect(await answeredBy()).toBe('second');
    });

    it('keeps the installation made after a close when a call from before the close finishes', async () => {
      const first = await installMockingServer({ mocks: [variantOf('before')] });
      const slow = slowCall('old-slow');
      await sleep(20);
      first.close();

      installed = await installMockingServer({ mocks: [variantOf('after')] });
      release();
      await slow;

      expect(await answeredBy()).toBe('after');
    });

    it('keeps the later of two calls that both wait for Swagger documents', async () => {
      installed = await installMockingServer({ mocks: [userHandler] });
      const slow = slowCall('first');
      await sleep(20);
      const releaseFirst = release;

      const later = slowCall('second');
      await sleep(20);
      release();
      await later;
      releaseFirst();
      await slow;

      expect(await answeredBy()).toBe('second');
    });
  });

  it('gives the edited handlers to the session store when the call also names new Swagger sources', async () => {
    const docs = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ openapi: '3.0.0', paths: {} }));
    });
    await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
    const configUrl = `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`;
    const sessions = createMockServer({ mocks: [userHandler] });
    const edited: HandlerConfigOption = { ...userHandler, name: 'Renamed handler' };
    try {
      installed = await installMockingServer({ mocks: [userHandler], sessions });

      await installMockingServer({
        mocks: [edited],
        sessions,
        swagger: [{ name: 'Docs', configUrl, serverUrl: BACKEND }],
      });

      const listed = await sessions.handle(new Request('http://app.test/__mogu/handlers'));
      expect(JSON.stringify(await listed.json())).toContain('Renamed handler');
    } finally {
      await new Promise(resolve => docs.close(resolve));
    }
  });

  it('leaves the store’s handlers alone when a later call names no mocks at all', async () => {
    const sessions = createMockServer({ mocks: [userHandler] });
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    await installMockingServer({ sessions });

    const listed = await sessions.handle(new Request('http://app.test/__mogu/handlers'));
    expect(JSON.stringify(await listed.json())).toContain('Get User');
  });

  it('says once when a session decides on a variant this installation’s handler does not have', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A store object without `update` (the type allows one) keeps the old file.
    const store = createMockServer({ mocks: [userHandler], scenarios: [scenarioOf('s', 'Error')] });
    const sessions = { decide: store.decide, readTab: store.readTab };
    const created = await store.handle(
      new Request('http://app.test/__mogu/sessions', {
        method: 'POST',
        body: JSON.stringify({ scenario: 's' }),
      }),
    );
    const { id } = (await created.json()) as { id: string };
    const withoutError: HandlerConfigOption = {
      ...userHandler,
      responseVariants: [{ name: 'Success', status: 200, body: { source: 'mock' } }],
    };
    installed = await installMockingServer({ mocks: [withoutError], sessions });

    const first = await withMockingContext({ sessionId: id }, fetchUser);
    await withMockingContext({ sessionId: id }, fetchUser);

    expect(first).toEqual({ status: 200, body: { source: 'real' } });
    const told = warn.mock.calls.filter(([message]) => String(message).includes('cannot build'));
    expect(told).toHaveLength(1);
    warn.mockRestore();
  });

  it('says once when a session decides on a handler this installation does not have', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const other: HandlerConfigOption = {
      ...userHandler,
      name: 'Other',
      url: `${BACKEND}/user/:id`,
    };
    // A store that was given another file than the interceptor: it decides on a
    // key the interceptor cannot build, and the request goes to the backend.
    const sessions = createMockServer({ mocks: [other] });
    installed = await installMockingServer({
      mocks: [{ ...userHandler, url: `${BACKEND}/user/*` }],
      sessions,
    });
    const created = await sessions.handle(
      new Request('http://app.test/__mogu/sessions', {
        method: 'POST',
        body: JSON.stringify({
          configs: {
            [getHandlerKey(other)]: { active: true, type: HandlerType.MANUAL, variant: 'Error' },
          },
        }),
      }),
    );
    const { id } = (await created.json()) as { id: string };

    const first = await withMockingContext({ sessionId: id }, fetchUser);
    await withMockingContext({ sessionId: id }, fetchUser);

    expect(first).toEqual({ status: 200, body: { source: 'real' } });
    const told = warn.mock.calls.filter(([message]) => String(message).includes('cannot build'));
    expect(told).toHaveLength(1);
    warn.mockRestore();
  });

  it('is not undone by closing an installation that was closed before', async () => {
    const first = await installMockingServer({ mocks: [userHandler] });
    first.close();
    installed = await installMockingServer({ mocks: [userHandler] });

    first.close();
    const third = await installMockingServer({ mocks: [userHandler] });
    const result = await withMockingContext({ cookie: cookieFor('Error') }, fetchUser);

    expect(third).toBe(installed);
    expect(result.status).toBe(400);
  });
});

describe('request context', () => {
  it('reads the session id from the header before the cookie', () => {
    const headers = new Headers({
      cookie: 'mogu_session=fromCookie',
      'x-mogu-session': 'fromHeader',
    });
    expect(contextFromHeaders(headers)).toEqual({
      cookie: 'mogu_session=fromCookie',
      sessionId: 'fromHeader',
      tab: null,
    });
  });

  it('reads the session id from the cookie, also from Node request headers', () => {
    expect(contextFromHeaders({ cookie: 'a=1; mogu_session=s1' })).toEqual({
      cookie: 'a=1; mogu_session=s1',
      sessionId: 's1',
      tab: null,
    });
  });

  it('has no session id when neither carries one', () => {
    expect(contextFromHeaders(new Headers({ cookie: 'a=1' }))).toEqual({
      cookie: 'a=1',
      sessionId: null,
      tab: null,
    });
    expect(contextFromHeaders(new Headers())).toEqual({
      cookie: null,
      sessionId: null,
      tab: null,
    });
  });

  it('reads the tab from the header before the cookie', () => {
    const cookie = `mogu_tab=${TAB_B}.3`;
    expect(contextFromHeaders(new Headers({ cookie, 'x-mogu-tab': `${TAB_A}.7` })).tab).toEqual({
      id: TAB_A,
      revision: 7,
    });
    expect(contextFromHeaders({ cookie }).tab).toEqual({ id: TAB_B, revision: 3 });
  });

  it('ignores a malformed tab', () => {
    for (const value of ['abc.1', `${TAB_A}`, `${TAB_A}.x`, `${TAB_A}.-1`, '']) {
      expect(contextFromHeaders(new Headers({ 'x-mogu-tab': value })).tab).toBeNull();
    }
  });

  it('is only visible inside withMockingContext', async () => {
    expect(currentMockingContext()).toBeNull();
    await withMockingContext({ sessionId: 's1' }, async () => {
      await sleep(1);
      expect(currentMockingContext()).toEqual({ sessionId: 's1' });
    });
    expect(currentMockingContext()).toBeNull();
  });
});

describe('installMockingServer — Swagger sources', () => {
  let docs: http.Server;
  let DOCS = '';
  let docRequests = 0;
  let failing = true;

  beforeAll(async () => {
    docs = http.createServer((_request, response) => {
      docRequests += 1;
      if (failing) {
        response.writeHead(503).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          openapi: '3.0.0',
          paths: { '/pets': { get: { responses: { 200: { description: 'ok' } } } } },
        }),
      );
    });
    await new Promise<void>(resolve => docs.listen(0, '127.0.0.1', resolve));
    DOCS = `http://127.0.0.1:${(docs.address() as AddressInfo).port}/openapi.json`;
  });

  afterAll(async () => {
    await new Promise(resolve => docs.close(resolve));
  });

  it('reads a source again after it failed when the server started', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      docRequests = 0;
      failing = true;
      const context = vi.fn(() => ({ cookie: null }));
      installed = await installMockingServer({
        swagger: [{ name: 'Docs', configUrl: DOCS, serverUrl: BACKEND }],
        context,
      });
      expect(docRequests).toBe(1);

      // No handler for the Swagger url yet: the request context is not even read.
      await fetch(`${BACKEND}/pets`);
      expect(context).not.toHaveBeenCalled();
      expect(docRequests).toBe(1);

      // The document answers now; the next backend request after the retry interval reads it again.
      failing = false;
      vi.advanceTimersByTime(60_000);
      await fetch(`${BACKEND}/pets`);
      await vi.waitFor(() => expect(docRequests).toBe(2));
      await vi.waitFor(async () => {
        await fetch(`${BACKEND}/pets`);
        expect(context).toHaveBeenCalled();
      });
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reads a source again outside the render whose backend request started it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let watched: { mockRestore(): void } | null = null;
    try {
      failing = true;
      installed = await installMockingServer({
        swagger: [{ name: 'Docs', configUrl: DOCS, serverUrl: BACKEND }],
      });
      failing = false;
      vi.advanceTimersByTime(60_000);

      // What a framework that tracks a render's fetches through async context would see.
      const seenByDocsRead: unknown[] = [];
      const interceptedFetch = globalThis.fetch;
      watched = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === DOCS) seenByDocsRead.push(currentMockingContext());
        return interceptedFetch(input, init);
      });
      await withMockingContext({ sessionId: 'render' }, () => fetch(`${BACKEND}/pets`));

      await vi.waitFor(() => expect(seenByDocsRead).toHaveLength(1));
      expect(seenByDocsRead).toEqual([null]);
    } finally {
      watched?.mockRestore();
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('installMockingServer — tab sessions (ADR-0018)', () => {
  const configsFor = (variant: string): Record<string, StoredHandlerVariants> => ({
    [getHandlerKey(userHandler)]: { active: true, type: HandlerType.MANUAL, variant, delay: 0 },
  });

  const putTab = async (
    sessions: ReturnType<typeof createMockServer>,
    id: string,
    revision: number,
    variant: string,
  ) => {
    const response = await sessions.handle(
      new Request(`http://mogu.test/__mogu/tabs/${id}`, {
        method: 'POST',
        body: JSON.stringify({ revision, configs: configsFor(variant) }),
      }),
    );
    return (await response.json()) as { applied: boolean };
  };

  it('answers each tab from its own copy, whatever the sync cookie says', async () => {
    const sessions = createMockServer({ mocks: [userHandler] });
    await putTab(sessions, TAB_A, 1, 'Error');
    await putTab(sessions, TAB_B, 1, 'Success');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) => {
        const [tab, expected] = index % 2 ? [TAB_A, 'Error'] : [TAB_B, 'Success'];
        return withMockingContext(
          { tab: { id: tab, revision: 1 }, cookie: cookieFor('Success') },
          async () => {
            await sleep(Math.random() * 10);
            return { expected, ...(await fetchUser()) };
          },
        );
      }),
    );

    expect(results.filter(result => result.body.variant === result.expected)).toHaveLength(50);
  });

  it('answers a path-only handler url the way the agent session and the tab’s worker do', async () => {
    const handler = pathOnlyHandler();
    const sessions = createMockServer({ mocks: [handler] });
    await sessions.handle(
      new Request(`http://mogu.test/__mogu/tabs/${TAB_A}`, {
        method: 'POST',
        body: JSON.stringify({
          revision: 1,
          configs: {
            [getHandlerKey(handler)]: {
              active: true,
              type: HandlerType.MANUAL,
              variant: 'Error',
              delay: 0,
            },
          },
        }),
      }),
    );
    installed = await installMockingServer({ mocks: [handler], sessions });

    const result = await withMockingContext({ tab: { id: TAB_A, revision: 1 } }, fetchUser);

    expect(result).toEqual({ status: 400, body: { source: 'mock', variant: 'Error' } });
  });

  it('gives an agent session priority over the tab', async () => {
    const sessions = createMockServer({
      mocks: [userHandler],
      scenarios: [scenarioOf('fail', 'Error')],
    });
    await putTab(sessions, TAB_A, 1, 'Success');
    const created = await sessions.handle(
      new Request('http://mogu.test/__mogu/sessions', {
        method: 'POST',
        body: JSON.stringify({ scenario: 'fail' }),
      }),
    );
    const { id } = (await created.json()) as { id: string };
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const result = await withMockingContext(
      { sessionId: id, tab: { id: TAB_A, revision: 1 } },
      fetchUser,
    );

    expect(result.body).toEqual({ source: 'mock', variant: 'Error' });
  });

  it('waits for a copy that is behind the revision the request names', async () => {
    const sessions = createMockServer({ mocks: [userHandler] });
    await putTab(sessions, TAB_A, 1, 'Success');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const pending = withMockingContext({ tab: { id: TAB_A, revision: 2 } }, fetchUser);
    await sleep(20);
    await putTab(sessions, TAB_A, 2, 'Error');

    expect((await pending).body).toEqual({ source: 'mock', variant: 'Error' });
  });

  it('renders from the copy it has when the tab never catches up, and says so once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sessions = createMockServer({ mocks: [userHandler] });
    await putTab(sessions, TAB_A, 1, 'Error');
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const startedAt = Date.now();
    const first = await withMockingContext({ tab: { id: TAB_A, revision: 5 } }, fetchUser);
    const firstMs = Date.now() - startedAt;
    await withMockingContext({ tab: { id: TAB_A, revision: 5 } }, fetchUser);
    await withMockingContext({ tab: { id: TAB_A, revision: 5 } }, fetchUser);
    const totalMs = Date.now() - startedAt;

    expect(first.body).toEqual({ source: 'mock', variant: 'Error' });
    // The first backend request waits; the next ones of that tab and revision do not wait again.
    expect(firstMs).toBeGreaterThanOrEqual(300 - 10);
    expect(totalMs).toBeLessThan(2 * 300);
    expect(warn.mock.calls.filter(([text]) => String(text).includes(TAB_A))).toHaveLength(1);
    warn.mockRestore();
  });

  it('answers an unknown tab from the handlers defaults, not with an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sessions = createMockServer({ mocks: [userHandler] });
    installed = await installMockingServer({ mocks: [userHandler], sessions });

    const result = await withMockingContext(
      { tab: { id: TAB_A, revision: 0 }, cookie: cookieFor('Error') },
      fetchUser,
    );

    // Handlers are off by default, so the request reaches the backend; the sync cookie is not used.
    expect(result).toEqual({ status: 200, body: { source: 'real' } });
    warn.mockRestore();
  });

  it('keeps the sync cookie path when the server has no session store', async () => {
    installed = await installMockingServer({ mocks: [userHandler] });

    const result = await withMockingContext(
      { tab: { id: TAB_A, revision: 1 }, cookie: cookieFor('Error') },
      fetchUser,
    );

    expect(result.body).toEqual({ source: 'mock', variant: 'Error' });
  });
});

describe('installMockingServer — loading msw/node', () => {
  /**
   * What Node before 22.12 does with an msw whose CommonJS build needs an
   * ES-only package (msw 2.12 with until-async 3): `require('msw/node')` throws.
   */
  const requireCannotLoadMsw = () => {
    const builtin = process.getBuiltinModule.bind(process);
    return vi.spyOn(process, 'getBuiltinModule').mockImplementation(((id: string) =>
      id === 'node:module'
        ? {
            createRequire: () => () => {
              throw Object.assign(new Error('require() of ES Module until-async not supported.'), {
                code: 'ERR_REQUIRE_ESM',
              });
            },
          }
        : builtin(id)) as typeof process.getBuiltinModule);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads it with import() when require() cannot load it', async () => {
    requireCannotLoadMsw();
    const importModule = vi.fn((specifier: string) => import(specifier));

    const setupServer = await loadSetupServer(importModule);

    expect(importModule).toHaveBeenCalledWith('msw/node');
    const server = setupServer();
    expect(typeof server.listen).toBe('function');
  });

  it('does not import it when require() loads it', async () => {
    const importModule = vi.fn(() => Promise.reject(new Error('not expected')));

    const setupServer = await loadSetupServer(importModule);

    expect(importModule).not.toHaveBeenCalled();
    expect(typeof setupServer).toBe('function');
  });

  it('says what both ways answered when neither can load it', async () => {
    requireCannotLoadMsw();

    const loading = loadSetupServer(() => Promise.reject(new Error("Cannot find package 'msw'")));

    await expect(loading).rejects.toThrow(
      /Could not load "msw\/node".*require\(\) of ES Module until-async not supported.*Cannot find package 'msw'.*installMockingServer\(\{ setupServer \}\)/s,
    );
  });
});
