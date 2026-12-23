// @vitest-environment node
import { getResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionForwardHandlers, probeSession } from './sessionForward';

import type { HandlerState } from '../../types/handler';

/**
 * A page inside a session asks the app's mock server how its session answers
 * every request a handler matches, and builds that answer itself. `fetch` is
 * stubbed: what matters is what is sent and how the decision becomes a worker
 * response.
 */

const API = 'https://api.example.com';

const handlers: HandlerState[] = [
  {
    name: 'Get User',
    url: `${API}/user/:id`,
    method: 'get',
    responseVariants: [{ name: 'Success', status: 200, body: {} }],
  },
  {
    name: 'Create User',
    url: `${API}/user`,
    method: 'post',
    responseVariants: [{ name: 'Created', status: 201, body: {} }],
    responseVariantsFn: async ({ request }) => ({
      name: 'auto',
      status: 201,
      body: { echoed: (await request.json()) as unknown },
    }),
  },
];

const KEY_GET = `get.${API}/user/:id`;
const KEY_POST = `post.${API}/user`;

const decided = (decision: unknown) => () => Response.json(decision);

const stubFetch = (answer: () => Response | Promise<Response>) => {
  const calls: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return answer();
  });
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSessionForwardHandlers', () => {
  it('asks the mock server with the method and url only, then builds the answer itself', async () => {
    const calls = stubFetch(
      decided({
        kind: 'answer',
        key: KEY_GET,
        params: { id: '7' },
        answer: { kind: 'variant', variant: 'Success' },
      }),
    );
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu/');

    const response = await getResponse(
      sessionHandlers,
      new Request(`${API}/user/7?x=1`, { headers: { authorization: 'Bearer t' } }),
    );

    expect(response?.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe('/mogu/__mogu/decide');
    expect(calls[0].method).toBe('POST');
    expect(await calls[0].json()).toEqual({ method: 'GET', url: `${API}/user/7?x=1` });
    expect(calls[0].headers.get('authorization')).toBeNull();
    // Marked so the worker does not intercept the call itself.
    expect(calls[0].headers.get('accept')).toContain('msw/passthrough');
  });

  it('keeps the request body in the page and gives it to an Auto answer', async () => {
    const calls = stubFetch(
      decided({ kind: 'answer', key: KEY_POST, params: {}, answer: { kind: 'auto' } }),
    );
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(
      sessionHandlers,
      new Request(`${API}/user`, { method: 'POST', body: JSON.stringify({ name: 'a' }) }),
    );

    expect(await calls[0].json()).toEqual({ method: 'POST', url: `${API}/user` });
    expect(response?.status).toBe(201);
    expect(await response?.json()).toEqual({ echoed: { name: 'a' } });
  });

  it('lets the request through, body intact, when the session has no mock for it', async () => {
    stubFetch(decided({ kind: 'passthrough', reason: 'inactive' }));
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');
    const request = new Request(`${API}/user`, { method: 'POST', body: '{"name":"a"}' });

    const response = await getResponse(sessionHandlers, request);

    expect(response?.headers.get('x-msw-intention')).toBe('passthrough');
    expect(request.bodyUsed).toBe(false);
  });

  it('answers a fail decision with a network error, not an HTTP status', async () => {
    stubFetch(decided({ kind: 'answer', key: KEY_GET, params: {}, answer: { kind: 'fail' } }));
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(sessionHandlers, new Request(`${API}/user/7`));

    expect(response?.type).toBe('error');
  });

  it('answers unknown_session when the server no longer knows the session', async () => {
    stubFetch(decided({ kind: 'unknownSession', session: 'gone' }));
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(sessionHandlers, new Request(`${API}/user/7`));

    expect(response?.status).toBe(404);
    expect(((await response?.json()) as { error: string }).error).toBe('unknown_session');
  });

  it('shows the page a refusal of the mock server as it is', async () => {
    stubFetch(() => Response.json({ error: 'session_required' }, { status: 400 }));
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(sessionHandlers, new Request(`${API}/user/7`));

    expect(response?.status).toBe(400);
  });

  it('does not touch a request no handler matches', async () => {
    const calls = stubFetch(() => new Response('{}'));
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(sessionHandlers, new Request(`${API}/other`));

    expect(response).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('answers with a network error when the mock server cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const sessionHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(sessionHandlers, new Request(`${API}/user/7`));

    expect(response?.type).toBe('error');
  });
});

