import { createControlApi } from './control';
import { ControlError, errorJson, json, readCookie, readJsonObject } from './http';
import { createHandlerMatcher } from './matcher';
import { labelOfAnswer, planAnswer, statusOfAnswer } from './respond';
import { appendLog, createSessionStore, releaseWaiters, ruleFor, spendRule } from './session';
import { CONTROL_PREFIX, DECIDE_PATH, SESSION_COOKIE, SESSION_HEADER, WHOAMI_PATH } from './types';

import type { DecideTarget, MockDecision, MockServer, MockServerOptions, TabRef } from './types';
import type { Scenario } from '../../types/handler';

/**
 * How long a server render waits for a tab's copy to reach the revision its
 * request names. Prototype runs saw at most 2.4 ms (ADR-0018); the bound is only
 * used up when the tab's request never comes.
 */
export const TAB_REVISION_WAIT_MS = 300;

const isControlPath = (pathname: string): boolean =>
  pathname === CONTROL_PREFIX || pathname.startsWith(`${CONTROL_PREFIX}/`);

/**
 * Creates the store of mock sessions an app serves from its own route
 * (`mountMockServer`). Each session keeps its own state, so one running app can
 * serve many tests and agents at once. The store only decides: the server
 * render's interceptor (`installMockingServer`) and the page's worker build each
 * response themselves from the decision, with their own handlers.
 */
export const createMockServer = (options: MockServerOptions): MockServer => {
  const matcher = createHandlerMatcher(options.mocks);
  const scenarios = new Map<string, Scenario>(
    (options.scenarios ?? []).map(scenario => [scenario.id, scenario]),
  );
  const sessions = createSessionStore(scenarios);
  const control = createControlApi({ matcher, scenarios, sessions, root: options.root });

  /**
   * Decides how a session answers a request the app sends to its backend, from
   * its method and url only, and records the decision in the session log. A
   * request no handler matches is not recorded: it is none of the session's business.
   */
  const decide = (target: DecideTarget, sessionId: string): MockDecision => {
    const match = matcher.match(target.method, target.url);
    if (!match) return { kind: 'passthrough', reason: 'no_handler' };

    const session = sessions.get(sessionId);
    if (!session) return { kind: 'unknownSession', session: sessionId };

    const startedAt = performance.now();
    const at = new Date().toISOString();
    const { entry, params } = match;
    const rule = ruleFor(session, entry.key);
    const plan = planAnswer(entry.handler, session.configs[entry.key], rule);
    const answered = plan.kind === 'answer';
    // A rule always answers, so its `times` is spent exactly when it is used.
    if (answered && rule) spendRule(rule);

    session.requests += 1;
    const url = new URL(target.url);
    appendLog(session, entry.key, {
      at,
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      method: target.method.toUpperCase(),
      path: url.pathname,
      query: url.search,
      handler: entry.handler.name,
      operation: entry.handler.description ?? null,
      source: answered ? (rule ? 'rule' : 'scenario') : 'passthrough',
      variant: answered ? labelOfAnswer(plan.answer) : null,
      ruleId: answered && rule ? rule.id : null,
      status: answered ? statusOfAnswer(entry.handler, plan.answer) : null,
      origin: target.origin ?? 'server',
      screen: session.lastScreen,
    });

    if (!answered) return { kind: 'passthrough', reason: plan.reason };
    return {
      kind: 'answer',
      key: entry.key,
      params,
      answer: plan.answer,
      ...(plan.delay !== undefined ? { delay: plan.delay } : {}),
    };
  };

  /** Session id a request carries in its header or cookie. */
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
    return json(decide({ method, url, origin: 'browser' }, id));
  };

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    try {
      if (!isControlPath(url.pathname)) {
        throw new ControlError(
          404,
          'not_found',
          `The mock server only serves paths below ${CONTROL_PREFIX}.`,
        );
      }
      if (url.pathname === WHOAMI_PATH && request.method === 'GET') return whoami(request);
      if (url.pathname === DECIDE_PATH) return await decideForPage(request);
      return await control.handle(request, url);
    } catch (error) {
      if (error instanceof ControlError) {
        return errorJson(error.status, error.code, error.message, error.extra);
      }
      return errorJson(
        500,
        'internal_error',
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  let warnedBehind = false;

  const readTab = async (ref: TabRef, { waitMs = TAB_REVISION_WAIT_MS } = {}) => {
    const { session, behind } = await sessions.readTab(ref, waitMs);
    if (behind && !warnedBehind) {
      warnedBehind = true;
      console.warn(
        `[MockingGUI Server] Tab ${ref.id} did not send its panel state (revision ${ref.revision}) ` +
          `within ${waitMs} ms, so the page was rendered from ` +
          `${session ? `revision ${session.revision}` : "the handlers' defaults"}. Shown once per process.`,
      );
    }
    if (!session) return null;
    session.requests += 1;
    return session.configs;
  };

  return {
    handle,
    decide,
    readTab,

    async close() {
      sessions.list().forEach(releaseWaiters);
    },
  };
};
