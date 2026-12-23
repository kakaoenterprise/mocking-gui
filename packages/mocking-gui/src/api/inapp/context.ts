import { getCookie } from '../../utils/common/syncFormat';
import { parseTabRef } from '../standalone/tabRef';
import { SESSION_COOKIE, SESSION_HEADER, TAB_COOKIE, TAB_HEADER } from '../standalone/types';

import type { TabRef } from '../standalone/types';

import type { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What the interceptor needs to know about the browser request that is being
 * rendered when the server sends a request to its backend.
 */
export interface MockingRequestContext {
  /** `Cookie` header of the browser request. Carries the panel state (`mocking_gui_sync`). */
  cookie?: string | null;
  /** Mock session the browser request belongs to. Takes priority over the cookie state. */
  sessionId?: string | null;
  /**
   * Tab whose panel state the browser request is rendered with (ADR-0018). Used
   * when there is no `sessionId`; takes priority over `mocking_gui_sync`.
   */
  tab?: TabRef | null;
}

export type MockingContextResolver = () =>
  | MockingRequestContext
  | null
  | undefined
  | Promise<MockingRequestContext | null | undefined>;

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

const readHeader = (headers: HeaderSource, name: string): string | null => {
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name);
  const value = (headers as Record<string, string | string[] | undefined>)[name];
  if (Array.isArray(value)) return value.join('; ');
  return value ?? null;
};

/**
 * Builds the context from the headers of a browser request: the session id from
 * the `x-mogu-session` header, then the `mogu_session` cookie, and the tab from
 * the `x-mogu-tab` header, then the `mogu_tab` cookie. Accepts web `Headers` and
 * Node's `req.headers`.
 */
export const contextFromHeaders = (headers: HeaderSource): MockingRequestContext => {
  const cookie = readHeader(headers, 'cookie');
  const sessionId =
    readHeader(headers, SESSION_HEADER) || (cookie ? getCookie(cookie, SESSION_COOKIE) : null);
  const tab =
    parseTabRef(readHeader(headers, TAB_HEADER)) ??
    parseTabRef(cookie ? getCookie(cookie, TAB_COOKIE) : null);
  return { cookie, sessionId: sessionId || null, tab };
};

const getGlobal = () =>
  globalThis as unknown as {
    __MOCKING_GUI_REQUEST_CONTEXT__?: AsyncLocalStorage<MockingRequestContext>;
  };

/**
 * Gets `node:async_hooks` without an import. This file ships in an entry that
 * browser bundles load too, so the module graph must not name a Node builtin.
 */
const loadAsyncHooks = (): typeof import('node:async_hooks') => {
  const asyncHooks = globalThis.process?.getBuiltinModule?.('node:async_hooks');
  if (!asyncHooks) {
    throw new Error(
      '[MockingGUI] The request context needs Node.js 22.3 or later (process.getBuiltinModule).',
    );
  }
  return asyncHooks;
};

/** One store per process, even when the module is bundled more than once. */
const storage = (): AsyncLocalStorage<MockingRequestContext> => {
  const global = getGlobal();
  if (!global.__MOCKING_GUI_REQUEST_CONTEXT__) {
    const { AsyncLocalStorage: Storage } = loadAsyncHooks();
    global.__MOCKING_GUI_REQUEST_CONTEXT__ = new Storage<MockingRequestContext>();
  }
  return global.__MOCKING_GUI_REQUEST_CONTEXT__;
};

/**
 * Captures the async context of the caller and returns a function that runs
 * its argument there. Captured outside any request (at server start), it lets
 * work that is started from inside a render, such as reading a Swagger document
 * again, run outside that render: a framework that tracks the fetches of a
 * render through async context (Next.js) then does not count it as the page's.
 */
export const leaveAsyncContext = (): (<T>(fn: () => T) => T) => {
  const snapshot = loadAsyncHooks().AsyncLocalStorage.snapshot();
  return fn => snapshot(fn);
};

/**
 * Runs `fn` with the context of one browser request. Wrap the whole request
 * handling of a Node server with it (an Express middleware, a custom server):
 * every backend request sent while `fn` runs is answered for that browser
 * request. Frameworks that expose the current request themselves (Next.js
 * `cookies()` / `headers()`) pass a `context` resolver to `installMockingServer`
 * instead.
 */
export const withMockingContext = <T>(context: MockingRequestContext, fn: () => T): T =>
  storage().run(context, fn);

/** Default resolver: the context set by `withMockingContext`, if any. */
export const currentMockingContext = (): MockingRequestContext | null =>
  getGlobal().__MOCKING_GUI_REQUEST_CONTEXT__?.getStore() ?? null;
