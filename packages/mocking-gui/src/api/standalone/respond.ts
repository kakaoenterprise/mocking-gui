import { delay as waitFor, HttpResponse } from 'msw';

import { HandlerType } from '../../types/handler';

import { getVariantKey } from '../../utils/common/keys';
import { createManualHandler } from '../../utils/handler/convertToMsw';

import type { Rule } from './session';
import type { DecidedAnswer, EngineHandler, InlineResponse, UnmockedReason } from './types';
import type { HandlerState, StoredHandlerVariants } from '../../types/handler';
import type { HttpHandler, JsonBodyType } from 'msw';

/**
 * Two steps, kept apart on purpose:
 *
 * - `planAnswer` runs where the session lives. It only reads the session and the
 *   handler definition, never the request, and its result is plain JSON.
 * - `buildAnswer` runs where the request is (the server render's interceptor,
 *   the page's worker) and turns that plan into a response with the handler's
 *   own MSW converter.
 */

export type Delay = StoredHandlerVariants['delay'];

/** What `planAnswer` settles on: an answer to build, or why there is none. */
export type Plan =
  | { kind: 'answer'; answer: DecidedAnswer; delay?: Delay }
  | { kind: 'unmocked'; reason: UnmockedReason };

/** A request rebuilt on the matched handler's own base, ready for its MSW matcher. */
export interface RunRequest {
  request: Request;
  /** Path parameters of the matched route. */
  params: Record<string, string>;
  /** Base for a path-only handler url, which MSW cannot resolve on its own in Node. */
  baseUrl?: string;
}

/** Name the result of a response function is filed under while it is turned into a response. */
const AUTO_VARIANT = 'auto';

const unmocked = (reason: UnmockedReason): Plan => ({ kind: 'unmocked', reason });

const withDelay = (delay: Delay | undefined) => (delay !== undefined ? { delay } : {});

/** Whether the handler, as it is now, still has what an answer names. */
const canBuild = (handler: EngineHandler, answer: DecidedAnswer): boolean => {
  if (answer.kind === 'variant') {
    return (handler.responseVariants ?? []).some(
      candidate => getVariantKey(candidate) === answer.variant,
    );
  }
  if (answer.kind === 'auto') return Boolean(handler.respond || handler.responseVariantsFn);
  return true;
};

/**
 * Settles which answer one request gets: the rule's answer and delay if a rule
 * applies (the stored delay does not), otherwise the session's stored config. A
 * handler that is off, has no usable variant or is a Swagger config gets no
 * answer, and neither does a rule whose answer the handler no longer has.
 */
export const planAnswer = (
  handler: EngineHandler,
  stored: StoredHandlerVariants | undefined,
  rule: Rule | null,
): Plan => {
  if (rule) {
    // Checked when the pick was made, but the handler may have been edited since
    // (`MockServer.update`). An answer nothing can build is no answer: the side
    // that holds the request would let it through while the log said "rule".
    if (!canBuild(handler, rule.answer)) return unmocked('variant_missing');
    return { kind: 'answer', answer: rule.answer, ...withDelay(rule.delay) };
  }

  if (!stored?.active) return unmocked('inactive');
  if (stored.type === HandlerType.SWAGGER) return unmocked('swagger_unsupported');

  const { delay } = stored;

  if (stored.type === HandlerType.MANUAL) {
    const variant = handler.responseVariants?.find(
      candidate => getVariantKey(candidate) === stored.variant,
    );
    if (!variant) return unmocked('variant_missing');
    return {
      kind: 'answer',
      answer: { kind: 'variant', variant: getVariantKey(variant) },
      ...withDelay(delay),
    };
  }

  if (stored.type === HandlerType.AUTO) {
    if (!handler.respond && !handler.responseVariantsFn) return unmocked('variant_missing');
    return { kind: 'answer', answer: { kind: 'auto' }, ...withDelay(delay) };
  }

  return unmocked('variant_missing');
};

/** Label of an answer in the log: the variant name, `auto`, `inline` or `fail`. */
export const labelOfAnswer = (answer: DecidedAnswer): string => {
  if (answer.kind === 'variant') return answer.variant;
  if (answer.kind === 'auto') return AUTO_VARIANT;
  return answer.kind === 'response' ? 'inline' : 'fail';
};

