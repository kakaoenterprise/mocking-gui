// @vitest-environment node
import http from 'node:http';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { HandlerType } from '../../../types/handler';
import { getHandlerKey } from '../../../utils/common/keys';
import { createMockServer } from '../../standalone';
import { withMockingContext } from '../context';
import { installMockingServer } from '../install';

import type { HandlerConfigOption } from '../../../types/config';
import type { InstalledMockingServer } from '../install';
import type { AddressInfo } from 'node:net';

/**
 * Requests with a body and network-error picks in server rendering. The session
 * only decides; the response is built by MSW in this process, so the request the
 * app sent is never consumed before it is let through.
 */

let backend: http.Server;
let API = '';
let createItem: HandlerConfigOption;
let installed: InstalledMockingServer | null = null;
const received: string[] = [];

beforeAll(async () => {
  backend = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => (body += chunk));
    request.on('end', () => {
      received.push(body);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ source: 'real', body }));
    });
  });
  await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve));
  API = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;
  createItem = {
    name: 'Create Item',
    url: `${API}/items`,
    method: 'post',
    responseVariants: [{ name: 'Created', status: 201, body: { source: 'mock' } }],
    responseVariantsFn: async ({ request }) => ({
      name: 'auto',
      status: 201,
      body: { source: 'auto', sent: (await request.json()) as unknown },
    }),
  };
});

afterAll(async () => {
  await new Promise(resolve => backend.close(resolve));
});

afterEach(() => {
  installed?.close();
  installed = null;
  received.length = 0;
});

const openSession = async (
  server: ReturnType<typeof createMockServer>,
  configs: Record<string, unknown> = {},
): Promise<string> => {
  const response = await server.handle(
    new Request('http://mogu.test/__mogu/sessions', {
      method: 'POST',
      body: JSON.stringify({ configs }),
    }),
  );
  return ((await response.json()) as { id: string }).id;
};

const pick = (server: ReturnType<typeof createMockServer>, id: string, body: object) =>
  server.handle(
    new Request(`http://mogu.test/__mogu/sessions/${id}/picks`, {
      method: 'POST',
      body: JSON.stringify({ handler: 'Create Item', ...body }),
    }),
  );

const post = () =>
  fetch(`${API}/items`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'a' }),
  });

describe('installMockingServer — sessions, requests with a body', () => {
  it('lets a POST through with its body when the session has the handler off', async () => {
    const server = createMockServer({ mocks: [createItem] });
    const id = await openSession(server);
    installed = await installMockingServer({ mocks: [createItem], sessions: server });

    const response = await withMockingContext({ sessionId: id }, post);

    expect(await response.json()).toEqual({ source: 'real', body: '{"name":"a"}' });
    expect(received).toEqual(['{"name":"a"}']);
  });

  it('gives the request body to an Auto answer built in this process', async () => {
    const server = createMockServer({ mocks: [createItem] });
    const id = await openSession(server, {
      [getHandlerKey(createItem)]: { active: true, type: HandlerType.AUTO },
    });
    installed = await installMockingServer({ mocks: [createItem], sessions: server });

    const response = await withMockingContext({ sessionId: id }, post);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ source: 'auto', sent: { name: 'a' } });
    expect(received).toEqual([]);
  });

  it('turns a fail pick into a network error of the fetch', async () => {
    const server = createMockServer({ mocks: [createItem] });
    const id = await openSession(server);
    await pick(server, id, { fail: 'network' });
    installed = await installMockingServer({ mocks: [createItem], sessions: server });

    await expect(withMockingContext({ sessionId: id }, post)).rejects.toThrow(TypeError);
    expect(received).toEqual([]);
  });

  it('records what the session decided in its log', async () => {
    const server = createMockServer({ mocks: [createItem] });
    const id = await openSession(server);
    await pick(server, id, { variant: 'Created' });
    installed = await installMockingServer({ mocks: [createItem], sessions: server });

    await withMockingContext({ sessionId: id }, post);
    const log = (await (
      await server.handle(new Request(`http://mogu.test/__mogu/sessions/${id}/log`))
    ).json()) as { entries: { variant: string; status: number; origin: string; source: string }[] };

    expect(log.entries).toEqual([
      expect.objectContaining({
        variant: 'Created',
        status: 201,
        origin: 'server',
        source: 'rule',
      }),
    ]);
  });
});
