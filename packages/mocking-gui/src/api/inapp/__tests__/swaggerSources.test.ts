// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadSwaggerSources } from '../swaggerSources';

/**
 * Swagger sources of the server-side interceptor. The interceptor is installed
 * once, so the documents are read at server start and whatever fails or is late
 * has to come in afterwards. `fetch` is stubbed: each document answers when the
 * test says so.
 */

const doc = (path: string) => ({
  openapi: '3.0.0',
  paths: { [path]: { get: { responses: { 200: { description: 'ok' } } } } },
});

interface Pending {
  url: string;
  answer(body: unknown): void;
  fail(status?: number): void;
}

const stubFetch = () => {
  const pending: Pending[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    return new Promise<Response>((resolve, reject) => {
      pending.push({
        url: String(input),
        answer: body => resolve(Response.json(body)),
        fail: status =>
          status ? resolve(new Response(null, { status })) : reject(new TypeError('fetch failed')),
      });
    });
  });
  return pending;
};

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const urlsOf = (handlers: { url: string }[]) => handlers.map(handler => handler.url);

const A = { name: 'A', configUrl: 'http://docs.test/a.json', serverUrl: 'http://api.test' };
const B = { name: 'B', configUrl: 'http://docs.test/b.json', serverUrl: 'http://api.test' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadSwaggerSources', () => {
  it('does not wait longer than startWaitMs, and takes a late document in when it arrives, in source order', async () => {
    const pending = stubFetch();
    const onChange = vi.fn();

    const loading = loadSwaggerSources([A, B], { onChange, startWaitMs: 20 });
    await tick();
    pending.find(request => request.url === B.configUrl)?.answer(doc('/b'));
    const sources = await loading;

    // A has not answered: the server starts without it rather than waiting.
    expect(urlsOf(sources.handlers())).toEqual(['http://api.test/b']);
    expect(onChange).not.toHaveBeenCalled();

    pending.find(request => request.url === A.configUrl)?.answer(doc('/a'));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    // A is the first source, so its handlers come first, as in the browser.
    expect(urlsOf(sources.handlers())).toEqual(['http://api.test/a', 'http://api.test/b']);
    // The late document was not requested a second time.
    expect(pending).toHaveLength(2);
  });

  it('reads a failed source again after retryMs, then waits twice as long each time, up to maxRetryMs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pending = stubFetch();
    let now = 0;
    const settle = async (act: (request: Pending) => void) => {
      await tick();
      act(pending[pending.length - 1]);
      await tick();
    };

    const loading = loadSwaggerSources([A], { now: () => now, retryMs: 10, maxRetryMs: 30 });
    await settle(request => request.fail(503));
    const sources = await loading;

    const retryAt = async (time: number) => {
      now = time;
      sources.retry();
      await tick();
      return pending.length;
    };

    expect(await retryAt(9)).toBe(1); // too early
    expect(await retryAt(10)).toBe(2);
    await settle(request => request.fail());
    expect(await retryAt(29)).toBe(2); // 10 + 20: not yet
    expect(await retryAt(30)).toBe(3);
    await settle(request => request.fail(500));
    expect(await retryAt(59)).toBe(3); // 30 + 30 (the cap), not 40
    expect(await retryAt(60)).toBe(4);
    await settle(request => request.answer(doc('/a')));
    expect(urlsOf(sources.handlers())).toEqual(['http://api.test/a']);
    expect(await retryAt(10_000)).toBe(4); // loaded: nothing left to read
  });

  it('warns once per source, not on every try', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pending = stubFetch();
    let now = 0;

    const loading = loadSwaggerSources([A], { now: () => now, retryMs: 10 });
    await tick();
    pending[0].fail(404);
    const sources = await loading;
    for (let attempt = 1; attempt <= 3; attempt++) {
      now += 10_000;
      sources.retry();
      await tick();
      pending[attempt].fail(404);
      await tick();
    }

    expect(pending).toHaveLength(4);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(A.configUrl);
  });

  it('does not start a second load of a source while one is under way', async () => {
    const pending = stubFetch();
    let now = 0;

    const sources = await loadSwaggerSources([A], { now: () => now, startWaitMs: 5, retryMs: 10 });
    now = 10_000;
    sources.retry();
    sources.retry();
    await tick();

    expect(pending).toHaveLength(1);
  });

  it('gives up a read that does not answer after attemptTimeoutMs, so the source is read again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let reads = 0;
    // A connection that hangs: only the signal of the read ends it.
    vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) => {
      reads += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    });
    let now = 0;

    const sources = await loadSwaggerSources([A], {
      now: () => now,
      startWaitMs: 5,
      retryMs: 10,
      attemptTimeoutMs: 30,
    });
    await new Promise(resolve => setTimeout(resolve, 80));
    now = 10_000;
    sources.retry();
    await tick();

    expect(reads).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('runs every load through `run`, so a retry started inside a render is not a fetch of that render', async () => {
    const pending = stubFetch();
    let runs = 0;
    const run = <T>(load: () => T): T => {
      runs += 1;
      return load();
    };

    const loading = loadSwaggerSources([A], { run });
    await tick();
    pending[0].answer(doc('/a'));
    await loading;

    expect(runs).toBe(1);
  });
});
