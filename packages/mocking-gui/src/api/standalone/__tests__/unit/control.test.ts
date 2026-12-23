// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  answer,
  ask,
  BASE,
  call,
  handlers,
  openSession,
  productDetail,
  products,
  scenarios,
  trialUsage,
} from './testkit.test.util';
import { getHandlerKey } from '../../../../utils/common/keys';
import { createMockServer } from '../../server';

import type { HandlerConfigOption } from '../../../../types/config';
import type { LogEntry, MockServer } from '../../types';

const createServer = () => createMockServer({ mocks: handlers, scenarios });

const pick = (server: MockServer, session: string, body: Record<string, unknown>) =>
  call(server, `/__mogu/sessions/${session}/picks`, { method: 'POST', body });

const readLog = async (
  server: MockServer,
  session: string,
  query = '',
): Promise<{ entries: LogEntry[]; lastSeq: number }> =>
  (await call(server, `/__mogu/sessions/${session}/log${query}`)).json();

const products$ = `${BASE}/v1/products`;

describe('control — pick', () => {
  it('overrides the scenario for one session only', async () => {
    const server = createServer();
    const picked = await openSession(server);
    const other = await openSession(server);

    const created = await pick(server, picked, { handler: 'products-list', variant: 'empty' });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ ruleId: 'r1' });

    expect(await (await answer(server, picked, products$)).json()).toEqual({ items: [] });
    expect(await (await answer(server, other, products$)).json()).toEqual({ items: ['a', 'b'] });

    const [entry] = (await readLog(server, picked)).entries;
    expect(entry).toMatchObject({ source: 'rule', variant: 'empty', ruleId: 'r1' });
  });

  it('finds the handler by key, name or description', async () => {
    const server = createServer();

    for (const handler of [getHandlerKey(products), products.name, 'products-list']) {
      const session = await openSession(server);
      expect((await pick(server, session, { handler, variant: 'error' })).status).toBe(201);
      expect((await answer(server, session, products$)).status).toBe(500);
    }
  });

  it('lets the newest pick win', async () => {
    const server = createServer();
    const session = await openSession(server);

    await pick(server, session, { handler: 'products-list', variant: 'empty' });
    await pick(server, session, { handler: 'products-list', variant: 'error' });

    expect((await answer(server, session, products$)).status).toBe(500);
  });

  it('switches a handler to its response function with "auto"', async () => {
    const server = createServer();
    const session = await openSession(server);

    await pick(server, session, { handler: 'products-list', auto: true });

    const response = await answer(server, session, `${products$}?q=x`);
    expect(await response.json()).toEqual({ q: 'x' });
  });

  it('answers with an inline response', async () => {
    const server = createServer();
    const session = await openSession(server);

    await pick(server, session, {
      handler: 'runs-start',
      response: { status: 422, headers: { 'x-reason': 'quota' }, body: { code: 'QUOTA' } },
    });
    await pick(server, session, {
      handler: 'terms-get',
      response: { status: 200, text: 'inline text' },
    });

    const json = await answer(server, session, `${BASE}/v1/runs`, { method: 'POST', body: {} });
    expect(json.status).toBe(422);
    expect(json.headers.get('x-reason')).toBe('quota');
    expect(await json.json()).toEqual({ code: 'QUOTA' });

    const text = await answer(server, session, `${BASE}/v1/terms`);
    expect(await text.text()).toBe('inline text');
    expect(text.headers.get('content-type')).toContain('text/plain');
  });

  it('turns on a handler the scenario left off', async () => {
    const server = createServer();
    const session = await openSession(server, { scenario: 'empty-list' });

    await pick(server, session, { handler: 'products-detail', variant: 'notFound' });

    expect((await answer(server, session, `${BASE}/v1/products/x`)).status).toBe(404);
  });

  it('drops the connection with fail', async () => {
    const server = createServer();
    const session = await openSession(server);

    await pick(server, session, { handler: 'products-list', fail: 'network' });

    expect((await answer(server, session, products$)).type).toBe('error');
  });

  it('stops after "times" answers and falls back to the pick below, then the scenario', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'empty' });
    await pick(server, session, { handler: 'products-list', variant: 'error', times: 2 });

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await answer(server, session, products$)).status);
    expect(statuses).toEqual([500, 500, 200]);
    expect(await (await answer(server, session, products$)).json()).toEqual({ items: [] });
  });

  it('spends "times" only on requests to its own handler', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'error', times: 1 });

    await answer(server, session, `${BASE}/v1/terms`);
    await ask(server, session, `${BASE}/v1/unknown`);

    expect((await answer(server, session, products$)).status).toBe(500);
    expect((await answer(server, session, products$)).status).toBe(200);
  });

  it('removes every pick with DELETE', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'empty' });

    const cleared = await call(server, `/__mogu/sessions/${session}/picks`, { method: 'DELETE' });
    expect(cleared.status).toBe(204);

    expect(await (await answer(server, session, products$)).json()).toEqual({
      items: ['a', 'b'],
    });
  });

  it('lists the picks, with the remaining count, in the session detail', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'empty', delay: 5 });
    await pick(server, session, { handler: 'products-detail', fail: 'network', times: 2 });
    await ask(server, session, `${BASE}/v1/products/x`);

    const detail: { rules: Record<string, unknown>[] } = await (
      await call(server, `/__mogu/sessions/${session}`)
    ).json();

    expect(detail.rules).toEqual([
      {
        id: 'r1',
        key: getHandlerKey(products),
        handler: products.name,
        kind: 'variant',
        variant: 'empty',
        delay: 5,
      },
      {
        id: 'r2',
        key: getHandlerKey(productDetail),
        handler: productDetail.name,
        kind: 'fail',
        times: 2,
        remaining: 1,
      },
    ]);
  });
});

