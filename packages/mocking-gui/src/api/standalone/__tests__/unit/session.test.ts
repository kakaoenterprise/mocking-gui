// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  answer,
  ask,
  auto,
  BASE,
  call,
  handlers,
  manual,
  openSession,
  productDetail,
  products,
  scenarioOf,
  scenarios,
} from './testkit.test.util';
import { HandlerType } from '../../../../types/handler';
import { getHandlerKey } from '../../../../utils/common/keys';
import { createMockServer } from '../../server';

import type { HandlerConfigOption } from '../../../../types/config';
import type { LogEntry } from '../../types';

const createServer = () => createMockServer({ mocks: handlers, scenarios });

const logOf = async (server: ReturnType<typeof createServer>, session: string) =>
  (
    (await (await call(server, `/__mogu/sessions/${session}/log`)).json()) as {
      entries: LogEntry[];
    }
  ).entries;

describe('session — unknown and missing sessions', () => {
  it('answers unknown_session, not the real backend, when a handler matches', async () => {
    const response = await answer(createServer(), 'nope', `${BASE}/v1/products`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'unknown_session', session: 'nope' });
  });

  it('lets a request no handler matches through, whatever the session', async () => {
    expect(await ask(createServer(), 'nope', `${BASE}/v1/unknown`)).toBeNull();
  });
});

describe('session — isolation', () => {
  it('keeps concurrent sessions apart', async () => {
    const server = createServer();
    const basic = await openSession(server, { scenario: 'basic' });
    const empty = await openSession(server, { scenario: 'empty-list' });

    const results = await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const session = index % 2 === 0 ? basic : empty;
        const response = await answer(server, session, `${BASE}/v1/products`);
        const body: { items: string[] } = await response.json();
        return { session, count: body.items.length };
      }),
    );

    expect(results.filter(result => result.session === basic).map(r => r.count)).toEqual(
      Array.from({ length: 20 }, () => 2),
    );
    expect(results.filter(result => result.session === empty).map(r => r.count)).toEqual(
      Array.from({ length: 20 }, () => 0),
    );
  });

  it('copies a session with "from" and keeps the copy after the source is deleted', async () => {
    const server = createServer();
    const source = await openSession(server, { scenario: 'empty-list', label: 'source' });
    const copy = await openSession(server, { from: source });

    expect((await call(server, `/__mogu/sessions/${source}`, { method: 'DELETE' })).status).toBe(
      204,
    );
    expect((await answer(server, source, `${BASE}/v1/products`)).status).toBe(404);

    const response = await answer(server, copy, `${BASE}/v1/products`);
    expect(await response.json()).toEqual({ items: [] });

    const detail: { scenario: string; configs: Record<string, unknown> } = await (
      await call(server, `/__mogu/sessions/${copy}`)
    ).json();
    expect(detail.scenario).toBe('empty-list');
    expect(Object.keys(detail.configs)).toEqual([getHandlerKey(products)]);
  });

  it('lays "configs" over the scenario', async () => {
    const server = createServer();
    const session = await openSession(server, {
      scenario: 'basic',
      configs: { [getHandlerKey(products)]: manual('error') },
    });

    const response = await answer(server, session, `${BASE}/v1/products`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: 'INTERNAL' });
  });

  it('starts with every handler off when neither "scenario" nor "from" is given', async () => {
    const server = createServer();
    const session = await openSession(server, {});

    expect(await ask(server, session, `${BASE}/v1/products`)).toBeNull();
  });

  it('validates the session body', async () => {
    const server = createServer();
    const source = await openSession(server);
    const post = (body: Record<string, unknown>) =>
      call(server, '/__mogu/sessions', { method: 'POST', body });

    const both = await post({ scenario: 'basic', from: source });
    expect(both.status).toBe(400);

    const unknownScenario = await post({ scenario: 'missing' });
    expect(unknownScenario.status).toBe(404);
    expect(await unknownScenario.json()).toMatchObject({ error: 'unknown_scenario' });

    const unknownSource = await post({ from: 'missing' });
    expect(unknownSource.status).toBe(404);
    expect(await unknownSource.json()).toMatchObject({ error: 'unknown_session' });

    const unknownKey = await post({ configs: { 'get.https://api.example.com/v1/product': {} } });
    expect(unknownKey.status).toBe(404);
    expect(await unknownKey.json()).toMatchObject({
      error: 'unknown_handler',
      nearest: expect.arrayContaining([products.name]),
    });

    const badConfig = await post({ configs: { [getHandlerKey(products)]: { active: 'yes' } } });
    expect(badConfig.status).toBe(400);

    const unknownField = await post({ scenarioId: 'basic' });
    expect(unknownField.status).toBe(400);
  });
});

