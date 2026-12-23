// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  answer,
  ask,
  BASE,
  call,
  handlers,
  manual,
  openSession,
  products,
  scenarios,
  terms,
} from './testkit.test.util';
import { getHandlerKey } from '../../../../utils/common/keys';
import { createMockServer, mountMockServer } from '../../index';
import { TAB_SESSION_TTL_MS } from '../../session';

import type { StandaloneHandler } from '../../types';

/**
 * Cases at the edges of the control API, found by running every documented
 * case of the session store (2026-12-23). Each one used to answer with a 500,
 * a throw at request time, or a state that did not match the answer it gave.
 */

const TAB = '11111111-1111-4111-8111-111111111111';
const PRODUCTS = getHandlerKey(products);
const TERMS = getHandlerKey(terms);

const pathOnly: StandaloneHandler = {
  name: 'Local users',
  url: '/api/users',
  method: 'get',
  responseVariants: [{ name: 'ok', status: 200, body: {} }],
};

const createServer = (extra: readonly StandaloneHandler[] = []) =>
  createMockServer({ mocks: [...handlers, ...extra], scenarios });

const json = async <T = Record<string, unknown>>(response: Response): Promise<T> =>
  (await response.json()) as T;

const detailOf = async (server: ReturnType<typeof createServer>, id: string) =>
  json<{ scenario: string | null; configs: Record<string, unknown>; rules: unknown[] }>(
    await call(server, `/__mogu/sessions/${id}`),
  );

afterEach(() => {
  vi.useRealTimers();
});

describe('matching a url no handler can answer', () => {
  it('passes a non-http url through when a path-only handler is registered', async () => {
    const server = createServer([pathOnly]);
    const id = await openSession(server);

    for (const url of [
      'data:text/plain,hi',
      'blob:nodedata:1234',
      'about:blank',
      'file:///tmp/x',
      // Not http, but with an origin of its own: the path alone would match.
      'ftp://files.example.com/api/users',
      'ws://app.test/api/users',
    ]) {
      expect(server.decide({ method: 'GET', url }, id)).toEqual({
        kind: 'passthrough',
        reason: 'no_handler',
      });
    }
  });

  it('passes a url with a malformed escape through instead of throwing', async () => {
    const server = createServer();
    const id = await openSession(server);

    expect(server.decide({ method: 'GET', url: `${BASE}/v1/products/%E0%A4%A` }, id)).toEqual({
      kind: 'passthrough',
      reason: 'no_handler',
    });
  });

  it('answers /decide for such a url with a passthrough, not a 500', async () => {
    const server = createServer([pathOnly]);
    const id = await openSession(server);

    const response = await call(server, '/__mogu/decide', {
      method: 'POST',
      session: id,
      body: { method: 'GET', url: 'data:text/plain,hi' },
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ kind: 'passthrough', reason: 'no_handler' });
  });
});

describe('whoami and decide', () => {
  it('accept a trailing slash like every other route (an app with trailingSlash redirects to it)', async () => {
    const server = createServer();
    const id = await openSession(server);

    const whoami = await call(server, '/__mogu/whoami/', { session: id });
    const decide = await call(server, '/__mogu/decide/', {
      method: 'POST',
      session: id,
      body: { method: 'GET', url: `${BASE}/v1/products` },
    });

    expect(whoami.status).toBe(200);
    expect(await json(whoami)).toEqual({ id, known: true });
    expect(decide.status).toBe(200);
    expect((await json(decide)).kind).toBe('answer');
  });

  it('answer whoami to a POST too: a page asks that way so the request carries its origin', async () => {
    const server = createServer();

    const answer = await call(server, '/__mogu/whoami', { method: 'POST' });

    expect(answer.status).toBe(200);
    expect(await json(answer)).toEqual({ id: null, known: false });
  });

  it('answer 405 to any other method on whoami', async () => {
    const server = createServer();

    expect((await call(server, '/__mogu/whoami', { method: 'DELETE' })).status).toBe(405);
  });

  it('do not take a tab id for a mock session: a tab session is only the tab’s copy', async () => {
    const server = createServer();
    await call(server, `/__mogu/tabs/${TAB}`, {
      method: 'POST',
      body: { revision: 0, configs: { [PRODUCTS]: manual('empty') } },
    });

    const whoami = await call(server, '/__mogu/whoami', { session: TAB });
    const decision = server.decide({ method: 'GET', url: `${BASE}/v1/products` }, TAB);

    expect(await json(whoami)).toEqual({ id: TAB, known: false });
    expect(decision).toEqual({ kind: 'unknownSession', session: TAB });
  });
});