describe('control — pick validation', () => {
  it('answers 404 with the nearest handlers for an unknown handler', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await pick(server, session, { handler: 'products-lst', variant: 'ok' });

    expect(response.status).toBe(404);
    const body: { error: string; nearest: string[] } = await response.json();
    expect(body.error).toBe('unknown_handler');
    expect(body.nearest[0]).toBe(products.name);
  });

  it('answers 400 with the variant list for an unknown variant', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await pick(server, session, { handler: 'products-list', variant: 'nope' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'unknown_variant',
      variants: ['ok', 'empty', 'error'],
    });
  });

  it('rejects an ambiguous, empty or malformed pick', async () => {
    const server = createServer();
    const session = await openSession(server);
    const invalid = async (body: Record<string, unknown>) => {
      const response = await pick(server, session, body);
      const parsed: { error: string } = await response.json();
      return [response.status, parsed.error];
    };
    const rejected = [400, 'invalid_pick'];

    expect(await invalid({ variant: 'ok' })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list' })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', variant: 'ok', auto: true })).toEqual(
      rejected,
    );
    expect(await invalid({ handler: 'runs-start', auto: true })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', fail: 'timeout' })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', variant: 'ok', delay: -1 })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', variant: 'ok', times: 0 })).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', response: { status: 99 } })).toEqual(rejected);
    expect(
      await invalid({ handler: 'products-list', response: { status: 200, body: {}, text: 'x' } }),
    ).toEqual(rejected);
    expect(await invalid({ handler: 'products-list', variant: 'ok', bogus: 1 })).toEqual(rejected);
  });

  it('rejects "delay" without an answer and the removed "after"', async () => {
    const server = createServer();
    const session = await openSession(server);

    const delayOnly = await pick(server, session, { handler: 'products-list', delay: 50 });
    expect(delayOnly.status).toBe(400);
    expect(await delayOnly.json()).toMatchObject({ error: 'invalid_pick' });

    const after = await pick(server, session, {
      handler: 'products-list',
      variant: 'ok',
      after: 'terms-get',
    });
    expect(after.status).toBe(400);
    expect(await after.json()).toMatchObject({ error: 'invalid_pick' });
  });

  it('answers 404 for a pick on an unknown session', async () => {
    const response = await pick(createServer(), 'nope', {
      handler: 'products-list',
      variant: 'ok',
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'unknown_session' });
  });
});

describe('control — delay', () => {
  const elapsed = async (run: () => Promise<unknown>) => {
    const startedAt = performance.now();
    await run();
    return performance.now() - startedAt;
  };

  it('delays its own answer', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'empty', delay: 60 });

    expect(await elapsed(() => answer(server, session, products$))).toBeGreaterThanOrEqual(50);
  });

  it('answers a pick at once when it has no delay, whatever the stored delay', async () => {
    const server = createServer();
    const session = await openSession(server, {
      configs: {
        [getHandlerKey(products)]: { active: true, type: 'Manual', variant: 'ok', delay: 300 },
      },
    });
    await pick(server, session, { handler: 'products-list', variant: 'empty' });

    expect(await elapsed(() => answer(server, session, products$))).toBeLessThan(200);
  });
});

