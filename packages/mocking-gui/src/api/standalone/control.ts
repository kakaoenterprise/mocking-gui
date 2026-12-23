import { ControlError, errorJson, json, readJsonObject } from './http';
import { parsePick, requireHandler } from './pick';
import {
  addRule,
  LOG_LIMIT,
  parseConfigs,
  parseTabConfigs,
  readLog,
  waitForRequests,
} from './session';
import { MAX_TAB_REVISION } from './tabRef';
import { CONTROL_PREFIX, SESSION_COOKIE, SESSION_HEADER } from './types';
import { isUuidV4 } from '../../utils/common/id';
import { getVariantKey } from '../../utils/common/keys';

import type { HandlerMatcher } from './matcher';
import type { CreateSessionInput, Rule, Session, SessionStore } from './session';
import type { Scenario } from '../../types/handler';

export interface ControlContext {
  matcher: HandlerMatcher;
  scenarios: ReadonlyMap<string, Scenario>;
  sessions: SessionStore;
  /** Folder the server was started for. Reported by the health endpoint when set. */
  root?: string;
}

export interface ControlApi {
  handle(request: Request, url: URL): Promise<Response>;
}

const DEFAULT_WAIT_TIMEOUT_MS = 5000;
const MAX_WAIT_TIMEOUT_MS = 60_000;

const noContent = (): Response => new Response(null, { status: 204 });

const optionalString = (body: Record<string, unknown>, field: string): string | undefined => {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value) {
    throw new ControlError(400, 'invalid_body', `"${field}" must be a non-empty string.`);
  }
  return value;
};

const requiredString = (body: Record<string, unknown>, field: string): string => {
  const value = optionalString(body, field);
  if (value === undefined) {
    throw new ControlError(400, 'invalid_body', `"${field}" is required.`);
  }
  return value;
};

const rejectUnknownFields = (body: Record<string, unknown>, allowed: readonly string[]) => {
  const unknown = Object.keys(body).filter(field => !allowed.includes(field));
  if (unknown.length > 0) {
    throw new ControlError(400, 'invalid_body', `Unknown field(s): ${unknown.join(', ')}.`, {
      allowed,
    });
  }
};

/** Reads a non-negative integer query parameter. */
const intParam = (url: URL, name: string, fallback: number, minimum = 0): number => {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;

  // Plain digits only: `Number` would also read "1e2", "0x10", "+3" and " 5".
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new ControlError(
      400,
      'invalid_query',
      `"${name}" must be an integer of at least ${minimum}.`,
    );
  }
  return value;
};

/** `count` of a wait: the store keeps that many requests of one handler to count. */
const waitCount = (url: URL): number => {
  const count = intParam(url, 'count', 1, 1);
  if (count > LOG_LIMIT) {
    throw new ControlError(400, 'invalid_query', `"count" must be at most ${LOG_LIMIT}.`);
  }
  return count;
};

/**
 * `name` of a scenario the caller wrote out as `configs`. With a registered
 * scenario or a session to copy (`source`) the name comes from there, so one
 * given next to it is refused rather than ignored.
 */
const scenarioNameOf = (
  body: Record<string, unknown>,
  source: string | undefined,
): string | undefined => {
  const name = optionalString(body, 'name');
  if (name !== undefined && (source !== undefined || body.configs === undefined)) {
    throw new ControlError(
      400,
      'invalid_body',
      '"name" names a scenario written out as "configs"; it cannot be given with "scenario" or "from".',
    );
  }
  return name;
};

const methodNotAllowed = (method: string) =>
  new ControlError(405, 'method_not_allowed', `${method} is not supported on this path.`);

