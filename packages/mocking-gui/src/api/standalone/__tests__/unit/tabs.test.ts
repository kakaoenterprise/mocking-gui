// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { call, handlers, manual, openSession, products, scenarios } from './testkit.test.util';
import { getHandlerKey } from '../../../../utils/common/keys';
import { createMockServer } from '../../server';
import { TAB_SESSION_TTL_MS } from '../../session';

const TAB = '11111111-1111-4111-8111-111111111111';
const PRODUCTS = getHandlerKey(products);

const createServer = () => createMockServer({ mocks: handlers, scenarios });

const putTab = (
  server: ReturnType<typeof createServer>,
  revision: unknown,
  configs: unknown = { [PRODUCTS]: manual('empty') },
  id = TAB,
) => call(server, `/__mogu/tabs/${id}`, { method: 'POST', body: { revision, configs } });

afterEach(() => {
  vi.useRealTimers();
});

describe('tab sessions — POST /__mogu/tabs/:id', () => {
  it('creates the copy, then replaces it', async () => {
    const server = createServer();

    expect(await (await putTab(server, 1)).json()).toEqual({ id: TAB, revision: 1, applied: true });
    await putTab(server, 2, { [PRODUCTS]: manual('ok') });

    expect(await server.readTab({ id: TAB, revision: 2 })).toEqual({ [PRODUCTS]: manual('ok') });
  });

  it('ignores a revision older than the copy, so a late request does not undo a newer one', async () => {
    const server = createServer();
    await putTab(server, 5, { [PRODUCTS]: manual('ok') });

    expect(await (await putTab(server, 4)).json()).toMatchObject({ applied: false });
    expect(await server.readTab({ id: TAB, revision: 0 })).toEqual({ [PRODUCTS]: manual('ok') });
  });

  it('keeps keys the server does not know: the copy only has to match the tab', async () => {
    const server = createServer();
    await putTab(server, 1, { 'swagger-only-key': manual('ok') });

    expect(await server.readTab({ id: TAB, revision: 1 })).toEqual({
      'swagger-only-key': manual('ok'),
    });
  });

  it('refuses a malformed id, revision or config', async () => {
    const server = createServer();

    expect((await putTab(server, 1, {}, 'not-a-uuid')).status).toBe(400);
    expect((await putTab(server, -1)).status).toBe(400);
    expect((await putTab(server, 1.5)).status).toBe(400);
    expect((await putTab(server, 1, { [PRODUCTS]: { active: 'yes' } })).status).toBe(400);
    expect((await call(server, `/__mogu/tabs/${TAB}`, { method: 'PUT', body: {} })).status).toBe(
      405,
    );
  });

  it('drops a delay it cannot use and keeps the rest of the state', async () => {
    const server = createServer();

    // The panel's delay input accepts "-5", and JSON turns Infinity into null.
    const response = await putTab(server, 1, {
      [PRODUCTS]: { active: true, type: 'Manual', variant: 'ok', delay: -5 },
      'get.https://api.test/other': { active: true, type: null, delay: null },
    });

    expect(response.status).toBe(200);
    expect(await server.readTab({ id: TAB, revision: 1 }, { waitMs: 0 })).toEqual({
      [PRODUCTS]: { active: true, type: 'Manual', variant: 'ok' },
      'get.https://api.test/other': { active: true, type: null },
    });
  });

  it('lists a tab session with its kind and revision', async () => {
    const server = createServer();
    await openSession(server);
    await putTab(server, 3);

    const list = (await (await call(server, '/__mogu/sessions')).json()) as {
      id: string;
      kind: string;
      revision?: number;
    }[];

    expect(list.map(({ kind }) => kind).sort()).toEqual(['agent', 'tab']);
    expect(list.find(({ kind }) => kind === 'tab')).toMatchObject({ id: TAB, revision: 3 });
  });

  it('lets a tab session be read and dropped, not steered', async () => {
    const server = createServer();
    await putTab(server, 1);

    const pick = await call(server, `/__mogu/sessions/${TAB}/picks`, {
      method: 'POST',
      body: { handler: PRODUCTS, variant: 'ok' },
    });
    expect(pick.status).toBe(409);
    expect(await pick.json()).toMatchObject({ error: 'tab_session' });

    expect((await call(server, `/__mogu/sessions/${TAB}`)).status).toBe(200);
    expect((await call(server, `/__mogu/sessions/${TAB}`, { method: 'DELETE' })).status).toBe(204);
    expect(await server.readTab({ id: TAB, revision: 0 }, { waitMs: 0 })).toBeNull();
  });

  it('lets an agent session start from a tab', async () => {
    const server = createServer();
    await putTab(server, 1, { [PRODUCTS]: manual('empty') });

    const id = await openSession(server, { from: TAB });
    const detail = (await (await call(server, `/__mogu/sessions/${id}`)).json()) as {
      kind: string;
      configs: unknown;
    };

    expect(detail).toMatchObject({ kind: 'agent', configs: { [PRODUCTS]: manual('empty') } });
  });
});

