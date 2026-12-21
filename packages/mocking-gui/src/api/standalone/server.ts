import { createControlApi } from './control';
import { isPreflight, preflightResponse, withCors } from './cors';
import { answerFromDecision } from './decision';
import { ControlError, errorJson, json, readCookie, readJsonObject, setHeaders } from './http';
import { createHandlerMatcher } from './matcher';
import { listenNodeServer } from './nodeHttp';
import { buildAnswer, labelOfAnswer, planAnswer, statusOfAnswer } from './respond';
import { appendLog, armAfter, createSessionStore, decide, releaseWaiters } from './session';
import {
  CONTROL_PREFIX,
  DECIDE_PATH,
  DEFAULT_SESSION_ID,
  SESSION_COOKIE,
  SESSION_HEADER,
  SESSION_PATH_PATTERN,
  WHOAMI_PATH,
} from './types';

import type { HandlerEntry, HandlerMatch } from './matcher';
import type { NodeServerHandle } from './nodeHttp';
import type { Plan, RunRequest } from './respond';
import type { Session } from './session';
import type {
  DecideTarget,
  LogEntry,
  MockDecision,
  MockServer,
  MockServerOptions,
  UnmockedReason,
} from './types';
import type { Scenario } from '../../types/handler';

/** What answered one mock request: the response plus the facts the log keeps about it. */
interface Outcome {
  response: Response;
  entry: HandlerEntry | null;
  source: LogEntry['source'];
  variant: string | null;
  ruleId: string | null;
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const isControlPath = (pathname: string): boolean =>
  pathname === CONTROL_PREFIX || pathname.startsWith(`${CONTROL_PREFIX}/`);

const readBody = async (request: Request): Promise<ArrayBuffer | null> => {
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  const body = await request.arrayBuffer();
  return body.byteLength > 0 ? body : null;
};

/**
 * Rebuilds the request on the base the matched handler was declared with, so the
 * handler's own MSW matcher accepts it no matter which host the server runs on.
 */
const toRunRequest = (
  { entry, params }: HandlerMatch,
  request: Request,
  url: URL,
  pathname: string,
  body: ArrayBuffer | null,
): RunRequest => {
  const isOwnOrigin = entry.runBase === '' || entry.runBase === '*';
  const base = isOwnOrigin ? url.origin : entry.runBase;

  return {
    request: new Request(`${base}${pathname}${url.search}`, {
      method: request.method,
      headers: request.headers,
      body,
    }),
    params,
    baseUrl: entry.runBase === '' ? url.origin : undefined,
  };
};

const unmockedResponse = (
  method: string,
  path: string,
  reason: UnmockedReason,
  nearest: string[],
): Response =>
  setHeaders(
    json(
      {
        error: 'not_mocked',
        message: `No mock answered ${method} ${path} (${reason}).`,
        method,
        path,
        reason,
        nearest,
      },
      501,
    ),
    { 'x-mogu-source': 'unhandled' },
  );

const originOf = (request: Request): LogEntry['origin'] =>
  request.headers.has('origin') || request.headers.has('sec-fetch-mode') ? 'browser' : 'server';

/**
 * Creates a mock server that lives outside the app under test. It serves the
 * same handler configs and scenarios as the worker, but keeps the state per
 * session, so one server can serve many tests, capture workers and agents at once.
 */
export const createMockServer = (options: MockServerOptions): MockServer => {
  const matcher = createHandlerMatcher(options.mocks, options.baseUrl);
  const scenarios = new Map<string, Scenario>(
    (options.scenarios ?? []).map(scenario => [scenario.id, scenario]),
  );
  const sessions = createSessionStore(scenarios);
  const control = createControlApi({ matcher, scenarios, sessions, root: options.root });
  const { defaultScenario } = options;

  if (defaultScenario !== undefined && !scenarios.has(defaultScenario)) {
    throw new Error(
      `[MockingGUI] defaultScenario "${defaultScenario}" is not in the scenarios passed to createMockServer.`,
    );
  }

  /**
   * Finds the session of a mock request and the path to match. The id comes
   * from the header, then the `/s/<id>` path prefix, then the cookie, then the
   * default session. A path prefix is always cut off, whichever one supplied the id.
   */
  const resolveSession = (request: Request, url: URL): { session: Session; pathname: string } => {
    const prefixed = url.pathname.match(SESSION_PATH_PATTERN);
    const pathname = prefixed ? prefixed[2] || '/' : url.pathname;

    const id =
      request.headers.get(SESSION_HEADER) ||
      (prefixed ? safeDecode(prefixed[1]) : null) ||
      readCookie(request.headers.get('cookie'), SESSION_COOKIE) ||
      (defaultScenario !== undefined ? DEFAULT_SESSION_ID : null);

    if (!id) {
      throw new ControlError(
        400,
        'session_required',
        `Send the session id in the "${SESSION_HEADER}" header, a "/s/<id>" path prefix or the "${SESSION_COOKIE}" cookie.`,
      );
    }

    if (id === DEFAULT_SESSION_ID && defaultScenario !== undefined && !sessions.get(id)) {
      const session = sessions.create(
        { scenario: defaultScenario, label: 'default' },
        DEFAULT_SESSION_ID,
      );
      return { session, pathname };
    }
    return { session: sessions.require(id), pathname };
  };

  /**
   * Settles the answer of one request to a handler from the session alone:
   * spends the rules it applies and arms the ones waiting for this handler.
   */
  const planFor = (
    session: Session,
    entry: HandlerEntry,
  ): { plan: Plan; source: LogEntry['source']; ruleId: string | null } => {
    const stored = session.configs[entry.key];
    const decision = decide(session, entry.key);
    armAfter(session, entry.key);
    return {
      plan: planAnswer(entry.handler, stored, decision),
      source: decision.answerRule ? 'rule' : 'scenario',
      ruleId: decision.answerRule?.id ?? decision.delayRule?.id ?? null,
    };
  };

  const mockHeaders = (entry: HandlerEntry, variant: string, source: LogEntry['source']) => ({
    'x-mogu-handler': encodeURIComponent(entry.handler.description ?? entry.handler.name),
    'x-mogu-variant': encodeURIComponent(variant),
    'x-mogu-source': source,
  });

  /** Decides and builds the answer for one mock request the server received itself. */
  const answer = async (
    session: Session,
    request: Request,
    url: URL,
    pathname: string,
  ): Promise<Outcome> => {
    const { method } = request;
    const match = matcher.match(method, pathname);

    if (!match) {
      return {
        response: unmockedResponse(
          method,
          pathname,
          'no_handler',
          matcher.nearestByPath(method, pathname),
        ),
        entry: null,
        source: 'unhandled',
        variant: null,
        ruleId: null,
      };
    }

    const { entry } = match;
    const { plan, source, ruleId } = planFor(session, entry);
    const unanswered = (reason: UnmockedReason): Outcome => ({
      response: unmockedResponse(method, pathname, reason, [entry.handler.name]),
      entry,
      source: 'unhandled',
      variant: null,
      ruleId: null,
    });

    if (plan.kind === 'unmocked') return unanswered(plan.reason);

    const variant = labelOfAnswer(plan.answer);
    let response: Response | null;
    try {
      const run = toRunRequest(match, request, url, pathname, await readBody(request));
      response = await buildAnswer(entry.handler, plan.answer, plan.delay, run);
    } catch (error) {
      return {
        response: errorJson(
          500,
          'handler_error',
          error instanceof Error ? error.message : String(error),
        ),
        entry,
        source,
        variant,
        ruleId,
      };
    }

    if (!response) return unanswered('no_handler');

    return {
      response: setHeaders(response, mockHeaders(entry, variant, source)),
      entry,
      source,
      variant,
      ruleId,
    };
  };

  /** Answers one mock request for a session and records it in the session log. */
  const runMock = async (
    session: Session,
    request: Request,
    url: URL,
    pathname: string,
  ): Promise<Outcome> => {
    const startedAt = performance.now();
    const at = new Date().toISOString();
    const screen = session.lastScreen;

    session.requests += 1;
    session.pending += 1;
    let outcome: Outcome;
    try {
      outcome = await answer(session, request, url, pathname);
    } finally {
      session.pending -= 1;
    }

    const { response, entry } = outcome;
    appendLog(session, entry?.key ?? null, {
      at,
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      method: request.method,
      path: pathname,
      query: url.search,
      handler: entry?.handler.name ?? null,
      operation: entry?.handler.description ?? null,
      source: outcome.source,
      variant: outcome.variant,
      ruleId: outcome.ruleId,
      status: response.type === 'error' ? 0 : response.status,
      origin: originOf(request),
      screen,
    });
    return outcome;
  };

  const handleMock = async (request: Request, url: URL): Promise<Response> => {
    const { session, pathname } = resolveSession(request, url);
    return (await runMock(session, request, url, pathname)).response;
  };

  const base =
    options.baseUrl && options.baseUrl !== '*' ? options.baseUrl.replace(/\/+$/, '') : '';

  /** Path of an app request as the matcher sees it: the request url without `baseUrl` or its origin. */
  const appPathname = (url: URL): string => {
    const href = `${url.origin}${url.pathname}`;
    if (base && (href === base || href.startsWith(`${base}/`))) {
      return href.slice(base.length) || '/';
    }
    return url.pathname;
  };

  /** A handler declared for another host must not answer a request that only shares its path. */
  const servesUrl = (entry: HandlerEntry, url: URL): boolean => {
    if (entry.runBase === '' || entry.runBase === '*' || entry.runBase.includes('*')) return true;
    const href = `${url.origin}${url.pathname}`;
    return href === entry.runBase || href.startsWith(`${entry.runBase}/`);
  };

  /**
   * Decides how a session answers a request the app sends to its backend, from
   * its method and url only, and records the decision in the session log.
   */
  const decideWithSource = (
    target: DecideTarget,
    sessionId: string,
  ): { decision: MockDecision; source: LogEntry['source'] } => {
    const url = new URL(target.url);
    const pathname = appPathname(url);
    const match = matcher.match(target.method, pathname);
    if (!match || !servesUrl(match.entry, url)) {
      return { decision: { kind: 'passthrough', reason: 'no_handler' }, source: 'unhandled' };
    }

    const session = sessions.get(sessionId);
    if (!session) {
      return { decision: { kind: 'unknownSession', session: sessionId }, source: 'unhandled' };
    }

    const startedAt = performance.now();
    const at = new Date().toISOString();
    const screen = session.lastScreen;
    session.requests += 1;

    const { entry, params } = match;
    const { plan, source, ruleId } = planFor(session, entry);
    const answered = plan.kind === 'answer';

    appendLog(session, entry.key, {
      at,
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      method: target.method.toUpperCase(),
      path: pathname,
      query: url.search,
      handler: entry.handler.name,
      operation: entry.handler.description ?? null,
      source: answered ? source : 'unhandled',
      variant: answered ? labelOfAnswer(plan.answer) : null,
      ruleId: answered ? ruleId : null,
      status: answered ? statusOfAnswer(entry.handler, plan.answer) : 501,
      origin: target.origin ?? 'server',
      screen,
    });

    if (!answered)
      return { decision: { kind: 'passthrough', reason: plan.reason }, source: 'unhandled' };
    return {
      decision: {
        kind: 'answer',
        key: entry.key,
        params,
        answer: plan.answer,
        ...(plan.delay !== undefined ? { delay: plan.delay } : {}),
      },
      source,
    };
  };

  const decideRequest = (target: DecideTarget, sessionId: string): MockDecision =>
    decideWithSource(target, sessionId).decision;

  /**
   * Answers a request the app sends to its backend, in this process. Decides
   * first, from the method and url; only an answer reads the request, through a
   * clone, so a request that is let through still has its body.
   */
  const respond = async (request: Request, sessionId: string): Promise<Response | null> => {
    let decision: MockDecision;
    let source: LogEntry['source'];
    try {
      ({ decision, source } = decideWithSource(
        { method: request.method, url: request.url, origin: originOf(request) },
        sessionId,
      ));
    } catch (error) {
      return errorJson(
        500,
        'internal_error',
        error instanceof Error ? error.message : String(error),
      );
    }
    if (decision.kind !== 'answer') return answerFromDecision(decision, () => null, request);

    const entry = matcher.byKey(decision.key);
    if (!entry) return null;
    const url = new URL(request.url);
    try {
      const copy = request.clone();
      const run = toRunRequest(
        { entry, params: decision.params },
        copy,
        url,
        appPathname(url),
        await readBody(copy),
      );
      const response = await buildAnswer(entry.handler, decision.answer, decision.delay, run);
      if (!response) return null;
      return setHeaders(response, mockHeaders(entry, labelOfAnswer(decision.answer), source));
    } catch (error) {
      return errorJson(
        500,
        'handler_error',
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  /** Session id a request carries in its header or cookie, without a path prefix. */
  const carriedSessionId = (request: Request): string | null =>
    request.headers.get(SESSION_HEADER) ||
    readCookie(request.headers.get('cookie'), SESSION_COOKIE) ||
    null;

  /** `GET <control>/whoami`: lets a page find out whether it runs inside a session. */
  const whoami = (request: Request): Response => {
    const id = carriedSessionId(request);
    return json({ id, known: id !== null && sessions.get(id) !== null });
  };

  /**
   * `POST <control>/decide`: tells the calling page how its session answers a
   * request the page is about to send. Only `{ method, url }` of that request
   * travel; the page builds the response itself from the decision.
   */
  const decideForPage = async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') {
      throw new ControlError(
        405,
        'method_not_allowed',
        `${request.method} is not supported on this path.`,
      );
    }
    const id = carriedSessionId(request);
    if (!id) {
      throw new ControlError(
        400,
        'session_required',
        `Send the session id in the "${SESSION_HEADER}" header or the "${SESSION_COOKIE}" cookie.`,
      );
    }
    const { method, url } = await readJsonObject(request);
    if (typeof method !== 'string' || !method || typeof url !== 'string' || !URL.canParse(url)) {
      throw new ControlError(
        400,
        'invalid_body',
        'Send the "method" and the absolute "url" of the original request.',
      );
    }
    return json(decideRequest({ method, url, origin: 'browser' }, id));
  };

  const handleControl = (request: Request, url: URL): Response | Promise<Response> => {
    if (url.pathname === WHOAMI_PATH && request.method === 'GET') return whoami(request);
    if (url.pathname === DECIDE_PATH) return decideForPage(request);
    return control.handle(request, url);
  };

  const handle = async (request: Request): Promise<Response> => {
    if (isPreflight(request)) return preflightResponse(request);

    const url = new URL(request.url);
    let response: Response;
    try {
      response = isControlPath(url.pathname)
        ? await handleControl(request, url)
        : await handleMock(request, url);
    } catch (error) {
      response =
        error instanceof ControlError
          ? errorJson(error.status, error.code, error.message, error.extra)
          : errorJson(
              500,
              'internal_error',
              error instanceof Error ? error.message : String(error),
            );
    }
    return withCors(response, request);
  };

  let nodeServer: NodeServerHandle | null = null;

  return {
    handle,
    respond,
    decide: decideRequest,

    async listen(port = 0, host = '127.0.0.1') {
      if (nodeServer) throw new Error('[MockingGUI] The mock server is already listening.');
      nodeServer = await listenNodeServer(handle, port, host);
      return nodeServer.address;
    },

    async close() {
      sessions.list().forEach(releaseWaiters);
      const current = nodeServer;
      nodeServer = null;
      await current?.close();
    },
  };
};