describe('control — scenario switch', () => {
  it('replaces the base configs and clears the picks', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', variant: 'error' });

    const switched = await call(server, `/__mogu/sessions/${session}/scenario`, {
      method: 'PUT',
      body: { scenario: 'empty-list' },
    });
    expect(switched.status).toBe(200);
    expect(await switched.json()).toEqual({ id: session, scenario: 'empty-list' });

    expect(await (await answer(server, session, products$)).json()).toEqual({ items: [] });
    expect(await ask(server, session, `${BASE}/v1/terms`)).toBeNull();
  });

  it('answers 404 for an unknown scenario', async () => {
    const server = createServer();
    const session = await openSession(server);

    const response = await call(server, `/__mogu/sessions/${session}/scenario`, {
      method: 'PUT',
      body: { scenario: 'nope' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'unknown_scenario' });
  });
});

describe('control — request log', () => {
  it('records every decided request with what answered it', async () => {
    const server = createServer();
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-detail', variant: 'notFound' });

    await answer(server, session, `${products$}?q=1`, { origin: 'browser' });
    await answer(server, session, `${BASE}/v1/products/agent-7`);
    await ask(server, session, `${BASE}/v1/nothing`);

    const { entries, lastSeq } = await readLog(server, session);

    expect(lastSeq).toBe(2);
    expect(entries).toEqual([
      expect.objectContaining({
        seq: 1,
        method: 'GET',
        path: '/v1/products',
        query: '?q=1',
        handler: products.name,
        operation: 'products-list',
        source: 'scenario',
        variant: 'ok',
        ruleId: null,
        status: 200,
        origin: 'browser',
        screen: null,
      }),
      expect.objectContaining({
        seq: 2,
        path: '/v1/products/agent-7',
        query: '',
        operation: 'products-detail',
        source: 'rule',
        variant: 'notFound',
        ruleId: 'r1',
        status: 404,
        origin: 'server',
      }),
    ]);
    expect(Number.isNaN(Date.parse(entries[0].at))).toBe(false);
    expect(entries[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it('records a request passed through to the backend with no status', async () => {
    const server = createServer();
    const session = await openSession(server, { scenario: 'empty-list' });

    await ask(server, session, `${BASE}/v1/terms`);

    const { entries } = await readLog(server, session);
    expect(entries[0]).toMatchObject({
      operation: 'terms-get',
      source: 'passthrough',
      variant: null,
      status: null,
    });
  });

  it('records a dropped connection with status 0 and an Auto answer with none', async () => {
    const slow: HandlerConfigOption = {
      name: 'Slow',
      description: 'slow-get',
      url: `${BASE}/v1/slow`,
      method: 'get',
      responseVariantsFn: () => ({ name: 'x', status: 202 }),
    };
    const mocks = [slow, ...handlers];
    const server = createMockServer({ mocks, scenarios });
    const session = await openSession(server);
    await pick(server, session, { handler: 'products-list', fail: 'network' });
    await pick(server, session, { handler: 'slow-get', auto: true });

    await answer(server, session, products$, { handlers: mocks });
    await answer(server, session, `${BASE}/v1/slow`, { handlers: mocks });

    const { entries } = await readLog(server, session);
    expect(entries.map(entry => [entry.operation, entry.variant, entry.status])).toEqual([
      ['products-list', 'fail', 0],
      ['slow-get', 'auto', null],
    ]);
  });

  it('stamps requests with the last mark and filters by it', async () => {
    const server = createServer();
    const session = await openSession(server);
    const mark = (screen: string) =>
      call(server, `/__mogu/sessions/${session}/mark`, { method: 'POST', body: { screen } });

    await answer(server, session, products$);
    const marked = await mark('B01');
    expect(await marked.json()).toEqual({ seq: 1 });
    await answer(server, session, products$);
    await answer(server, session, `${BASE}/v1/terms`);
    await mark('B02');
    await answer(server, session, `${BASE}/v1/products/agent-7`);

    const all = await readLog(server, session);
    expect(all.entries.map(entry => entry.screen)).toEqual([null, 'B01', 'B01', 'B02']);

    const byScreen = await readLog(server, session, '?screen=B01');
    expect(byScreen.entries.map(entry => entry.seq)).toEqual([2, 3]);

    const since = await readLog(server, session, '?since=2');
    expect(since.entries.map(entry => entry.seq)).toEqual([3, 4]);

    const byHandler = await readLog(server, session, '?handler=products-list&since=1');
    expect(byHandler.entries.map(entry => entry.seq)).toEqual([2]);

    const summary: { lastScreen: string }[] = await (await call(server, '/__mogu/sessions')).json();
    expect(summary[0].lastScreen).toBe('B02');
  });

  it('does not record control requests', async () => {
    const server = createServer();
    const session = await openSession(server);

    await call(server, `/__mogu/sessions/${session}`);
    await call(server, '/__mogu/handlers');

    expect((await readLog(server, session)).entries).toEqual([]);
  });

  it('rejects a malformed log query', async () => {
    const server = createServer();
    const session = await openSession(server);

    expect((await call(server, `/__mogu/sessions/${session}/log?since=x`)).status).toBe(400);
    expect((await call(server, `/__mogu/sessions/${session}/log?handler=nope`)).status).toBe(404);
  });
});

describe('control — wait', () => {
  const wait = async (
    server: MockServer,
    session: string,
    query: string,
  ): Promise<{ ok: boolean; count: number }> =>
    (await call(server, `/__mogu/sessions/${session}/wait?${query}`)).json();

  it('answers at once when the count is already reached', async () => {
    const server = createServer();
    const session = await openSession(server);
    await answer(server, session, products$);

    expect(await wait(server, session, 'handler=products-list')).toEqual({ ok: true, count: 1 });
  });

  it('answers as soon as the awaited request is decided', async () => {
    const server = createServer();
    const session = await openSession(server);

    const startedAt = performance.now();
    const waiting = wait(server, session, 'handler=products-list&count=3&timeout=2000');
    for (let i = 0; i < 3; i++) {
      await new Promise(resolve => setTimeout(resolve, 15));
      await answer(server, session, products$);
    }

    expect(await waiting).toEqual({ ok: true, count: 3 });
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('gives up after the timeout', async () => {
    const server = createServer();
    const session = await openSession(server);
    await answer(server, session, products$);

    const result = await wait(server, session, 'handler=products-list&count=2&timeout=40');

    expect(result).toEqual({ ok: false, count: 1 });
  });

  it('only counts requests after "since"', async () => {
    const server = createServer();
    const session = await openSession(server);
    await answer(server, session, products$);
    await answer(server, session, products$);

    expect(await wait(server, session, 'handler=products-list&since=1&timeout=20')).toEqual({
      ok: true,
      count: 1,
    });
    expect(await wait(server, session, 'handler=products-list&since=2&timeout=20')).toEqual({
      ok: false,
      count: 0,
    });
  });

  it('requires a known handler', async () => {
    const server = createServer();
    const session = await openSession(server);

    expect((await call(server, `/__mogu/sessions/${session}/wait`)).status).toBe(400);
    expect((await call(server, `/__mogu/sessions/${session}/wait?handler=nope`)).status).toBe(404);
  });

  it('releases waiters when the session is deleted or the server closes', async () => {
    const server = createServer();
    const deleted = await openSession(server);
    const open = await openSession(server);

    const waitingDeleted = wait(server, deleted, 'handler=products-list&timeout=5000');
    const waitingOpen = wait(server, open, 'handler=products-list&timeout=5000');
    await call(server, `/__mogu/sessions/${deleted}`, { method: 'DELETE' });
    await server.close();

    expect(await waitingDeleted).toEqual({ ok: false, count: 0 });
    expect(await waitingOpen).toEqual({ ok: false, count: 0 });
  });
});

describe('control — session copy', () => {
  it('copies picks and the last mark but not the log', async () => {
    const server = createServer();
    const source = await openSession(server);
    await pick(server, source, { handler: 'runs-trial_usage', variant: 'usedUp' });
    await call(server, `/__mogu/sessions/${source}/mark`, {
      method: 'POST',
      body: { screen: 'C01' },
    });
    await answer(server, source, `${BASE}/v1/runs/trial-usage`);

    const copy = await openSession(server, { from: source });
    await pick(server, copy, { handler: 'products-list', variant: 'empty' });

    expect(await (await answer(server, copy, `${BASE}/v1/runs/trial-usage`)).json()).toEqual(
      trialUsage.responseVariants?.[2].body,
    );
    const copyLog = await readLog(server, copy);
    expect(copyLog.entries.map(entry => [entry.seq, entry.screen])).toEqual([[1, 'C01']]);

    // A pick made on the copy never reaches the source.
    expect(await (await answer(server, source, products$)).json()).toEqual({
      items: ['a', 'b'],
    });
    expect((await readLog(server, source)).entries).toHaveLength(2);
  });

  it('carries the remaining count of a pick to the copy, and spends them apart', async () => {
    const server = createServer();
    const source = await openSession(server);
    await pick(server, source, { handler: 'products-list', variant: 'error', times: 2 });
    await answer(server, source, products$);

    const copy = await openSession(server, { from: source });

    expect((await answer(server, copy, products$)).status).toBe(500);
    expect((await answer(server, copy, products$)).status).toBe(200);
    expect((await answer(server, source, products$)).status).toBe(500);
  });
});