describe('session — answers', () => {
  it('answers with the variant of the scenario', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await answer(server, session, `${BASE}/v1/products`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: ['a', 'b'] });
  });

  it('passes path params and the query to an Auto handler', async () => {
    const server = createMockServer({
      mocks: handlers,
      scenarios: [
        scenarioOf('auto', [
          [products, auto()],
          [productDetail, auto()],
        ]),
      ],
    });
    const session = await openSession(server, { scenario: 'auto' });

    const detail = await answer(server, session, `${BASE}/v1/products/agent-7`);
    expect(await detail.json()).toEqual({ slug: 'agent-7' });

    const list = await answer(server, session, `${BASE}/v1/products?q=hello`);
    expect(await list.json()).toEqual({ q: 'hello' });
  });

  it('tells a literal colon path from a path parameter', async () => {
    const server = createServer();
    const session = await openSession(server);

    const compare = await answer(server, session, `${BASE}/v1/products:compare`);
    expect(await compare.json()).toEqual({ compared: true });

    const detail = await answer(server, session, `${BASE}/v1/products/compare`);
    expect(await detail.json()).toEqual({ slug: 'compare' });
  });

  it('prefers rawBody and keeps the variant headers', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await answer(server, session, `${BASE}/v1/terms`);

    expect(await response.text()).toBe('plain terms');
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(response.headers.get('x-terms-version')).toBe('3');
  });

  it('waits for the configured delay', async () => {
    const server = createServer();
    const session = await openSession(server, {
      configs: { [getHandlerKey(products)]: manual('ok', 60) },
    });

    const startedAt = performance.now();
    await answer(server, session, `${BASE}/v1/products`);

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(50);
  });

  it('answers a mocked POST', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await answer(server, session, `${BASE}/v1/runs`, {
      method: 'POST',
      body: { product: 'agent-7' },
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 'run-1' });
  });

  it('counts the requests a handler matched, passed through included', async () => {
    const server = createServer();
    const session = await openSession(server, { scenario: 'empty-list' });

    await answer(server, session, `${BASE}/v1/products`);
    await ask(server, session, `${BASE}/v1/products/off`);
    await ask(server, session, `${BASE}/v1/unknown`);

    const detail: { requests: number } = await (
      await call(server, `/__mogu/sessions/${session}`)
    ).json();
    expect(detail.requests).toBe(2);
  });

  it('lets an error thrown by a response function reach the caller', async () => {
    const broken: HandlerConfigOption = {
      name: 'Broken',
      url: `${BASE}/v1/broken`,
      method: 'get',
      responseVariantsFn: () => {
        throw new Error('boom');
      },
    };
    const server = createMockServer({
      mocks: [broken],
      scenarios: [scenarioOf('broken', [[broken, auto()]])],
    });
    const session = await openSession(server, { scenario: 'broken' });

    await expect(ask(server, session, `${BASE}/v1/broken`, { handlers: [broken] })).rejects.toThrow(
      'boom',
    );
  });
});

