// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { answer, ask, BASE, productDetail, products } from './testkit.test.util';
import { HandlerType } from '../../../../types/handler';
import { getHandlerKey } from '../../../../utils/common/keys';
import { createMockServer, mountMockServer } from '../../index';

import type { Scenario } from '../../../../types/handler';

const APP = 'http://localhost:3000';

const scenario = (id: string, variant: string): Scenario => ({
  id,
  name: id,
  createdAt: '1970-01-01T00:00:00.000Z',
  configs: {
    [getHandlerKey(products)]: { active: true, type: HandlerType.MANUAL, variant, delay: 0 },
  },
});

const setup = () => {
  const server = createMockServer({
    mocks: [products, productDetail],
    scenarios: [scenario('ok', 'ok'), scenario('error', 'error')],
  });
  const route = mountMockServer(server, { basePath: '/mogu' });
  const createSession = async (name: string): Promise<string> => {
    const response = await route(
      new Request(`${APP}/mogu/__mogu/sessions`, {
        method: 'POST',
        body: JSON.stringify({ scenario: name }),
      }),
    );
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  return { server, route, createSession };
};

describe('mountMockServer', () => {
  it('serves the control API under the base path', async () => {
    const { route } = setup();

    const response = await route(new Request(`${APP}/mogu/__mogu/handlers`));

    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain('products-list');
  });

  it('does not answer mock requests itself, only decides them', async () => {
    const { route, createSession } = setup();
    const id = await createSession('error');

    expect((await route(new Request(`${APP}/mogu/v1/products`))).status).toBe(404);
    expect((await route(new Request(`${APP}/mogu/s/${id}/v1/products`))).status).toBe(404);
  });

  it('accepts a base path with a trailing slash or without the leading one', async () => {
    const server = createMockServer({ mocks: [products] });

    for (const basePath of ['/mogu/', 'mogu']) {
      const route = mountMockServer(server, { basePath });
      expect((await route(new Request(`${APP}/mogu/__mogu/health`))).status).toBe(200);
    }
  });

  it('serves from the root when the base path is "/" or empty', async () => {
    const server = createMockServer({ mocks: [products] });

    for (const basePath of ['/', '']) {
      const route = mountMockServer(server, { basePath });
      expect((await route(new Request(`${APP}/__mogu/health`))).status).toBe(200);
    }
  });

  it('answers 404 for a path outside the base path', async () => {
    const { route } = setup();

    expect((await route(new Request(`${APP}/mogul/__mogu/health`))).status).toBe(404);
    expect((await route(new Request(`${APP}/__mogu/health`))).status).toBe(404);
  });
});

describe('mounted sessions', () => {
  it('decides an absolute backend url for a session made through the route', async () => {
    const { server, createSession } = setup();
    const id = await createSession('error');
    const mocks = [products, productDetail];

    const response = await answer(server, id, `${BASE}/v1/products?q=1`, { handlers: mocks });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: 'INTERNAL' });
    expect(await ask(server, id, `${BASE}/v1/products/abc`, { handlers: mocks })).toBeNull();
  });

  it('records the decision in the log the route serves', async () => {
    const { server, route, createSession } = setup();
    const id = await createSession('ok');
    server.decide({ method: 'GET', url: `${BASE}/v1/products` }, id);

    const log = await route(new Request(`${APP}/mogu/__mogu/sessions/${id}/log`));

    expect(JSON.stringify(await log.json())).toContain('/v1/products');
  });

  describe('cross-origin callers', () => {
    const post = (
      headers: Record<string, string>,
      route: (request: Request) => Promise<Response>,
    ) =>
      route(
        new Request(`${APP}/mogu/__mogu/sessions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ scenario: 'ok' }),
        }),
      );

    it('rejects a call from another website', async () => {
      const { route, server } = setup();

      const response = await post({ origin: 'https://evil.example' }, route);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'cross_origin' });
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
      const list = await server.handle(new Request(`${APP}/__mogu/sessions`));
      expect(JSON.stringify(await list.json())).not.toContain('"scenario":"ok"');
    });

    it('rejects a preflight from another website', async () => {
      const { route } = setup();

      const response = await route(
        new Request(`${APP}/mogu/__mogu/sessions`, {
          method: 'OPTIONS',
          headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
        }),
      );

      expect(response.status).toBe(403);
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
    });

    it('rejects another port of the same machine', async () => {
      const { route } = setup();

      const response = await post(
        { origin: 'http://localhost:3001', host: 'localhost:3000' },
        route,
      );

      expect(response.status).toBe(403);
    });

    it('rejects a cross-site request that carries no Origin', async () => {
      const { route } = setup();

      const response = await route(
        new Request(`${APP}/mogu/__mogu/sessions`, { headers: { 'sec-fetch-site': 'cross-site' } }),
      );

      expect(response.status).toBe(403);
    });

    it("accepts the app's own origin", async () => {
      const { route } = setup();

      expect((await post({ origin: APP }, route)).status).toBe(201);
    });

    it('accepts the host the request was addressed to behind a proxy', async () => {
      const { route } = setup();

      const response = await post(
        { origin: 'https://dev.internal.test', 'x-forwarded-host': 'dev.internal.test' },
        route,
      );

      expect(response.status).toBe(201);
    });

    it('accepts callers without an Origin, such as a test runner', async () => {
      const { route } = setup();

      expect((await post({}, route)).status).toBe(201);
    });
  });
});