describe('PUT /sessions/:id/scenario', () => {
  it('changes nothing when the body is refused', async () => {
    const server = createServer();
    const id = await openSession(server);
    await call(server, `/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: { handler: 'products-list', variant: 'error' },
    });
    const before = await detailOf(server, id);

    const response = await call(server, `/__mogu/sessions/${id}/scenario`, {
      method: 'PUT',
      body: { configs: { [PRODUCTS]: manual('empty') }, name: 5 },
    });

    expect(response.status).toBe(400);
    expect(await detailOf(server, id)).toEqual(before);
  });

  it('refuses "name" next to a registered scenario id instead of ignoring it', async () => {
    const server = createServer();
    const id = await openSession(server);

    const response = await call(server, `/__mogu/sessions/${id}/scenario`, {
      method: 'PUT',
      body: { scenario: 'empty-list', name: 'Mine' },
    });

    expect(response.status).toBe(400);
    expect((await detailOf(server, id)).scenario).toBe('basic');
  });
});

describe('POST /sessions with written-out configs', () => {
  it('keeps the scenario name the caller gives, as PUT scenario does', async () => {
    const server = createServer();

    const id = await openSession(server, {
      configs: { [PRODUCTS]: manual('empty') },
      name: 'Errors',
    });

    expect((await detailOf(server, id)).scenario).toBe('Errors');
  });

  it('refuses a delay the timer cannot hold, instead of failing every request later', async () => {
    const server = createServer();

    const response = await call(server, '/__mogu/sessions', {
      method: 'POST',
      body: { configs: { [PRODUCTS]: manual('ok', 2 ** 31) } },
    });

    expect(response.status).toBe(400);
  });
});

describe('picks that could never be built', () => {
  const pick = async (body: Record<string, unknown>) => {
    const server = createServer();
    const id = await openSession(server);
    return call(server, `/__mogu/sessions/${id}/picks`, { method: 'POST', body });
  };

  it('refuses a header name or value a Response cannot carry', async () => {
    const badName = await pick({
      handler: 'products-list',
      response: { status: 200, headers: { 'bad header': 'x' } },
    });
    const badValue = await pick({
      handler: 'products-list',
      response: { status: 200, headers: { 'x-name': '한글' } },
    });

    expect(badName.status).toBe(400);
    expect((await json(badName)).error).toBe('invalid_pick');
    expect(badValue.status).toBe(400);
  });

  it('refuses an inline body nested too deep to be copied or written', async () => {
    let body: unknown = 'leaf';
    for (let depth = 0; depth < 150; depth += 1) body = { child: body };

    const response = await pick({ handler: 'products-list', response: { status: 200, body } });

    // Accepted, it fails later where a session is copied or its answer is
    // written, with a stack overflow the size of which depends on the runtime.
    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe('invalid_pick');
  });

  it('takes an inline body nested as deep as real payloads are', async () => {
    let body: unknown = 'leaf';
    for (let depth = 0; depth < 40; depth += 1) body = depth % 2 ? [body] : { child: body };

    const response = await pick({ handler: 'products-list', response: { status: 200, body } });

    expect(response.status).toBe(201);
  });

  it('refuses a delay the timer cannot hold', async () => {
    const response = await pick({ handler: 'products-list', variant: 'ok', delay: 2 ** 31 });

    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe('invalid_pick');
  });

  it('takes the later of two handlers with the same method and url, as the panel does', async () => {
    const first: StandaloneHandler = {
      name: 'Dup first',
      url: `${BASE}/v1/dup/:id`,
      method: 'get',
      responseVariants: [{ name: 'a', status: 200, body: { from: 'first' } }],
    };
    // Another name for the path parameter is still the same route.
    const second: StandaloneHandler = {
      name: 'Dup second',
      url: `${BASE}/v1/dup/:dupId`,
      method: 'get',
      responseVariants: [{ name: 'b', status: 200, body: { from: 'second' } }],
    };
    const server = createServer([first, second]);
    const id = await openSession(server);
    const send = (body: Record<string, unknown>) =>
      call(server, `/__mogu/sessions/${id}/picks`, { method: 'POST', body });

    const refused = await send({ handler: 'Dup first', variant: 'a' });
    const accepted = await send({ handler: 'Dup second', variant: 'b' });

    // The earlier definition is replaced, so nothing can name it or its variants.
    expect(refused.status).toBe(404);
    expect(accepted.status).toBe(201);
    const response = await answer(server, id, `${BASE}/v1/dup/7`, { handlers: [first, second] });
    expect(await response.json()).toEqual({ from: 'second' });
  });
});

describe('MockServer.update', () => {
  it('takes edited handlers in and keeps the sessions (a dev server reloading a handler file)', async () => {
    const server = createServer();
    const id = await openSession(server);
    const added: StandaloneHandler = {
      name: 'Added later',
      url: `${BASE}/v1/added`,
      method: 'get',
      responseVariants: [{ name: 'ok', status: 200, body: { added: true } }],
    };
    expect(server.decide({ method: 'GET', url: `${BASE}/v1/added` }, id).kind).toBe('passthrough');

    server.update({ mocks: [...handlers, added] });
    const picked = await call(server, `/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: { handler: 'Added later', variant: 'ok' },
    });

    expect(picked.status).toBe(201);
    expect(server.decide({ method: 'GET', url: `${BASE}/v1/added` }, id).kind).toBe('answer');
    // What the session had before is still there.
    expect((await answer(server, id, `${BASE}/v1/terms`)).status).toBe(200);
  });

  describe('a pick made before the handler was edited', () => {
    const editable: StandaloneHandler = {
      name: 'Editable',
      url: `${BASE}/v1/editable`,
      method: 'get',
      responseVariants: [
        { name: 'ok', status: 200, body: {} },
        { name: 'gone', status: 410, body: {} },
      ],
      responseVariantsFn: () => ({ name: 'auto', status: 200 }),
    };
    const edited: StandaloneHandler = {
      name: 'Editable',
      url: `${BASE}/v1/editable`,
      method: 'get',
      responseVariants: [{ name: 'ok', status: 200, body: {} }],
    };
    const target = { method: 'GET', url: `${BASE}/v1/editable` };

    const pickThenEdit = async (pick: Record<string, unknown>) => {
      const server = createServer([editable]);
      const id = await openSession(server);
      const picked = await call(server, `/__mogu/sessions/${id}/picks`, {
        method: 'POST',
        body: { handler: 'Editable', times: 1, ...pick },
      });
      expect(picked.status).toBe(201);
      server.update({ mocks: [...handlers, edited] });
      return { server, id };
    };

    it('lets the request through when the variant it names is gone, and says so in the log', async () => {
      const { server, id } = await pickThenEdit({ variant: 'gone' });

      const decision = server.decide(target, id);
      const log = await json<{ entries: { source: string; variant: string | null }[] }>(
        await call(server, `/__mogu/sessions/${id}/log`),
      );

      // Nothing can build that answer any more: the request reaches the backend,
      // and a log that said "rule" would name an answer nobody gave.
      expect(decision).toEqual({ kind: 'passthrough', reason: 'variant_missing' });
      expect(log.entries.at(-1)).toMatchObject({ source: 'passthrough', variant: null });
    });

    it('does not spend the pick on a request it did not answer', async () => {
      const { server, id } = await pickThenEdit({ variant: 'gone' });

      server.decide(target, id);

      expect((await detailOf(server, id)).rules[0]).toMatchObject({ times: 1, remaining: 1 });
    });

    it('lets the request through when the response function an Auto pick needs is gone', async () => {
      const { server, id } = await pickThenEdit({ auto: true });

      expect(server.decide(target, id)).toEqual({ kind: 'passthrough', reason: 'variant_missing' });
    });

    it('answers again once the handler has the variant back', async () => {
      const { server, id } = await pickThenEdit({ variant: 'gone' });
      server.decide(target, id);

      server.update({ mocks: [...handlers, editable] });

      expect(server.decide(target, id)).toMatchObject({
        kind: 'answer',
        answer: { kind: 'variant', variant: 'gone' },
      });
    });
  });

  it('replaces the scenarios when they are given', async () => {
    const server = createServer();

    server.update({ mocks: handlers, scenarios: [] });

    const response = await call(server, '/__mogu/sessions', {
      method: 'POST',
      body: { scenario: 'basic' },
    });
    expect(response.status).toBe(404);
  });
});