describe('session — passthrough', () => {
  const reasonOf = (server: ReturnType<typeof createServer>, session: string, url: string) =>
    server.decide({ method: 'GET', url }, session);

  it('passes through, and records why, when the handler is off', async () => {
    const server = createServer();
    const session = await openSession(server, { scenario: 'empty-list' });

    expect(reasonOf(server, session, `${BASE}/v1/products/agent-7`)).toEqual({
      kind: 'passthrough',
      reason: 'inactive',
    });
    expect(await logOf(server, session)).toEqual([
      expect.objectContaining({
        handler: productDetail.name,
        source: 'passthrough',
        variant: null,
        status: null,
      }),
    ]);
  });

  it('passes through when the stored variant does not exist or the config is Swagger', async () => {
    const server = createServer();
    const missing = await openSession(server, {
      configs: { [getHandlerKey(products)]: manual('gone') },
    });
    const swagger = await openSession(server, {
      configs: {
        [getHandlerKey(products)]: { active: true, type: HandlerType.SWAGGER, variant: '200' },
      },
    });

    expect(reasonOf(server, missing, `${BASE}/v1/products`)).toMatchObject({
      reason: 'variant_missing',
    });
    expect(reasonOf(server, swagger, `${BASE}/v1/products`)).toMatchObject({
      reason: 'swagger_unsupported',
    });
  });

  it('does not record a request no handler matches', async () => {
    const server = createServer();
    const session = await openSession(server);

    expect(reasonOf(server, session, `${BASE}/v1/product`)).toEqual({
      kind: 'passthrough',
      reason: 'no_handler',
    });
    expect(await logOf(server, session)).toEqual([]);
  });
});

describe('session — url matching', () => {
  const variants = [{ name: 'ok', status: 200, body: { ok: true } }];
  const on = (...picked: HandlerConfigOption[]) =>
    scenarioOf(
      's',
      picked.map(handler => [handler, manual('ok')] as const),
    );
  const serve = async (mocks: HandlerConfigOption[]) => {
    const server = createMockServer({ mocks, scenarios: [on(...mocks)] });
    return { server, session: await openSession(server, { scenario: 's' }) };
  };

  it('matches a wildcard-origin handler on any host', async () => {
    const wild: HandlerConfigOption = {
      name: 'wild',
      url: '*/v1/wild/:id',
      method: 'get',
      responseVariants: variants,
    };
    const { server, session } = await serve([wild]);

    const response = await answer(server, session, 'https://any.example.org/v1/wild/1', {
      handlers: [wild],
    });
    expect(response.status).toBe(200);
  });

  it('matches a path-only handler on the request origin', async () => {
    const relative: HandlerConfigOption = {
      name: 'relative',
      url: '/v1/relative',
      method: 'get',
      responseVariants: variants,
    };
    const { server, session } = await serve([relative]);

    const response = await answer(server, session, 'http://localhost:3000/v1/relative', {
      handlers: [relative],
    });
    expect(response.status).toBe(200);
  });

  it('decides each host by its own handler when two hosts share a path', async () => {
    const a: HandlerConfigOption = {
      name: 'a users',
      url: 'https://a.example.com/users',
      method: 'get',
      responseVariants: [{ name: 'ok', status: 200, body: { host: 'a' } }],
    };
    const b: HandlerConfigOption = {
      name: 'b users',
      url: 'https://b.example.com/users',
      method: 'get',
      responseVariants: [{ name: 'ok', status: 200, body: { host: 'b' } }],
    };
    const { server, session } = await serve([a, b]);

    const fromB = await answer(server, session, 'https://b.example.com/users', {
      handlers: [a, b],
    });
    expect(await fromB.json()).toEqual({ host: 'b' });
  });

  it('does not decide for another host with a host-wildcard handler, nor spend its pick', async () => {
    const sub: HandlerConfigOption = {
      name: 'sub users',
      url: 'https://*.example.com/users',
      method: 'get',
      responseVariants: variants,
    };
    const { server, session } = await serve([sub]);
    await call(server, `/__mogu/sessions/${session}/picks`, {
      method: 'POST',
      body: { handler: 'sub users', response: { status: 503 }, times: 1 },
    });

    expect(await ask(server, session, 'https://other.org/users', { handlers: [sub] })).toBeNull();

    const response = await answer(server, session, 'https://api.example.com/users', {
      handlers: [sub],
    });
    expect(response.status).toBe(503);
  });

  it('builds the answer with the later handler when two share a method and url, as the panel does', async () => {
    const first: HandlerConfigOption = {
      name: 'Users list',
      url: `${BASE}/users`,
      method: 'get',
      responseVariants: [{ name: 'Ok', status: 200, body: { items: [1] } }],
    };
    const second: HandlerConfigOption = {
      name: 'Users empty',
      url: `${BASE}/users`,
      method: 'get',
      responseVariants: [{ name: 'Empty', status: 200, body: { items: [] } }],
    };
    const server = createMockServer({ mocks: [first, second] });
    const session = await openSession(server, {});
    await call(server, `/__mogu/sessions/${session}/picks`, {
      method: 'POST',
      body: { handler: 'Users empty', variant: 'Empty' },
    });

    const response = await answer(server, session, `${BASE}/users`, {
      handlers: [first, second],
    });
    expect(await response.json()).toEqual({ items: [] });
  });

  it('matches every method for an "all" handler and only its own method otherwise', async () => {
    const any: HandlerConfigOption = {
      name: 'any',
      url: `${BASE}/v1/any`,
      method: 'all',
      responseVariants: variants,
    };
    const server = createMockServer({ mocks: [any, ...handlers], scenarios: [on(any)] });
    const session = await openSession(server, { scenario: 's' });
    const all = [any, ...handlers];

    expect(
      (await answer(server, session, `${BASE}/v1/any`, { method: 'PUT', handlers: all })).status,
    ).toBe(200);
    expect(
      (await answer(server, session, `${BASE}/v1/any`, { method: 'DELETE', handlers: all })).status,
    ).toBe(200);
    expect(server.decide({ method: 'DELETE', url: `${BASE}/v1/products` }, session)).toEqual({
      kind: 'passthrough',
      reason: 'no_handler',
    });
  });
});

