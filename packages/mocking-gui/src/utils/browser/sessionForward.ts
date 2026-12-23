import { bypass, http, HttpResponse, passthrough } from 'msw';

import { answerFromDecision, indexByKey, toParams } from '../../api/standalone/decision';
import { DECIDE_PATH, WHOAMI_PATH } from '../../api/standalone/types';
import { toMswPath } from '../handler/pathParams';

import type { MockDecision } from '../../api/standalone/types';
import type { HandlerState } from '@mocking-gui-types/handler';
import type { HttpHandler } from 'msw';

const trimEndpoint = (endpoint: string): string => endpoint.replace(/\/+$/, '');

/**
 * How long a page waits for `whoami`. The page shows its loading screen until
 * the answer is in, so a route that never answers (a proxy that holds the
 * request) must not keep it there.
 */
export const PROBE_TIMEOUT_MS = 3000;

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** What `whoami` told a page. */
export interface SessionProbe {
  /** The session this page belongs to, or `null`. */
  id: string | null;
  /**
   * Whether the app's mock server answered at all. Only then does the server
   * keep tab sessions (ADR-0018); otherwise the page stays on the sync cookie.
   */
  mounted: boolean;
}

/**
 * Asks the app's mock server which session this page belongs to. The request
 * carries the page's cookies and any header the automation tool adds, so the
 * page itself does not have to know the id. `id` is `null` when the page has no
 * session or the session is unknown; `mounted` is `false` as well when the mock
 * server is not mounted or does not answer within `timeoutMs`.
 */
export const probeSession = async (
  endpoint: string,
  { timeoutMs = PROBE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<SessionProbe> => {
  const url = `${trimEndpoint(endpoint)}${WHOAMI_PATH}`;
  try {
    // Marked with `bypass`: the page asks before any handler is installed, and
    // an unmarked request would be an unhandled one for the page's own worker
    // (a warning, or a 500 in place of the answer with `onUnhandledRequest: 'error'`).
    const response = await fetch(
      bypass(new URL(url, globalThis.location?.href ?? 'http://localhost').href, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      }),
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) return { id: null, mounted: false };
    const body = (await response.json()) as { id?: unknown; known?: unknown };
    if (typeof body.known !== 'boolean') return { id: null, mounted: false };
    return { id: typeof body.id === 'string' && body.known ? body.id : null, mounted: true };
  } catch (error) {
    if (isTimeout(error)) {
      console.warn(
        `[MockingGUI] ${url} did not answer within ${timeoutMs} ms, so this page runs without a mock session.`,
      );
    }
    return { id: null, mounted: false };
  }
};

/**
 * Worker handlers for a page that runs inside a session. For every request a
 * handler matches, the page asks the app's mock server how its session answers
 * (method and url only) and builds that answer itself with its own handlers.
 * The request never leaves the page, so a request that is let through keeps its
 * body, and a `fail` answer is a real network error. The tab's own panel state
 * is not consulted: the session is the only place the mock state lives.
 */
export const createSessionForwardHandlers = (
  handlers: HandlerState[] = [],
  endpoint: string,
): HttpHandler[] => {
  const target = `${trimEndpoint(endpoint)}${DECIDE_PATH}`;
  const byKey = indexByKey(handlers);

  return handlers.map(handler =>
    http[handler.method](toMswPath(handler.url), async ({ request, params }) => {
      let answered: Response;
      try {
        answered = await fetch(
          bypass(new URL(target, globalThis.location?.href ?? 'http://localhost').href, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ method: request.method, url: request.url }),
            credentials: 'same-origin',
          }),
        );
      } catch {
        return HttpResponse.error();
      }

      // The mock server refused (no session, a broken body): show the page why.
      if (!answered.ok) return answered;

      const decision = (await answered.json()) as MockDecision;
      const response = await answerFromDecision(
        decision.kind === 'answer' && Object.keys(decision.params).length === 0
          ? { ...decision, params: toParams(params) }
          : decision,
        key => byKey.get(key),
        request,
      );
      return response ?? passthrough();
    }),
  );
};
