// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { BASE, call, handlers, openSession, scenarios } from './testkit.test.util';
import { answerFromDecision } from '../../decision';
import { createMockServer } from '../../index';

/**
 * `whoami` and `decide`: what a page inside a session uses. The page does not
 * know its session id; the server reads it from the header or cookie.
 */

const HOST = 'http://app.test';

const setup = () => createMockServer({ mocks: handlers, scenarios });

const firstScenario = scenarios[0].id;

describe('GET /__mogu/whoami', () => {
  it('names the session carried in the cookie or the header', async () => {
    const server = setup();
    const id = await openSession(server);

    const byCookie = await server.handle(
      new Request(`${HOST}/__mogu/whoami`, { headers: { cookie: `a=1; mogu_session=${id}` } }),
    );
    const byHeader = await server.handle(
      new Request(`${HOST}/__mogu/whoami`, { headers: { 'x-mogu-session': id } }),
    );

    expect(await byCookie.json()).toEqual({ id, known: true });
    expect(await byHeader.json()).toEqual({ id, known: true });
  });

  it('answers id null without a session and known false for a stale one', async () => {
    const server = setup();

    const none = await server.handle(new Request(`${HOST}/__mogu/whoami`));
    const stale = await server.handle(
      new Request(`${HOST}/__mogu/whoami`, { headers: { cookie: 'mogu_session=gone' } }),
    );

    expect(await none.json()).toEqual({ id: null, known: false });
    expect(await stale.json()).toEqual({ id: 'gone', known: false });
  });
});

