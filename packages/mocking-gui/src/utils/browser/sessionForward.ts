import { bypass, http, HttpResponse, passthrough } from 'msw';

import {
  FORWARD_PASSTHROUGH_HEADER,
  FORWARD_PATH,
  FORWARD_URL_HEADER,
  WHOAMI_PATH,
} from '../../api/standalone/types';
import { toMswPath } from '../handler/pathParams';

import type { HandlerState } from '@mocking-gui-types/handler';
import type { HttpHandler } from 'msw';

const trimEndpoint = (endpoint: string): string => endpoint.replace(/\/+$/, '');

/**
 * Asks the app's mock server which session this page belongs to. The request
 * carries the page's cookies and any header the automation tool adds, so the
 * page itself does not have to know the id. Resolves to `null` when the page has
 * no session, the session is unknown, or the mock server is not mounted.
 */
export const probeSession = async (endpoint: string): Promise<string | null> => {
  try {
    const response = await fetch(`${trimEndpoint(endpoint)}${WHOAMI_PATH}`, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { id?: unknown; known?: unknown };
    return typeof body.id === 'string' && body.known === true ? body.id : null;
  } catch {
    return null;
  }
};

/**
 * Worker handlers for a page that runs inside a session: every request a handler
 * matches is handed to the app's mock server, which answers it from the session
 * (the same state that answers server rendering). The tab's own panel state is
 * not consulted, so the session is the only place the mock state lives.
 */
export const createSessionForwardHandlers = (
  handlers: HandlerState[] = [],
  endpoint: string,
): HttpHandler[] => {
  const target = `${trimEndpoint(endpoint)}${FORWARD_PATH}`;

  return handlers.map(handler =>
    http[handler.method](toMswPath(handler.url), async ({ request }) => {
      const headers = new Headers(request.headers);
      headers.set(FORWARD_URL_HEADER, request.url);
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD';

      let answered: Response;
      try {
        answered = await fetch(
          bypass(new URL(target, globalThis.location?.href ?? 'http://localhost').href, {
            method: request.method,
            headers,
            body: hasBody ? await request.arrayBuffer() : undefined,
            credentials: 'same-origin',
          }),
        );
      } catch {
        return HttpResponse.error();
      }

      if (answered.headers.has(FORWARD_PASSTHROUGH_HEADER)) return passthrough();
      return answered;
    }),
  );
};