describe('session — control API', () => {
  it('reports health, handlers and scenarios', async () => {
    const server = createServer();
    await openSession(server);

    expect(await (await call(server, '/__mogu/health')).json()).toEqual({
      ok: true,
      handlers: handlers.length,
      scenarios: scenarios.length,
      sessions: 1,
    });

    const listed: Record<string, unknown>[] = await (await call(server, '/__mogu/handlers')).json();
    expect(listed[0]).toEqual({
      name: products.name,
      description: 'products-list',
      method: 'GET',
      url: `${BASE}/v1/products`,
      key: getHandlerKey(products),
      variants: ['ok', 'empty', 'error'],
      auto: true,
    });

    expect(await (await call(server, '/__mogu/scenarios')).json()).toEqual([
      { id: 'basic', name: 'basic', description: null },
      { id: 'empty-list', name: 'empty-list', description: null },
    ]);
  });

  it('returns how to attach to a new session', async () => {
    const server = createServer();

    const response = await call(server, '/__mogu/sessions', {
      method: 'POST',
      body: { scenario: 'basic', label: 'capture-1' },
    });
    const created: { id: string } = await response.json();

    expect(response.status).toBe(201);
    expect(created.id).toMatch(/^[0-9a-f]{12}$/);
    expect(created).toEqual({
      id: created.id,
      label: 'capture-1',
      scenario: 'basic',
      header: { name: 'x-mogu-session', value: created.id },
      cookie: { name: 'mogu_session', value: created.id },
    });
  });

  it('answers 404 for an unknown control path, a mock path, and 405 for a wrong method', async () => {
    const server = createServer();

    expect((await call(server, '/__mogu/nope')).status).toBe(404);
    expect((await call(server, '/v1/products')).status).toBe(404);
    expect((await call(server, '/__mogu/handlers', { method: 'POST', body: {} })).status).toBe(405);
  });
});