describe('POST /__mogu/decide', () => {
  const ask = (
    server: ReturnType<typeof setup>,
    body: unknown,
    headers: Record<string, string> = {},
    method = 'POST',
  ) =>
    server.handle(
      new Request(`${HOST}/__mogu/decide`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: method === 'GET' ? undefined : JSON.stringify(body),
      }),
    );

  const pick = (server: ReturnType<typeof setup>, id: string, body: object) =>
    call(server, `/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: { handler: 'products-detail', ...body },
    });

  it("answers with the decision of the caller's session, never with a response", async () => {
    const server = setup();
    const id = await openSession(server);
    await pick(server, id, { variant: 'notFound', delay: 30 });

    const response = await ask(
      server,
      { method: 'GET', url: `${BASE}/v1/products/abc?x=1` },
      { cookie: `mogu_session=${id}` },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: 'answer',
      key: 'get.https://api.example.com/v1/products/:slug',
      params: { slug: 'abc' },
      answer: { kind: 'variant', variant: 'notFound' },
      delay: 30,
    });
  });

  it('decides fail and written-out answers as plain data', async () => {
    const server = setup();
    const id = await openSession(server);
    await pick(server, id, { fail: 'network' });
    const failed = await ask(
      server,
      { method: 'GET', url: `${BASE}/v1/products/a` },
      { 'x-mogu-session': id },
    );

    await pick(server, id, { response: { status: 418, body: { tea: true } } });
    const inline = await ask(
      server,
      { method: 'GET', url: `${BASE}/v1/products/a` },
      { 'x-mogu-session': id },
    );

    expect(((await failed.json()) as { answer: unknown }).answer).toEqual({ kind: 'fail' });
    expect(((await inline.json()) as { answer: unknown }).answer).toEqual({
      kind: 'response',
      response: { status: 418, body: { tea: true } },
    });
  });

  it('tells the page to send the request itself when no mock applies', async () => {
    const server = setup();
    const id = await openSession(server, {});

    const unmatched = await ask(
      server,
      { method: 'GET', url: `${BASE}/not-mocked` },
      { 'x-mogu-session': id },
    );
    const off = await ask(
      server,
      { method: 'GET', url: `${BASE}/v1/products` },
      { 'x-mogu-session': id },
    );
    const wrongMethod = await ask(
      server,
      { method: 'POST', url: `${BASE}/v1/products` },
      { 'x-mogu-session': id },
    );

    expect(await unmatched.json()).toEqual({ kind: 'passthrough', reason: 'no_handler' });
    expect(await off.json()).toEqual({ kind: 'passthrough', reason: 'inactive' });
    expect(await wrongMethod.json()).toEqual({ kind: 'passthrough', reason: 'no_handler' });
  });

  it('records the decision in the log as a browser request', async () => {
    const server = setup();
    const id = await openSession(server);
    await pick(server, id, { variant: 'notFound' });

    await ask(server, { method: 'get', url: `${BASE}/v1/products/a` }, { 'x-mogu-session': id });
    const log = (await (await call(server, `/__mogu/sessions/${id}/log`)).json()) as {
      entries: Record<string, unknown>[];
    };

    expect(log.entries).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: '/v1/products/a',
        variant: 'notFound',
        status: 404,
        source: 'rule',
        origin: 'browser',
      }),
    ]);
  });

  it('answers unknownSession for a stale session when a handler matches', async () => {
    const server = setup();

    const response = await ask(
      server,
      { method: 'GET', url: `${BASE}/v1/products` },
      { cookie: 'mogu_session=gone' },
    );

    expect(await response.json()).toEqual({ kind: 'unknownSession', session: 'gone' });
  });

  it('rejects a call without a session, without the original url, or not a POST', async () => {
    const server = setup();
    const id = await openSession(server);

    const noSession = await ask(server, { method: 'GET', url: `${BASE}/v1/products` });
    const noUrl = await ask(server, { method: 'GET' }, { 'x-mogu-session': id });
    const relative = await ask(
      server,
      { method: 'GET', url: '/v1/products' },
      { 'x-mogu-session': id },
    );
    const get = await ask(server, null, { 'x-mogu-session': id }, 'GET');

    expect(noSession.status).toBe(400);
    expect(((await noSession.json()) as { error: string }).error).toBe('session_required');
    expect(noUrl.status).toBe(400);
    expect(relative.status).toBe(400);
    expect(get.status).toBe(405);
  });
});

describe('answerFromDecision', () => {
  it('does not consume the request it lets through', async () => {
    const server = setup();
    const id = await openSession(server, {});
    const request = new Request(`${BASE}/v1/runs`, { method: 'POST', body: '{"a":1}' });

    const decision = server.decide({ method: 'POST', url: request.url }, id);

    expect(await answerFromDecision(decision, () => undefined, request)).toBeNull();
    expect(request.bodyUsed).toBe(false);
    expect(await request.text()).toBe('{"a":1}');
  });
});

describe('PUT /__mogu/sessions/:id/scenario with configs', () => {
  it('applies a scenario written out by the caller and clears picks', async () => {
    const server = setup();
    const id = await openSession(server);
    await call(server, `/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: { handler: 'products-list', variant: 'error' },
    });
    const detail = async () =>
      (await (await call(server, `/__mogu/sessions/${id}`)).json()) as {
        scenario: string | null;
        configs: Record<string, unknown>;
        rules: unknown[];
      };
    const key = Object.keys(scenarios[0].configs)[0];

    const response = await call(server, `/__mogu/sessions/${id}/scenario`, {
      method: 'PUT',
      body: { configs: { [key]: scenarios[0].configs[key] }, name: 'inline' },
    });

    expect(response.status).toBe(200);
    const after = await detail();
    expect(after.scenario).toBe('inline');
    expect(Object.keys(after.configs)).toEqual([key]);
    expect(after.rules).toEqual([]);
  });

  it('rejects scenario and configs together, and an unknown handler key', async () => {
    const server = setup();
    const id = await openSession(server);

    const both = await call(server, `/__mogu/sessions/${id}/scenario`, {
      method: 'PUT',
      body: { scenario: firstScenario, configs: {} },
    });
    const unknown = await call(server, `/__mogu/sessions/${id}/scenario`, {
      method: 'PUT',
      body: { configs: { 'get./nope': { active: true, type: 'Manual', variant: 'x' } } },
    });

    expect(both.status).toBe(400);
    expect(unknown.status).toBe(404);
  });
});