describe('tab sessions — readTab', () => {
  it('waits for the revision the request names', async () => {
    const server = createServer();
    await putTab(server, 1);

    const pending = server.readTab({ id: TAB, revision: 2 }, { waitMs: 1000 });
    await putTab(server, 2, { [PRODUCTS]: manual('ok') });

    expect(await pending).toEqual({ [PRODUCTS]: manual('ok') });
  });

  it('waits for a tab the server has not heard of yet', async () => {
    const server = createServer();

    const pending = server.readTab({ id: TAB, revision: 0 }, { waitMs: 1000 });
    await putTab(server, 0);

    expect(await pending).toEqual({ [PRODUCTS]: manual('empty') });
  });

  it('gives up after waitMs: the copy it has, or null', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();

    expect(await server.readTab({ id: TAB, revision: 0 }, { waitMs: 10 })).toBeNull();
    await putTab(server, 1);
    expect(await server.readTab({ id: TAB, revision: 9 }, { waitMs: 10 })).toEqual({
      [PRODUCTS]: manual('empty'),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('waits once for a revision that never came, then answers at once until the tab sends again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    await server.readTab({ id: TAB, revision: 3 }, { waitMs: 30 });

    const startedAt = performance.now();
    expect(await server.readTab({ id: TAB, revision: 3 }, { waitMs: 1000 })).toBeNull();
    expect(performance.now() - startedAt).toBeLessThan(500);

    // A newer revision of that tab is a new change on its way: worth a wait again.
    const pending = server.readTab({ id: TAB, revision: 4 }, { waitMs: 1000 });
    await putTab(server, 4, { [PRODUCTS]: manual('ok') });
    expect(await pending).toEqual({ [PRODUCTS]: manual('ok') });
    warn.mockRestore();
  });

  it('waits again for a missed revision once the tab is heard from: its newer state may be on its way', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    await server.readTab({ id: TAB, revision: 3 }, { waitMs: 10 });

    // An older send of the tab arrives late; the one the request names follows it.
    await putTab(server, 2);
    const pending = server.readTab({ id: TAB, revision: 3 }, { waitMs: 1000 });
    await putTab(server, 3, { [PRODUCTS]: manual('ok') });

    expect(await pending).toEqual({ [PRODUCTS]: manual('ok') });
    warn.mockRestore();
  });

  it('keeps the newest revision it waited for in vain, whichever wait ends last', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    await Promise.all([
      server.readTab({ id: TAB, revision: 5 }, { waitMs: 10 }),
      server.readTab({ id: TAB, revision: 3 }, { waitMs: 40 }),
    ]);

    const startedAt = performance.now();
    await server.readTab({ id: TAB, revision: 5 }, { waitMs: 1000 });
    expect(performance.now() - startedAt).toBeLessThan(500);
    warn.mockRestore();
  });

  it('drops a tab session nobody used for 30 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = createServer();
    await putTab(server, 1);

    vi.advanceTimersByTime(TAB_SESSION_TTL_MS - 1000);
    // A read counts as use.
    expect(await server.readTab({ id: TAB, revision: 1 })).not.toBeNull();
    vi.advanceTimersByTime(TAB_SESSION_TTL_MS - 1000);
    expect(await server.readTab({ id: TAB, revision: 1 })).not.toBeNull();

    vi.advanceTimersByTime(TAB_SESSION_TTL_MS + 1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await server.readTab({ id: TAB, revision: 0 }, { waitMs: 0 })).toBeNull();
    warn.mockRestore();
  });
});
