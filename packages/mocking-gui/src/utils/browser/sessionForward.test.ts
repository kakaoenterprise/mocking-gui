// @vitest-environment node
import { getResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionForwardHandlers, probeSession } from './sessionForward';

import type { HandlerState } from '../../types/handler';

/**
 * A page inside a session hands every request a handler matches to the app's
 * mock server. `fetch` is stubbed: what matters is what is sent and how the
 * answer is turned into a worker response.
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
  },
];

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
  it('sends the matched request to the mock server with the original url', async () => {
    const calls = stubFetch(() => Response.json({ from: 'session' }, { status: 418 }));
    const forwardHandlers = createSessionForwardHandlers(handlers, '/mogu/');

    const response = await getResponse(
      forwardHandlers,
      new Request(`${API}/user/7?x=1`, { headers: { authorization: 'Bearer t' } }),
    );

    expect(response?.status).toBe(418);
    expect(await response?.json()).toEqual({ from: 'session' });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe('/mogu/__mogu/respond');
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers.get('x-mogu-url')).toBe(`${API}/user/7?x=1`);
    expect(calls[0].headers.get('authorization')).toBe('Bearer t');
    // Marked so the worker does not intercept the forwarded request itself.
    expect(calls[0].headers.get('accept')).toContain('msw/passthrough');
  });

  it('keeps the method and the body', async () => {
    const calls = stubFetch(() => new Response(null, { status: 201 }));
    const forwardHandlers = createSessionForwardHandlers(handlers, '/mogu');

    await getResponse(
      forwardHandlers,
      new Request(`${API}/user`, { method: 'POST', body: JSON.stringify({ name: 'a' }) }),
    );

    expect(calls[0].method).toBe('POST');
    expect(await calls[0].json()).toEqual({ name: 'a' });
  });

  it('lets the request through when the session has no mock for it', async () => {
    stubFetch(() => new Response(null, { status: 204, headers: { 'x-mogu-passthrough': '1' } }));
    const forwardHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(forwardHandlers, new Request(`${API}/user/7`));

    expect(response?.headers.get('x-msw-intention')).toBe('passthrough');
  });

  it('does not touch a request no handler matches', async () => {
    const calls = stubFetch(() => new Response('{}'));
    const forwardHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(forwardHandlers, new Request(`${API}/other`));

    expect(response).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('answers with a network error when the mock server cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const forwardHandlers = createSessionForwardHandlers(handlers, '/mogu');

    const response = await getResponse(forwardHandlers, new Request(`${API}/user/7`));

    expect(response?.type).toBe('error');
  });
});

describe('probeSession', () => {
  it('returns the id of a known session', async () => {
    const calls = stubFetch(() => Response.json({ id: 'abc', known: true }));

    expect(await probeSession('http://app.test/mogu/')).toBe('abc');
    expect(calls[0].url).toBe('http://app.test/mogu/__mogu/whoami');
  });

  it('returns null without a session, for a stale one, and when the server is not mounted', async () => {
    stubFetch(() => Response.json({ id: null, known: false }));
    expect(await probeSession('http://app.test/mogu')).toBeNull();

    stubFetch(() => Response.json({ id: 'gone', known: false }));
    expect(await probeSession('http://app.test/mogu')).toBeNull();

    stubFetch(() => new Response('<html>not found</html>', { status: 404 }));
    expect(await probeSession('http://app.test/mogu')).toBeNull();

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(await probeSession('http://app.test/mogu')).toBeNull();
  });
});
