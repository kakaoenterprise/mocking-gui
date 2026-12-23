// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createSession, MockSessionError } from './client';
import { HandlerType } from '../../types/handler';
import { getHandlerKey } from '../../utils/common/keys';
import { defineRegistry, defineScenario } from '../scenario';
import { createMockServer, mountMockServer } from '../standalone';
import { answerFromDecision } from '../standalone/decision';

import type { HandlerConfigOption } from '../../types/config';
import type { Scenario } from '../../types/handler';

/**
 * The client talks HTTP to the app's mounted mock server. Here `fetch` is routed
 * straight into a mounted server, so the real control API answers.
 */

const ORIGIN = 'http://localhost:3000';
const API = 'https://api.example.com';

const user: HandlerConfigOption = {
  name: 'Get User',
  url: `${API}/user/:id`,
  method: 'get',
  responseVariants: [
    { name: 'Success', status: 200, body: { ok: true } },
    { name: 'Error', status: 400, body: { ok: false } },
  ],
};

const registered: Scenario = {
  id: 'registered',
  name: 'registered',
  createdAt: '1970-01-01T00:00:00.000Z',
  configs: {
    [getHandlerKey(user)]: { active: true, type: HandlerType.MANUAL, variant: 'Success', delay: 0 },
  },
};

const setup = () => {
  const server = createMockServer({ mocks: [user], scenarios: [registered] });
  const route = mountMockServer(server, { basePath: '/mogu' });
  const fetchIntoApp: typeof fetch = (input, init) => route(new Request(input, init));
  const ask = async (id: string) => {
    const request = new Request(`${API}/user/1`);
    const decision = server.decide({ method: 'GET', url: request.url }, id);
    const response = await answerFromDecision(decision, () => user, request);
    return response ? response.status : null;
  };
  return { server, fetchIntoApp, ask };
};

const registry = defineRegistry([user]);
const failing = defineScenario('failing', [registry.pick('Get User', 'Error')]);