describe('probeSession', () => {
  it('returns the id of a known session', async () => {
    const calls = stubFetch(() => Response.json({ id: 'abc', known: true }));

    expect(await probeSession('http://app.test/mogu/')).toEqual({
      id: 'abc',
      known: true,
      mounted: true,
    });
    expect(calls[0].url).toBe('http://app.test/mogu/__mogu/whoami');
  });

  it('marks the request so the page’s worker lets it through without reporting it', async () => {
    const calls = stubFetch(() => Response.json({ id: null, known: false }));

    await probeSession('http://app.test/mogu');

    // No handler is installed yet when the page asks; unmarked, a worker started
    // with `onUnhandledRequest: 'error'` would answer 500 in place of the server.
    expect(new Headers(calls[0].headers).get('accept')).toContain('msw/passthrough');
  });

  it('has no id without a session, and tells when the server is not mounted', async () => {
    const noSession = { id: null, known: false, mounted: true };
    const notMounted = { id: null, known: false, mounted: false };
    stubFetch(() => Response.json({ id: null, known: false }));
    expect(await probeSession('http://app.test/mogu')).toEqual(noSession);

    stubFetch(() => new Response('<html>not found</html>', { status: 404 }));
    expect(await probeSession('http://app.test/mogu')).toEqual(notMounted);

    // An app route that answers JSON of its own is not the mock server.
    stubFetch(() => Response.json({ ok: true }));
    expect(await probeSession('http://app.test/mogu')).toEqual(notMounted);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(await probeSession('http://app.test/mogu')).toEqual(notMounted);
  });

  it('gives up and runs without a session when whoami does not answer in time', async () => {
    // A route held by a proxy: the request never settles unless it is aborted.
    vi.stubGlobal(
      'fetch',
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const startedAt = performance.now();
    expect(await probeSession('http://app.test/mogu', { timeoutMs: 40 })).toEqual({
      id: null,
      known: false,
      mounted: false,
    });

    expect(performance.now() - startedAt).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('did not answer within 40 ms');
    warn.mockRestore();
  });
});

describe('probeSession edge cases', () => {
  const whoami = (answers: Record<string, () => Response>) => {
    const calls: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push(request);
      return answers[request.method]();
    });
    return calls;
  };
  const refused = () => Response.json({ error: 'cross_origin' }, { status: 403 });

  it('keeps the id of a session the server no longer knows, so the page is not answered by the real backend', async () => {
    stubFetch(() => Response.json({ id: 'gone', known: false }));

    // The server answers such a page's requests with `404 unknown_session`; a
    // page that dropped the id would send them to the real backend instead.
    expect(await probeSession('http://app.test/mogu')).toEqual({
      id: 'gone',
      known: false,
      mounted: true,
    });
  });

  it('asks with a POST: it carries `Origin`, so the answer also tells that the server takes this page’s writes', async () => {
    const calls = stubFetch(() => Response.json({ id: null, known: false }));

    await probeSession('http://app.test/mogu');

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
  });

  it('stays on the sync cookie, with a warning, when the server refuses the page’s origin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = whoami({
      POST: refused,
      GET: () => Response.json({ id: null, known: false }),
    });

    // A proxy that rewrites `Host`: a GET (no `Origin`) passes, every write is refused.
    expect(await probeSession('http://app.test/mogu')).toEqual({
      id: null,
      known: false,
      mounted: false,
    });
    expect(calls.map(call => call.method)).toEqual(['POST', 'GET']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('X-Forwarded-Host'));
    warn.mockRestore();
  });

  it('does not blame a proxy for a 403 that is not the mock server’s own refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The app's own middleware refuses the POST (auth, CSRF): still not usable, but not a Host problem.
    whoami({
      POST: () => new Response('Forbidden', { status: 403 }),
      GET: () => Response.json({ id: null, known: false }),
    });

    expect((await probeSession('http://app.test/mogu')).mounted).toBe(false);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('X-Forwarded-Host'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('403'));
    warn.mockRestore();
  });

  it('says nothing when the read after a refusal finds no mock server either', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    whoami({ POST: refused, GET: () => new Response('not found', { status: 404 }) });

    expect((await probeSession('http://app.test/mogu')).mounted).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('warns about the time limit when it passes while the answer is still being read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The headers arrived, the body never ends: reading it fails with the timeout.
    vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    }));

    const answer = await probeSession('http://app.test/mogu', { timeoutMs: 40 });

    expect(answer.mounted).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not answer within 40 ms'));
    warn.mockRestore();
  });

  it('keeps what the read after a refusal says about the session', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    whoami({ POST: refused, GET: () => Response.json({ id: 'gone', known: false }) });

    expect(await probeSession('http://app.test/mogu')).toEqual({
      id: 'gone',
      known: false,
      mounted: true,
    });
    warn.mockRestore();
  });

  it('waits `timeoutMs` in all, not once per request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (new Request(input).method === 'POST') {
        return new Promise(resolve => setTimeout(() => resolve(refused()), 150));
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    });

    const startedAt = performance.now();
    const answer = await probeSession('http://app.test/mogu', { timeoutMs: 200 });

    // The POST took 150 ms of the 200: the GET gets what is left, not 200 more.
    expect(answer.mounted).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(300);
    warn.mockRestore();
  });

  it('keeps the session of a page whose origin is refused, so its requests show the refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    whoami({ POST: refused, GET: () => Response.json({ id: 'abc', known: true }) });

    expect(await probeSession('http://app.test/mogu')).toEqual({
      id: 'abc',
      known: true,
      mounted: true,
    });
    warn.mockRestore();
  });

  it('reads `mogu` as `/mogu` from a nested page, and the empty string as the root', async () => {
    vi.stubGlobal('location', { href: 'http://app.test/shop/items/1', origin: 'http://app.test' });
    const calls = stubFetch(() => Response.json({ id: null, known: false }));

    await probeSession('mogu');
    await probeSession('');

    expect(calls.map(call => call.url)).toEqual([
      'http://app.test/mogu/__mogu/whoami',
      'http://app.test/__mogu/whoami',
    ]);
  });
});