describe('log and wait', () => {
  it('counts a handler’s requests that other traffic pushed out of the log', async () => {
    const server = createServer();
    const id = await openSession(server);
    await ask(server, id, `${BASE}/v1/terms`);
    for (let i = 0; i < 5000; i++) server.decide({ method: 'GET', url: `${BASE}/v1/products` }, id);
    await ask(server, id, `${BASE}/v1/terms`);

    const response = await call(
      server,
      `/__mogu/sessions/${id}/wait?handler=terms-get&count=2&timeout=0`,
    );

    expect(await json(response)).toEqual({ ok: true, count: 2 });
    expect(TERMS).toContain('/v1/terms');
  });

  it('refuses a count no wait could reach', async () => {
    const server = createServer();
    const id = await openSession(server);

    const response = await call(
      server,
      `/__mogu/sessions/${id}/wait?handler=terms-get&count=5001&timeout=0`,
    );

    expect(response.status).toBe(400);
  });

  it('reads an empty "screen" as no filter, like an empty "handler"', async () => {
    const server = createServer();
    const id = await openSession(server);
    await ask(server, id, `${BASE}/v1/terms`);

    const log = await json<{ entries: unknown[] }>(
      await call(server, `/__mogu/sessions/${id}/log?screen=`),
    );

    expect(log.entries).toHaveLength(1);
  });

  it('takes only plain digits for a number in the query', async () => {
    const server = createServer();
    const id = await openSession(server);

    for (const since of ['1e2', '0x10', '+3', '%205']) {
      const response = await call(server, `/__mogu/sessions/${id}/log?since=${since}`);
      expect(response.status, since).toBe(400);
    }
  });
});