describe('createSession', () => {
  it('creates a session and writes its cookie for the app origin', async () => {
    const { fetchIntoApp } = setup();
    const addCookies = vi.fn(async () => undefined);

    const session = await createSession(
      { addCookies },
      { origin: `${ORIGIN}/`, fetch: fetchIntoApp },
    );

    expect(session.id).toMatch(/^[0-9a-f]{12}$/);
    expect(addCookies).toHaveBeenCalledWith([
      { name: 'mogu_session', value: session.id, url: ORIGIN },
    ]);
    expect(session.cookie).toEqual({ name: 'mogu_session', value: session.id });
    expect(session.header).toEqual({ name: 'x-mogu-session', value: session.id });
  });

  it('uses setCookies when the driver has no addCookies', async () => {
    const { fetchIntoApp } = setup();
    const setCookies = vi.fn(async () => undefined);

    const session = await createSession({ setCookies }, { origin: ORIGIN, fetch: fetchIntoApp });

    expect(setCookies).toHaveBeenCalledWith([
      { name: 'mogu_session', value: session.id, url: ORIGIN },
    ]);
  });

  it('starts from a scenario built with defineScenario, or from a registered id', async () => {
    const { fetchIntoApp, ask } = setup();

    const inline = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: failing,
    });
    const byId = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });
    const empty = await createSession(null, { origin: ORIGIN, fetch: fetchIntoApp });

    expect(await ask(inline.id)).toBe(400);
    expect(await ask(byId.id)).toBe(200);
    expect(await ask(empty.id)).toBeNull();
  });

  it('apply replaces the state and clears picks', async () => {
    const { fetchIntoApp, ask } = setup();
    const session = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });
    await session.pick('Get User', 'Error');
    expect(await ask(session.id)).toBe(400);

    await session.apply('registered');
    expect(await ask(session.id)).toBe(200);

    await session.apply(failing);
    expect(await ask(session.id)).toBe(400);
  });

  it('pick applies from the next request and clearPicks goes back to the scenario', async () => {
    const { fetchIntoApp, ask } = setup();
    const session = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });

    const { ruleId } = await session.pick('Get User', { variant: 'Error', times: 1 });

    expect(ruleId).toBeTruthy();
    expect(await ask(session.id)).toBe(400);
    expect(await ask(session.id)).toBe(200);

    await session.pick('Get User', 'Error');
    await session.clearPicks();
    expect(await ask(session.id)).toBe(200);
  });

  it('keeps two sessions apart', async () => {
    const { fetchIntoApp, ask } = setup();
    const a = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });
    const b = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });

    await a.pick('Get User', 'Error');

    expect(await ask(a.id)).toBe(400);
    expect(await ask(b.id)).toBe(200);
  });

  it('reads the log and waits for a request', async () => {
    const { fetchIntoApp, ask } = setup();
    const session = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });

    const waiting = session.waitFor('Get User', { count: 1, timeout: 2000 });
    await ask(session.id);

    expect(await waiting).toEqual({ ok: true, count: 1 });
    const log = await session.log();
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ handler: 'Get User', variant: 'Success', status: 200 });
    expect((await session.log({ since: log.lastSeq })).entries).toHaveLength(0);
  });

  it('close deletes the session, after which it is unknown', async () => {
    const { fetchIntoApp, ask } = setup();
    const session = await createSession(null, {
      origin: ORIGIN,
      fetch: fetchIntoApp,
      scenario: 'registered',
    });

    await session.close();

    expect(await ask(session.id)).toBe(404);
    await expect(session.pick('Get User', 'Error')).rejects.toMatchObject({
      name: 'MockSessionError',
      status: 404,
      code: 'unknown_session',
    });
  });

  it('reports an unknown handler or scenario with the server message', async () => {
    const { fetchIntoApp } = setup();
    const session = await createSession(null, { origin: ORIGIN, fetch: fetchIntoApp });

    await expect(session.pick('Nope', 'Error')).rejects.toBeInstanceOf(MockSessionError);
    await expect(session.apply('missing')).rejects.toMatchObject({ code: 'unknown_scenario' });
  });

  it('tells the nearest handler names and the variants a handler has', async () => {
    const { fetchIntoApp } = setup();
    const session = await createSession(null, { origin: ORIGIN, fetch: fetchIntoApp });

    await expect(session.pick('Get Usr', 'Success')).rejects.toThrow(/Get User/);
    await expect(session.pick('Get User', 'Ok')).rejects.toThrow(/Success, Error/);
  });

  it('closes a session that is already gone without an error, so cleanup can run twice', async () => {
    const { fetchIntoApp } = setup();
    const session = await createSession(null, { origin: ORIGIN, fetch: fetchIntoApp });

    await session.close();

    await expect(session.close()).resolves.toBeUndefined();
  });

  it('does not leave a session on the server when the driver refuses the cookie', async () => {
    const { server, fetchIntoApp } = setup();
    const addCookies = vi.fn(async () => {
      throw new Error('context closed');
    });

    await expect(
      createSession({ addCookies }, { origin: ORIGIN, fetch: fetchIntoApp }),
    ).rejects.toThrow('context closed');

    const health = await server.handle(new Request(`${ORIGIN}/__mogu/health`));
    expect(((await health.json()) as { sessions: number }).sessions).toBe(0);
  });

  it('applies a scenario without a name, as creating a session from it does', async () => {
    const { fetchIntoApp, ask } = setup();
    const session = await createSession(null, { origin: ORIGIN, fetch: fetchIntoApp });

    await session.apply({ ...failing, name: '' });

    expect(await ask(session.id)).toBe(400);
  });

  it('explains an answer that is not a mock server’s, such as an app’s fallback page', async () => {
    const html: typeof fetch = async () =>
      new Response('<!doctype html><title>app</title>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const otherApi: typeof fetch = async () => Response.json({ ok: true });

    await expect(createSession(null, { origin: ORIGIN, fetch: html })).rejects.toMatchObject({
      name: 'MockSessionError',
      code: 'unexpected_response',
    });
    await expect(createSession(null, { origin: ORIGIN, fetch: otherApi })).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });

  it('explains an unreachable server', async () => {
    const failingFetch: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };

    await expect(
      createSession(null, { origin: ORIGIN, fetch: failingFetch }),
    ).rejects.toMatchObject({
      code: 'unreachable',
    });
  });

  it('honours a custom endpoint', async () => {
    const server = createMockServer({ mocks: [user] });
    const route = mountMockServer(server, { basePath: '/internal/mocks' });
    const seen: string[] = [];
    const fetchIntoApp: typeof fetch = (input, init) => {
      seen.push(String(input));
      return route(new Request(input, init));
    };

    await createSession(null, { origin: ORIGIN, endpoint: 'internal/mocks/', fetch: fetchIntoApp });

    expect(seen).toEqual([`${ORIGIN}/internal/mocks/__mogu/sessions`]);
  });

  it('calls a mock server mounted at the root', async () => {
    const server = createMockServer({ mocks: [user] });
    const route = mountMockServer(server, { basePath: '/' });
    const seen: string[] = [];
    const fetchIntoApp: typeof fetch = (input, init) => {
      seen.push(String(input));
      return route(new Request(input, init));
    };

    await createSession(null, { origin: ORIGIN, endpoint: '/', fetch: fetchIntoApp });

    expect(seen).toEqual([`${ORIGIN}/__mogu/sessions`]);
  });
});
