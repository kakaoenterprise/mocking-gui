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

/**
 * Asks the app's mock server which session this page belongs to. The request
 * carries the page's cookies and any header the automation tool adds, so the
 * page itself does not have to know the id. Resolves to `null` when the page has
 * no session, the session is unknown, the mock server is not mounted, or it does
 * not answer within `timeoutMs`.
 */
export const probeSession = async (
  endpoint: string,
  { timeoutMs = PROBE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<string | null> => {
  const url = `${trimEndpoint(endpoint)}${WHOAMI_PATH}`;
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { id?: unknown; known?: unknown };
    return typeof body.id === 'string' && body.known === true ? body.id : null;
  } catch (error) {
    if (isTimeout(error)) {
      console.warn(
        `[MockingGUI] ${url} did not answer within ${timeoutMs} ms, so this page runs without a mock session.`,
      );
    }
    return null;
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