const safeDecode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const createControlApi = ({
  matcher,
  scenarios,
  sessions,
  root,
}: ControlContext): ControlApi => {
  const summaryOf = (session: Session) => ({
    id: session.id,
    kind: session.kind,
    ...(session.kind === 'tab' ? { revision: session.revision } : {}),
    label: session.label,
    scenario: session.scenario,
    createdAt: session.createdAt,
    requests: session.requests,
    lastScreen: session.lastScreen,
  });

  const ruleView = (rule: Rule) => ({
    id: rule.id,
    key: rule.key,
    handler: matcher.byKey(rule.key)?.handler.name ?? null,
    kind: rule.answer.kind,
    ...(rule.answer.kind === 'variant' ? { variant: rule.answer.variant } : {}),
    ...(rule.answer.kind === 'response' ? { response: rule.answer.response } : {}),
    ...(rule.delay !== undefined ? { delay: rule.delay } : {}),
    ...(rule.times !== undefined ? { times: rule.times, remaining: rule.remaining } : {}),
  });

  const detailOf = (session: Session) => ({
    ...summaryOf(session),
    configs: session.configs,
    rules: session.rules.map(ruleView),
  });

  /** What a caller needs to attach a browser or a server to the new session. */
  const connectionOf = (session: Session) => ({
    id: session.id,
    label: session.label,
    scenario: session.scenario,
    header: { name: SESSION_HEADER, value: session.id },
    cookie: { name: SESSION_COOKIE, value: session.id },
  });

  const createSession = async (request: Request): Promise<Response> => {
    const body = await readJsonObject(request);
    rejectUnknownFields(body, ['scenario', 'from', 'configs', 'label', 'name']);

    const input: CreateSessionInput = {
      scenario: optionalString(body, 'scenario'),
      from: optionalString(body, 'from'),
      label: optionalString(body, 'label'),
      configs: body.configs === undefined ? undefined : parseConfigs(body.configs, matcher),
    };
    const name = scenarioNameOf(body, input.scenario ?? input.from);
    const session = sessions.create(input);
    if (name !== undefined) session.scenario = name;
    return json(connectionOf(session), 201);
  };

  const sessionRoute = async (
    request: Request,
    url: URL,
    session: Session,
    action: string | undefined,
  ): Promise<Response> => {
    const { method } = request;

    // A tab session is a copy the tab keeps up to date: it can be read or dropped,
    // not steered. Start an agent session `from` it to steer its state.
    if (session.kind === 'tab' && action !== undefined) {
      throw new ControlError(
        409,
        'tab_session',
        `"${session.id}" is a tab session; create a session "from" it to change its state.`,
        { session: session.id },
      );
    }

    if (action === undefined) {
      if (method === 'GET') return json(detailOf(session));
      if (method === 'DELETE') {
        sessions.delete(session.id);
        return noContent();
      }
      throw methodNotAllowed(method);
    }

    if (action === 'scenario') {
      if (method !== 'PUT') throw methodNotAllowed(method);
      const body = await readJsonObject(request);
      rejectUnknownFields(body, ['scenario', 'configs', 'name']);
      if (body.configs !== undefined) {
        // A scenario written out by the caller (e.g. one built with `defineScenario`),
        // for servers that were not started with it.
        if (body.scenario !== undefined) {
          throw new ControlError(
            400,
            'invalid_body',
            'Give either "scenario" or "configs", not both.',
          );
        }
        // Everything is read before anything is assigned: a refused body
        // leaves the session as it was.
        const configs = parseConfigs(body.configs, matcher);
        const name = scenarioNameOf(body, undefined);
        session.configs = configs;
        session.scenario = name ?? null;
        session.rules = [];
      } else {
        const scenario = requiredString(body, 'scenario');
        scenarioNameOf(body, scenario);
        sessions.applyScenario(session, scenario);
      }
      return json({ id: session.id, scenario: session.scenario });
    }

    if (action === 'picks') {
      if (method === 'POST') {
        const rule = addRule(session, parsePick(await readJsonObject(request), matcher));
        return json({ ruleId: rule.id }, 201);
      }
      if (method === 'DELETE') {
        session.rules = [];
        return noContent();
      }
      throw methodNotAllowed(method);
    }

    if (action === 'mark') {
      if (method !== 'POST') throw methodNotAllowed(method);
      const body = await readJsonObject(request);
      rejectUnknownFields(body, ['screen']);
      session.lastScreen = requiredString(body, 'screen');
      return json({ seq: session.lastSeq });
    }

    if (action === 'log') {
      if (method !== 'GET') throw methodNotAllowed(method);
      const handlerRef = url.searchParams.get('handler');
      const entries = readLog(session, {
        since: intParam(url, 'since', 0),
        key: handlerRef ? requireHandler(matcher, handlerRef).key : undefined,
        screen: url.searchParams.get('screen') || undefined,
      });
      return json({ entries, lastSeq: session.lastSeq });
    }

    if (action === 'wait') {
      if (method !== 'GET') throw methodNotAllowed(method);
      const handlerRef = url.searchParams.get('handler');
      if (!handlerRef) {
        throw new ControlError(400, 'invalid_query', '"handler" is required.');
      }
      const result = await waitForRequests(
        session,
        requireHandler(matcher, handlerRef).key,
        waitCount(url),
        intParam(url, 'since', 0),
        Math.min(intParam(url, 'timeout', DEFAULT_WAIT_TIMEOUT_MS), MAX_WAIT_TIMEOUT_MS),
      );
      return json(result);
    }

    throw new ControlError(404, 'not_found', 'No control API matches this path.');
  };

  const route = async (request: Request, url: URL, segments: string[]): Promise<Response> => {
    const { method } = request;
    const [resource, id, action, ...rest] = segments;

    if (resource === undefined || (resource === 'health' && id === undefined)) {
      if (method !== 'GET') throw methodNotAllowed(method);
      return json({
        ok: true,
        handlers: matcher.entries.length,
        scenarios: scenarios.size,
        sessions: sessions.list().length,
        ...(root !== undefined ? { root } : {}),
      });
    }

    if (resource === 'handlers' && id === undefined) {
      if (method !== 'GET') throw methodNotAllowed(method);
      return json(
        matcher.entries.map(({ handler, key }) => ({
          name: handler.name,
          description: handler.description ?? null,
          method: handler.method.toUpperCase(),
          url: handler.url,
          key,
          variants: (handler.responseVariants ?? []).map(getVariantKey),
          auto: Boolean(handler.respond ?? handler.responseVariantsFn),
        })),
      );
    }

    if (resource === 'scenarios' && id === undefined) {
      if (method !== 'GET') throw methodNotAllowed(method);
      return json(
        Array.from(scenarios.values()).map(scenario => ({
          id: scenario.id,
          name: scenario.name,
          description: scenario.description ?? null,
        })),
      );
    }

    if (resource === 'sessions' && id === undefined) {
      if (method === 'GET') return json(sessions.list().map(summaryOf));
      if (method === 'POST') return createSession(request);
      throw methodNotAllowed(method);
    }

    if (resource === 'tabs' && id !== undefined && action === undefined) {
      // POST because the tab sends it with `navigator.sendBeacon`, which can only POST.
      if (method !== 'POST') throw methodNotAllowed(method);
      if (!isUuidV4(id)) {
        throw new ControlError(400, 'invalid_tab', 'A tab id is a lowercase UUID v4.');
      }
      const body = await readJsonObject(request);
      rejectUnknownFields(body, ['revision', 'configs']);
      const { revision } = body;
      if (
        typeof revision !== 'number' ||
        !Number.isInteger(revision) ||
        revision < 0 ||
        revision > MAX_TAB_REVISION
      ) {
        throw new ControlError(
          400,
          'invalid_body',
          `"revision" must be an integer from 0 to ${MAX_TAB_REVISION}.`,
        );
      }
      const applied = sessions.putTab(id, revision, parseTabConfigs(body.configs));
      return json({ id, revision, applied });
    }

    if (resource === 'sessions' && id !== undefined && rest.length === 0) {
      return sessionRoute(request, url, sessions.require(id), action);
    }

    throw new ControlError(404, 'not_found', 'No control API matches this path.');
  };

  return {
    async handle(request, url) {
      try {
        const segments = url.pathname
          .slice(CONTROL_PREFIX.length)
          .split('/')
          .filter(Boolean)
          .map(safeDecode);
        return await route(request, url, segments);
      } catch (error) {
        if (error instanceof ControlError) {
          return errorJson(error.status, error.code, error.message, error.extra);
        }
        throw error;
      }
    },
  };
};