/** Status an answer will have, known before it is built. `null` for Auto. */
export const statusOfAnswer = (handler: EngineHandler, answer: DecidedAnswer): number | null => {
  if (answer.kind === 'variant') {
    return (
      handler.responseVariants?.find(candidate => getVariantKey(candidate) === answer.variant)
        ?.status ?? null
    );
  }
  if (answer.kind === 'response') return answer.response.status;
  return answer.kind === 'fail' ? 0 : null;
};

/**
 * Runs one MSW handler built by the existing converters, so the response rules
 * (rawBody first, delay, Auto) stay exactly the ones the worker and SSR use.
 */
const runMswHandler = async (handler: HttpHandler, run: RunRequest): Promise<Response | null> => {
  const result = await handler.run({
    request: run.request,
    requestId: globalThis.crypto.randomUUID(),
    resolutionContext: run.baseUrl ? { baseUrl: run.baseUrl } : undefined,
  });

  const response = result?.response;
  if (!response || response.headers.get('x-msw-intention') === 'passthrough') return null;
  return response;
};

/** The fields the Manual converter reads, without the (possibly async) response function. */
const manualStateOf = (handler: EngineHandler): HandlerState => ({
  name: handler.name,
  url: handler.url,
  method: handler.method,
  responseVariants: handler.responseVariants,
});

const cookiesOf = (request: Request): Record<string, string> => {
  const cookies: Record<string, string> = {};
  for (const pair of (request.headers.get('cookie') ?? '').split(';')) {
    const separator = pair.indexOf('=');
    if (separator === -1) continue;
    cookies[pair.slice(0, separator).trim()] = pair.slice(separator + 1).trim();
  }
  return cookies;
};

/**
 * Answers with the handler's response function. `respond` wins when both are
 * given. The result of `responseVariantsFn` is awaited, so the function may read
 * the request body. It is then turned into a response by the Manual converter,
 * so `rawBody` and `headers` follow the same rules as a named variant.
 */
const runAuto = async (
  handler: EngineHandler,
  delayValue: Delay | undefined,
  run: RunRequest,
): Promise<Response> => {
  if (handler.respond) {
    if (delayValue) await waitFor(delayValue);
    const response = await handler.respond(run.request, { params: run.params });
    if (!(response instanceof Response)) {
      throw new TypeError(`[MockingGUI] respond of "${handler.name}" must return a Response.`);
    }
    return response;
  }

  if (!handler.responseVariantsFn) {
    throw new TypeError(`[MockingGUI] "${handler.name}" has no response function for Auto.`);
  }

  // The function may consume the body, and MSW clones the request it runs.
  const manualRun: RunRequest = { ...run, request: run.request.clone() };
  const variant = await handler.responseVariantsFn({
    params: run.params,
    request: run.request,
    cookies: cookiesOf(run.request),
  });
  if (!variant || typeof variant.status !== 'number') {
    throw new TypeError(
      `[MockingGUI] responseVariantsFn of "${handler.name}" must return a variant with a status.`,
    );
  }

  const response = await runMswHandler(
    createManualHandler(
      { ...manualStateOf(handler), responseVariants: [{ ...variant, name: AUTO_VARIANT }] },
      { active: true, type: HandlerType.MANUAL, variant: AUTO_VARIANT, delay: delayValue },
    ),
    manualRun,
  );
  if (!response) {
    throw new Error(`[MockingGUI] The answer of "${handler.name}" could not be built.`);
  }
  return response;
};

const inlineResponse = ({ status, headers, body, text }: InlineResponse): Response =>
  text !== undefined
    ? HttpResponse.text(text, { status, headers })
    : HttpResponse.json((body ?? null) as JsonBodyType, { status, headers });

/**
 * Builds the response a plan asks for with the handler's own converters.
 * `fail` is a network-error response (`Response.error()`): the caller turns it
 * into whatever a dropped connection is where it runs. Resolves to `null` when
 * the handler's MSW matcher does not accept the request.
 */
export const buildAnswer = async (
  handler: EngineHandler,
  answer: DecidedAnswer,
  delay: Delay | undefined,
  run: RunRequest,
): Promise<Response | null> => {
  if (answer.kind === 'variant') {
    return runMswHandler(
      createManualHandler(manualStateOf(handler), {
        active: true,
        type: HandlerType.MANUAL,
        variant: answer.variant,
        delay: delay ?? 0,
      }),
      run,
    );
  }

  if (answer.kind === 'auto') return runAuto(handler, delay, run);

  if (delay) await waitFor(delay);
  return answer.kind === 'response' ? inlineResponse(answer.response) : Response.error();
};
