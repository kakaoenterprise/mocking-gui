import { bypass, http, HttpResponse, passthrough } from 'msw';

import { endpointBase } from './endpoint';
import { answerFromDecision, indexByKey, toParams } from '../../api/standalone/decision';
import { DECIDE_PATH, WHOAMI_PATH } from '../../api/standalone/types';
import { toMswPath } from '../handler/pathParams';

import type { MockDecision } from '../../api/standalone/types';
import type { HandlerState } from '@mocking-gui-types/handler';
import type { HttpHandler } from 'msw';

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
  /**
   * The session this page carries, or `null`. Also one the server no longer
   * knows (deleted, or lost in a restart): the server answers such a page's
   * requests with `404 unknown_session`, and so does the page.
   */
  id: string | null;
  /** Whether the server knows the session `id` names; `false` without one. */
  known: boolean;
  /**
   * Whether the app's mock server answered, and takes this page's writes. Only
   * then does the server keep tab sessions (ADR-0018); otherwise the page stays
   * on the sync cookie.
   */
  mounted: boolean;
}

const NOT_MOUNTED: SessionProbe = { id: null, known: false, mounted: false };

type WhoamiAnswer =
  | { status: 200; id: string | null; known: boolean }
  /** Not the mock server's answer. `refused` is its own `403 cross_origin`. */
  | { status: number; refused: boolean };

const isAnswered = (answer: WhoamiAnswer): answer is Extract<WhoamiAnswer, { status: 200 }> =>
  'known' in answer;

const readJson = async (
  response: Response,
  signal: AbortSignal,
): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch (error) {
    // Not JSON is an answer of its own; the time limit passing mid-read is not.
    if (signal.aborted) throw error;
    return {};
  }
};

/** One `whoami` call. */
const askWhoami = async (
  url: string,
  method: 'GET' | 'POST',
  signal: AbortSignal,
): Promise<WhoamiAnswer> => {
  // Marked with `bypass`: the page asks before any handler is installed, and
  // an unmarked request would be an unhandled one for the page's own worker
  // (a warning, or a 500 in place of the answer with `onUnhandledRequest: 'error'`).
  const response = await fetch(
    bypass(new URL(url, globalThis.location?.href ?? 'http://localhost').href, {
      method,
      headers: { accept: 'application/json' },
      cache: 'no-store',
    }),
    { signal },
  );
  const body = await readJson(response, signal);
  if (response.status === 200 && typeof body.known === 'boolean') {
    const id = typeof body.id === 'string' ? body.id : null;
    return { status: 200, id, known: id !== null && body.known };
  }
  // A 200 of another shape is an app route of its own, not the mock server.
  return {
    status: response.status === 200 ? 0 : response.status,
    refused: response.status === 403 && body.error === 'cross_origin',
  };
};

/**
 * Asks the app's mock server which session this page belongs to. The request
 * carries the page's cookies and any header the automation tool adds, so the
 * page itself does not have to know the id. `id` is `null` when the page
 * carries no session; `mounted` is `false` as well when the mock server is not
 * mounted, does not answer within `timeoutMs` or refuses this page's writes.
 *
 * Asked with a POST, which carries `Origin` where a same-origin GET does not:
 * behind a proxy that rewrites `Host` the server takes the page for another
 * origin and refuses every write, while a GET still passes. A page that went by
 * the GET would drop the sync cookie for a tab session the server never gets.
 */
export const probeSession = async (
  endpoint: string,
  { timeoutMs = PROBE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<SessionProbe> => {
  const url = `${endpointBase(endpoint)}${WHOAMI_PATH}`;
  // One limit for both calls: the page shows its loading screen meanwhile.
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const asked = await askWhoami(url, 'POST', signal);
    if (isAnswered(asked)) return { id: asked.id, known: asked.known, mounted: true };
    if (asked.status !== 403) return NOT_MOUNTED;

    // The write was refused. A page inside a session stays in it, so its
    // requests show the refusal rather than being answered from the panel.
    const read = await askWhoami(url, 'GET', signal);
    if (!isAnswered(read)) return NOT_MOUNTED;
    if (read.id !== null) return { id: read.id, known: read.known, mounted: true };
    console.warn(
      asked.refused
        ? `[MockingGUI] ${url} refused this page's origin, so server renders follow the sync cookie, not this tab. A proxy that rewrites Host has to pass X-Forwarded-Host.`
        : `[MockingGUI] ${url} answered a POST with 403, so server renders follow the sync cookie, not this tab. The tab's state is sent there with a POST.`,
    );
    return NOT_MOUNTED;
  } catch (error) {
    if (isTimeout(error)) {
      console.warn(
        `[MockingGUI] ${url} did not answer within ${timeoutMs} ms, so this page runs without a mock session.`,
      );
    }
    return NOT_MOUNTED;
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
  const target = `${endpointBase(endpoint)}${DECIDE_PATH}`;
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
