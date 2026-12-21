import { errorJson } from './http';
import { buildAnswer } from './respond';

import type { EngineHandler, MockDecision } from './types';
import type { HandlerConfigOption } from '../../types/config';

/** Path parameters as MSW gives them, flattened to strings like the matcher's. */
export const toParams = (params: Record<string, unknown> | undefined): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(params ?? {})) {
    if (typeof value === 'string') result[name] = value;
    else if (Array.isArray(value)) result[name] = value.join('/');
    else result[name] = '';
  }
  return result;
};

export interface AnswerOptions {
  /** Base for a path-only handler url. Needed in Node, where MSW cannot resolve one. */
  baseUrl?: string;
}

/**
 * Turns a session's decision into the response for the request it was made for,
 * with the caller's own handler definitions. Resolves to `null` when the request
 * should go to the real backend: the caller lets it through (`passthrough()`).
 *
 * The request is only read through a clone, so it is still intact when it is
 * let through. A `fail` answer is `Response.error()`, which MSW turns into a
 * network error of the app's fetch, in the browser and in Node alike.
 */
export const answerFromDecision = async (
  decision: MockDecision,
  handlerFor: (key: string) => HandlerConfigOption | null | undefined,
  request: Request,
  { baseUrl }: AnswerOptions = {},
): Promise<Response | null> => {
  if (decision.kind === 'passthrough') return null;

  if (decision.kind === 'unknownSession') {
    // A stale session id must not silently fall back to the real backend.
    return errorJson(404, 'unknown_session', `No session has the id "${decision.session}".`, {
      session: decision.session,
    });
  }

  const handler = handlerFor(decision.key);
  if (!handler) return null;

  return buildAnswer(handler as EngineHandler, decision.answer, decision.delay, {
    request: request.clone(),
    params: decision.params,
    baseUrl,
  });
};
