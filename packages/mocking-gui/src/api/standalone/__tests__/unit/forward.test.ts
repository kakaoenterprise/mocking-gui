// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { BASE, call, handlers, openSession, scenarios } from './testkit.test.util';
import { createMockServer } from '../../index';

/**
 * `whoami` and `respond`: what a page inside a session uses. The page does not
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

describe('/__mogu/respond', () => {
  const forward = (server: ReturnType<typeof setup>, url: string, init: RequestInit = {}) =>
    server.handle(
      new Request(`${HOST}/__mogu/respond`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), 'x-mogu-url': url },
      }),
    );

  it('answers the original request from the session of the caller', async () => {
    const server = setup();
    const id = await openSession(server);
    const direct = await server.respond(new Request(`${BASE}/v1/products`), id);

    const response = await forward(server, `${BASE}/v1/products`, {
      headers: { cookie: `mogu_session=${id}` },
    });

    expect(response.status).toBe(direct?.status);
    expect(await response.text()).toBe(await direct?.text());
    expect(response.headers.has('x-mogu-passthrough')).toBe(false);
  });

  it('tells the browser to send the request itself when no mock applies', async () => {
    const server = setup();
    const id = await openSession(server);

    const response = await forward(server, `${BASE}/not-mocked`, {
      headers: { 'x-mogu-session': id },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('x-mogu-passthrough')).toBe('1');
  });

  it('keeps the method and the body of the original request', async () => {
    const server = setup();
    const id = await openSession(server);
    await call(server, `/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: { handler: 'products-list', variant: 'ok' },
    });

    const wrongMethod = await forward(server, `${BASE}/v1/products`, {
      method: 'POST',
      body: '{}',
      headers: { 'x-mogu-session': id },
    });

    expect(wrongMethod.headers.get('x-mogu-passthrough')).toBe('1');
  });

  it('rejects a call without a session or without the original url', async () => {
    const server = setup();
    const id = await openSession(server);

    const noSession = await forward(server, `${BASE}/v1/products`);
    const noUrl = await server.handle(
      new Request(`${HOST}/__mogu/respond`, { headers: { 'x-mogu-session': id } }),
    );

    expect(noSession.status).toBe(400);
    expect(((await noSession.json()) as { error: string }).error).toBe('session_required');
    expect(noUrl.status).toBe(400);
  });

  it('answers unknown_session for a stale session when a handler matches', async () => {
    const server = setup();

    const response = await forward(server, `${BASE}/v1/products`, {
      headers: { cookie: 'mogu_session=gone' },
    });

    expect(response.status).toBe(404);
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