describe('tab sessions', () => {
  it('are gone by id after 30 minutes without use, as they are from the list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = createServer();
    await call(server, `/__mogu/tabs/${TAB}`, {
      method: 'POST',
      body: { revision: 0, configs: { [PRODUCTS]: manual('empty') } },
    });
    vi.advanceTimersByTime(TAB_SESSION_TTL_MS + 1);

    const byId = await call(server, `/__mogu/sessions/${TAB}`);
    const from = await call(server, '/__mogu/sessions', { method: 'POST', body: { from: TAB } });

    expect(byId.status).toBe(404);
    expect(from.status).toBe(404);
  });

  it('refuse a revision the cookie and the header could not name', async () => {
    const server = createServer();

    const response = await call(server, `/__mogu/tabs/${TAB}`, {
      method: 'POST',
      body: { revision: 1e15, configs: {} },
    });

    expect(response.status).toBe(400);
  });

  it('drop a delay the timer cannot hold and keep the rest of the state', async () => {
    const server = createServer();

    await call(server, `/__mogu/tabs/${TAB}`, {
      method: 'POST',
      body: { revision: 0, configs: { [PRODUCTS]: manual('empty', 2 ** 31) } },
    });

    const detail = await detailOf(server, TAB);
    expect(detail.configs[PRODUCTS]).toEqual({ active: true, type: 'Manual', variant: 'empty' });
  });
});

describe('mountMockServer — who may call', () => {
  const APP = 'https://app.dev';
  const route = () => mountMockServer(createServer(), { basePath: '/mogu' });
  const get = (headers: Record<string, string>) =>
    route()(new Request(`http://internal:3000/mogu/__mogu/health`, { headers }));

  it('accepts the app’s own page behind a chain of proxies', async () => {
    const response = await get({
      origin: APP,
      host: 'internal:3000',
      'x-forwarded-host': 'app.dev, internal:3000',
    });

    expect(response.status).toBe(200);
  });

  it('refuses a request from another port of the same site that carries no Origin', async () => {
    const response = await get({ host: 'internal:3000', 'sec-fetch-site': 'same-site' });

    expect(response.status).toBe(403);
  });

  it('answers its own refusals in the shape of the control API', async () => {
    const forbidden = await get({ origin: 'https://evil.test', host: 'internal:3000' });
    const outside = await route()(new Request('http://internal:3000/elsewhere'));

    expect(await json(forbidden)).toEqual({
      error: 'cross_origin',
      message: expect.any(String) as string,
    });
    expect(await json(outside)).toEqual({
      error: 'not_found',
      message: expect.any(String) as string,
    });
    expect(forbidden.headers.get('content-type')).toBe('application/json; charset=utf-8');
  });
});
