import { CONTROL_PREFIX, SESSION_COOKIE, SESSION_HEADER } from '../standalone/types';

import type { Scenario } from '../../types/handler';
import type { InlineResponse, LogEntry } from '../standalone/types';

type CookieRecord = { name: string; value: string; url: string };

/**
 * Structural subset of a browser-automation driver needed to attach a browser to
 * a session. Dependency-free on purpose:
 *
 * - Playwright `BrowserContext`: `addCookies`
 * - WebdriverIO v9 `browser`: `setCookies` (scoped to the current page, so the
 *   browser has to be on `origin` first)
 */
export type CookieCapable =
  | { addCookies(cookies: CookieRecord[]): Promise<unknown> }
  | { setCookies(cookies: CookieRecord[]): Promise<unknown> };

export interface CreateSessionOptions {
  /** Origin of the app under test, e.g. `http://localhost:3000`. */
  origin: string;
  /** Path the app serves its mock server at (`mountMockServer`). Defaults to `/mogu`. */
  endpoint?: string;
  /** Scenario the session starts from: one built with `defineScenario`, or the id of one the server was started with. */
  scenario?: Scenario | string;
  /** Shown in `GET /__mogu/sessions`, to tell sessions apart. */
  label?: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export interface PickOptions {
  variant?: string;
  auto?: true;
  response?: InlineResponse;
  fail?: 'network';
  /** Milliseconds to wait before this answer. */
  delay?: number;
  /** The pick stops applying after it has answered this many requests. */
  times?: number;
}

export interface SessionLog {
  entries: LogEntry[];
  lastSeq: number;
}

export interface MockSession {
  id: string;
  /** Header to send instead of the cookie, e.g. per tab with `page.setExtraHTTPHeaders`. */
  header: { name: string; value: string };
  cookie: { name: string; value: string };
  /** Replaces the state of the session with a scenario. Picks are cleared. */
  apply(scenario: Scenario | string): Promise<void>;
  /**
   * Lays one override over the scenario: `pick('Get User', 'Error')` or
   * `pick('Get User', { variant: 'Error', times: 1 })`. Applies from the next
   * request on, in the browser and in server rendering alike.
   */
  pick(handler: string, pick: string | PickOptions): Promise<{ ruleId: string }>;
  /** Removes every pick, back to the scenario. */
  clearPicks(): Promise<void>;
  /** Requests the session answered so far. */
  log(filter?: { since?: number; handler?: string }): Promise<SessionLog>;
  /** Resolves once `handler` has been requested `count` times (after `since`). */
  waitFor(
    handler: string,
    options?: { count?: number; since?: number; timeout?: number },
  ): Promise<{ ok: boolean; count: number }>;
  /** Deletes the session on the server. */
  close(): Promise<void>;
}

export class MockSessionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(`[MockingGUI] ${message}`);
    this.name = 'MockSessionError';
    this.status = status;
    this.code = code;
  }
}

const isScenario = (value: Scenario | string): value is Scenario => typeof value !== 'string';

/**
 * Creates a mock session on the app's own mock server and attaches a browser to
 * it. Everything the browser then requests — from the page and during server
 * rendering — is answered from this session, and only from it, so tests and
 * agents that run in parallel against one app do not see each other's mocks.
 *
 * Pass `null` as the context to get a session without attaching a browser; send
 * `session.header` or `session.cookie` yourself.
 *
 * @experimental
 */
export const createSession = async (
  context: CookieCapable | null,
  options: CreateSessionOptions,
): Promise<MockSession> => {
  const origin = options.origin.replace(/\/+$/, '');
  const trimmedEndpoint = (options.endpoint ?? '/mogu').replace(/^\/+|\/+$/g, '');
  // `/` is a mock server mounted at the root of the app.
  const endpoint = trimmedEndpoint ? `/${trimmedEndpoint}` : '';
  const base = `${origin}${endpoint}${CONTROL_PREFIX}`;
  const send = options.fetch ?? fetch;

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new MockSessionError(
        0,
        'unreachable',
        `No mock server answered at ${base}. Is the app running and the server mounted with mountMockServer?`,
      );
    }
    if (response.status === 204) return undefined as T;

    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: string; message?: string; nearest?: string[]; variants?: string[] })
      | null;
    if (!response.ok) {
      // The server also says which names come close and which variants exist.
      const hint = payload?.nearest?.length
        ? ` Nearest: ${payload.nearest.join(', ')}.`
        : payload?.variants?.length
          ? ` It has: ${payload.variants.join(', ')}.`
          : '';
      throw new MockSessionError(
        response.status,
        payload?.error ?? 'request_failed',
        `${payload?.message ?? `${method} ${path} answered ${response.status}.`}${hint}`,
      );
    }
    return payload as T;
  };

  /** A scenario written out for the server: its configs, and its name when it has one. */
  const written = (scenario: Scenario) => ({
    configs: scenario.configs,
    ...(scenario.name ? { name: scenario.name } : {}),
  });

  const { scenario, label } = options;
  const created = await call<{ id?: unknown } | null>('POST', '/sessions', {
    ...(label !== undefined ? { label } : {}),
    ...(scenario === undefined ? {} : isScenario(scenario) ? written(scenario) : { scenario }),
  });
  const id = created?.id;
  if (typeof id !== 'string' || !id) {
    // Something answered 200, but not a mock server: an app's fallback page when
    // the route is not mounted there, or another API at that path.
    throw new MockSessionError(
      200,
      'unexpected_response',
      `${base}/sessions did not answer like a mock server. Is it mounted at "${endpoint || '/'}" with mountMockServer?`,
    );
  }
  const sessionPath = `/sessions/${encodeURIComponent(id)}`;

  if (context) {
    const cookies = [{ name: SESSION_COOKIE, value: id, url: origin }];
    try {
      await ('addCookies' in context ? context.addCookies(cookies) : context.setCookies(cookies));
    } catch (error) {
      // Nobody holds the session object yet, so nobody could close it.
      await call('DELETE', sessionPath).catch(() => undefined);
      throw error;
    }
  }

  const query = (values: Record<string, string | number | undefined>): string => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const text = params.toString();
    return text ? `?${text}` : '';
  };

  return {
    id,
    header: { name: SESSION_HEADER, value: id },
    cookie: { name: SESSION_COOKIE, value: id },

    async apply(next) {
      await call(
        'PUT',
        `${sessionPath}/scenario`,
        isScenario(next) ? written(next) : { scenario: next },
      );
    },

    pick(handler, pick) {
      const body = typeof pick === 'string' ? { variant: pick } : pick;
      return call<{ ruleId: string }>('POST', `${sessionPath}/picks`, { handler, ...body });
    },

    async clearPicks() {
      await call('DELETE', `${sessionPath}/picks`);
    },

    log(filter = {}) {
      return call<SessionLog>('GET', `${sessionPath}/log${query(filter)}`);
    },

    waitFor(handler, waitOptions = {}) {
      return call<{ ok: boolean; count: number }>(
        'GET',
        `${sessionPath}/wait${query({ handler, ...waitOptions })}`,
      );
    },

    async close() {
      try {
        await call('DELETE', sessionPath);
      } catch (error) {
        // Already closed (a test and its cleanup both close): nothing left to do.
        if (error instanceof MockSessionError && error.code === 'unknown_session') return;
        throw error;
      }
    },
  };
};
