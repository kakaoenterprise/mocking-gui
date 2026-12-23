import { ControlError, isRecord } from './http';
import { HandlerType } from '../../types/handler';

import type { HandlerMatcher } from './matcher';
import type { DecidedAnswer, LogEntry, TabRef } from './types';
import type { Scenario, StoredHandlerVariants } from '../../types/handler';

/** What a pick answers with. Same shape as the answer of a decision. */
export type RuleAnswer = DecidedAnswer;

/** One pick laid over the scenario. Rules are consulted newest first. */
export interface Rule {
  id: string;
  /** Key of the handler the rule applies to. */
  key: string;
  answer: RuleAnswer;
  /** Milliseconds to wait before this rule's answer. */
  delay?: number;
  /** How many requests the rule was created for, and how many it can still answer. */
  times?: number;
  remaining?: number;
}

export type NewRule = Omit<Rule, 'id'>;

interface LogRecord {
  /** Handler key, kept beside the entry so queries can filter without the name. */
  key: string | null;
  entry: LogEntry;
}

interface Waiter {
  key: string;
  since: number;
  count: number;
  finish(ok: boolean): void;
}

export interface WaitResult {
  ok: boolean;
  count: number;
}

/**
 * One isolated mock state. Each test, capture worker or agent gets its own, so
 * responses never leak between them even though they share one server.
 */
export interface Session {
  id: string;
  /**
   * `agent`: created through the control API; the store holds its state (ADR-0017).
   * `tab`: a copy of one browser tab's panel state, kept for server rendering (ADR-0018).
   */
  kind: 'agent' | 'tab';
  /** Revision of a tab session's copy; `0` for an agent session. */
  revision: number;
  /** `Date.now()` of the last write or read of a tab session. */
  touchedAt: number;
  label: string | null;
  /** Scenario the base configs came from, if any. */
  scenario: string | null;
  createdAt: string;
  /** Handler key → stored config. A handler without an entry is off. */
  configs: Record<string, StoredHandlerVariants>;
  rules: Rule[];
  /** Number of rules ever added; the next rule id is `r${ruleCount + 1}`. */
  ruleCount: number;
  /** Number of requests decided, passed through included. */
  requests: number;
  lastScreen: string | null;
  records: LogRecord[];
  /**
   * `seq` of the newest requests of each handler, by handler key. Kept apart
   * from `records` so a `wait` still counts a handler's requests after other
   * traffic pushed them out of the log.
   */
  seqs: Map<string, number[]>;
  lastSeq: number;
  waiters: Set<Waiter>;
}

export interface CreateSessionInput {
  scenario?: string;
  from?: string;
  configs?: Record<string, StoredHandlerVariants>;
  label?: string;
}

export interface LogFilter {
  since: number;
  key?: string;
  screen?: string;
}

export interface SessionStore {
  /**
   * Keeps the copy of a tab's panel state. Creates the tab session or replaces its
   * configs; a revision older than the copy is ignored, so a late request never
   * undoes a newer one. Returns whether the copy changed hands to this revision.
   */
  putTab(id: string, revision: number, configs: Record<string, StoredHandlerVariants>): boolean;
  /**
   * The tab session a request names, once its copy has reached the request's
   * revision or `waitMs` has passed. `null` when the server has no copy of the tab.
   */
  readTab(ref: TabRef, waitMs: number): Promise<{ session: Session | null; behind: boolean }>;
  create(input: CreateSessionInput, id?: string): Session;
  get(id: string): Session | null;
  /** Like `get`, but raises a 404 `unknown_session`. */
  require(id: string): Session;
  delete(id: string): boolean;
  list(): Session[];
  /** Replaces the base configs with a scenario and drops every rule. */
  applyScenario(session: Session, scenarioId: string): void;
}

/**
 * A tab session nobody wrote or read for this long is dropped: the server cannot
 * tell when a tab closes. The tab sends its state again when it loads or is shown.
 */
export const TAB_SESSION_TTL_MS = 30 * 60 * 1000;

/** Oldest log entries are dropped past this size; `seq` keeps counting. */
/** Entries the log keeps, and requests of one handler a `wait` can count. */
export const LOG_LIMIT = 5000;

/** The longest delay a timer holds (`setTimeout` takes a 32-bit number of ms). */
export const MAX_DELAY_MS = 2 ** 31 - 1;

const HANDLER_TYPES: readonly unknown[] = Object.values(HandlerType);

const cloneConfigs = (
  configs: Record<string, StoredHandlerVariants>,
): Record<string, StoredHandlerVariants> =>
  Object.fromEntries(Object.entries(configs).map(([key, config]) => [key, { ...config }]));

const isHandlerType = (value: unknown): value is HandlerType => HANDLER_TYPES.includes(value);

const isUsableDelay = (delay: unknown): delay is NonNullable<StoredHandlerVariants['delay']> =>
  delay === 'real' ||
  delay === 'infinite' ||
  (typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 && delay <= MAX_DELAY_MS);

const parseStoredConfig = (
  key: string,
  value: unknown,
  { dropUnusableDelay = false }: { dropUnusableDelay?: boolean } = {},
): StoredHandlerVariants => {
  const invalid = (detail: string) =>
    new ControlError(400, 'invalid_body', `configs["${key}"]: ${detail}`);

  if (!isRecord(value)) throw invalid('must be an object.');

  const { active, type, variant } = value;
  const delay = dropUnusableDelay && !isUsableDelay(value.delay) ? undefined : value.delay;
  if (typeof active !== 'boolean') throw invalid('"active" must be a boolean.');
  if (type !== null && !isHandlerType(type)) {
    throw invalid('"type" must be "Manual", "Auto", "Swagger" or null.');
  }
  if (variant !== undefined && typeof variant !== 'string') {
    throw invalid('"variant" must be a string.');
  }
  if (delay !== undefined && !isUsableDelay(delay)) {
    throw invalid(`"delay" must be a number from 0 to ${MAX_DELAY_MS}, "real" or "infinite".`);
  }

  return {
    active,
    type,
    ...(variant !== undefined ? { variant } : {}),
    ...(delay !== undefined ? { delay } : {}),
  };
};

/**
 * Validates the `configs` of a tab session. Unlike `parseConfigs`, a key the
 * server does not know is kept: the tab's panel may hold Swagger handlers or
 * handlers an older build had, and the server's copy only has to match the tab.
 * A delay that cannot be used is dropped rather than refused: the panel's input
 * lets one through (`-5`; `Infinity` arrives as `null`), the tab's worker does
 * not wait for it either, and the tab sends its state as a beacon, so it would
 * never learn that the whole state was turned down.
 */
export const parseTabConfigs = (value: unknown): Record<string, StoredHandlerVariants> => {
  if (!isRecord(value)) {
    throw new ControlError(
      400,
      'invalid_body',
      '"configs" must be an object keyed by handler key.',
    );
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, config]) => [
      key,
      parseStoredConfig(key, config, { dropUnusableDelay: true }),
    ]),
  );
};

/** Validates a `configs` body: every key must be a known handler key. */
export const parseConfigs = (
  value: unknown,
  matcher: HandlerMatcher,
): Record<string, StoredHandlerVariants> => {
  if (!isRecord(value)) {
    throw new ControlError(
      400,
      'invalid_body',
      '"configs" must be an object keyed by handler key.',
    );
  }

  const configs: Record<string, StoredHandlerVariants> = {};
  for (const [key, config] of Object.entries(value)) {
    if (!matcher.byKey(key)) {
      throw new ControlError(404, 'unknown_handler', `No handler has the key "${key}".`, {
        handler: key,
        nearest: matcher.nearestByText(key),
      });
    }
    configs[key] = parseStoredConfig(key, config);
  }
  return configs;
};

export const addRule = (session: Session, rule: NewRule): Rule => {
  session.ruleCount += 1;
  const created: Rule = { ...rule, id: `r${session.ruleCount}` };
  session.rules.push(created);
  return created;
};

/**
 * The rule that answers the next request to a handler: the newest one for that
 * handler with `times` left, or `null` when the scenario answers. Reading it
 * spends nothing; call `spendRule` once the answer is settled.
 */
export const ruleFor = (session: Session, key: string): Rule | null => {
  for (let i = session.rules.length - 1; i >= 0; i--) {
    const rule = session.rules[i];
    if (rule.key === key && rule.remaining !== 0) return rule;
  }
  return null;
};

/** Counts one answered request against a rule limited by `times`. */
export const spendRule = (rule: Rule): void => {
  if (rule.remaining !== undefined) rule.remaining -= 1;
};

const countLog = (session: Session, key: string, since: number): number =>
  (session.seqs.get(key) ?? []).filter(seq => seq > since).length;

/** Appends one answered request and releases the waiters it satisfies. */
export const appendLog = (
  session: Session,
  key: string | null,
  entry: Omit<LogEntry, 'seq'>,
): LogEntry => {
  session.lastSeq += 1;
  const logged: LogEntry = { seq: session.lastSeq, ...entry };
  session.records.push({ key, entry: logged });
  if (session.records.length > LOG_LIMIT) session.records.shift();

  if (key !== null) {
    const seqs = session.seqs.get(key) ?? [];
    seqs.push(logged.seq);
    if (seqs.length > LOG_LIMIT) seqs.shift();
    session.seqs.set(key, seqs);

    session.waiters.forEach(waiter => {
      if (waiter.key === key && countLog(session, key, waiter.since) >= waiter.count) {
        waiter.finish(true);
      }
    });
  }
  return logged;
};

export const readLog = (session: Session, filter: LogFilter): LogEntry[] =>
  session.records
    .filter(
      ({ key, entry }) =>
        entry.seq > filter.since &&
        (filter.key === undefined || key === filter.key) &&
        (filter.screen === undefined || entry.screen === filter.screen),
    )
    .map(record => record.entry);

/**
 * Resolves once the handler has answered `count` requests after `since`, or
 * with `ok: false` when the timeout passes first.
 */
export const waitForRequests = (
  session: Session,
  key: string,
  count: number,
  since: number,
  timeoutMs: number,
): Promise<WaitResult> => {
  const current = countLog(session, key, since);
  if (current >= count) return Promise.resolve({ ok: true, count: current });

  return new Promise(resolve => {
    const waiter: Waiter = {
      key,
      since,
      count,
      finish(ok) {
        clearTimeout(timer);
        session.waiters.delete(waiter);
        resolve({ ok, count: countLog(session, key, since) });
      },
    };
    const timer = setTimeout(() => waiter.finish(false), timeoutMs);
    session.waiters.add(waiter);
  });
};

/** Ends every pending wait with `ok: false`. Called when the session or the server goes away. */
export const releaseWaiters = (session: Session): void => {
  Array.from(session.waiters).forEach(waiter => waiter.finish(false));
};

const newSessionId = (taken: (id: string) => boolean): string => {
  for (;;) {
    const id = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    if (!taken(id)) return id;
  }
};

export const createSessionStore = (
  scenarios: ReadonlyMap<string, Scenario>,
  { now = Date.now }: { now?: () => number } = {},
): SessionStore => {
  const sessions = new Map<string, Session>();
  /** Server renders waiting for a tab's copy to reach a revision, by tab id. */
  const revisionWaiters = new Map<string, Set<{ revision: number; done(): void }>>();
  /**
   * The newest revision of a tab a render waited for in vain, by tab id. One
   * render sends many backend requests: only the first waits, the rest are
   * answered at once from the copy the server has. Forgotten when the tab sends
   * its state again.
   */
  const missedRevisions = new Map<string, { revision: number; at: number }>();

  const dropExpiredTabs = () => {
    const oldest = now() - TAB_SESSION_TTL_MS;
    sessions.forEach((session, id) => {
      if (session.kind === 'tab' && session.touchedAt < oldest) sessions.delete(id);
    });
    missedRevisions.forEach((missed, id) => {
      if (missed.at < oldest) missedRevisions.delete(id);
    });
  };

  const releaseRevisionWaiters = (id: string, revision: number) => {
    revisionWaiters.get(id)?.forEach(waiter => {
      if (waiter.revision <= revision) waiter.done();
    });
  };

  /** The session with that id, unless it is a tab session past its expiry. */
  const liveSession = (id: string): Session | undefined => {
    const session = sessions.get(id);
    if (session?.kind === 'tab' && session.touchedAt < now() - TAB_SESSION_TTL_MS) {
      sessions.delete(id);
      return undefined;
    }
    return session;
  };

  const requireSession = (id: string): Session => {
    const session = liveSession(id);
    if (!session) {
      throw new ControlError(404, 'unknown_session', `No session has the id "${id}".`, {
        session: id,
      });
    }
    return session;
  };

  const requireScenario = (id: string): Scenario => {
    const scenario = scenarios.get(id);
    if (!scenario) {
      throw new ControlError(404, 'unknown_scenario', `No scenario has the id "${id}".`, {
        scenario: id,
      });
    }
    return scenario;
  };

  return {
    create(input, id) {
      if (input.scenario !== undefined && input.from !== undefined) {
        throw new ControlError(400, 'invalid_body', 'Give either "scenario" or "from", not both.');
      }

      let scenario: string | null = null;
      let configs: Record<string, StoredHandlerVariants> = {};
      let rules: Rule[] = [];
      let ruleCount = 0;
      let lastScreen: string | null = null;

      if (input.scenario !== undefined) {
        const found = requireScenario(input.scenario);
        scenario = found.id;
        configs = cloneConfigs(found.configs);
      }

      if (input.from !== undefined) {
        const source = requireSession(input.from);
        scenario = source.scenario;
        configs = cloneConfigs(source.configs);
        rules = structuredClone(source.rules);
        ruleCount = source.ruleCount;
        lastScreen = source.lastScreen;
      }

      const session: Session = {
        id: id ?? newSessionId(candidate => sessions.has(candidate)),
        kind: 'agent',
        revision: 0,
        touchedAt: now(),
        label: input.label ?? null,
        scenario,
        createdAt: new Date().toISOString(),
        configs: { ...configs, ...cloneConfigs(input.configs ?? {}) },
        rules,
        ruleCount,
        requests: 0,
        lastScreen,
        records: [],
        seqs: new Map(),
        lastSeq: 0,
        waiters: new Set(),
      };
      sessions.set(session.id, session);
      return session;
    },

    get(id) {
      return liveSession(id) ?? null;
    },

    require: requireSession,

    delete(id) {
      const session = sessions.get(id);
      if (!session) return false;
      releaseWaiters(session);
      return sessions.delete(id);
    },

    list() {
      dropExpiredTabs();
      return Array.from(sessions.values());
    },

    putTab(id, revision, configs) {
      dropExpiredTabs();
      missedRevisions.delete(id);
      const existing = sessions.get(id);
      if (existing && existing.kind !== 'tab') {
        throw new ControlError(409, 'session_conflict', `"${id}" is not a tab session.`, {
          session: id,
        });
      }
      if (existing) {
        existing.touchedAt = now();
        if (revision < existing.revision) return false;
        existing.revision = revision;
        existing.configs = cloneConfigs(configs);
      } else {
        sessions.set(id, {
          id,
          kind: 'tab',
          revision,
          touchedAt: now(),
          label: null,
          scenario: null,
          createdAt: new Date(now()).toISOString(),
          configs: cloneConfigs(configs),
          rules: [],
          ruleCount: 0,
          requests: 0,
          lastScreen: null,
          records: [],
          seqs: new Map(),
          lastSeq: 0,
          waiters: new Set(),
        });
      }
      releaseRevisionWaiters(id, revision);
      return true;
    },

    async readTab({ id, revision }, waitMs) {
      dropExpiredTabs();
      const current = () => {
        const session = sessions.get(id);
        return session?.kind === 'tab' ? session : null;
      };
      const ready = () => (current()?.revision ?? -1) >= revision;

      if (!ready() && revision > (missedRevisions.get(id)?.revision ?? -1)) {
        await new Promise<void>(resolve => {
          const waiter = {
            revision,
            done() {
              clearTimeout(timer);
              const set = revisionWaiters.get(id);
              set?.delete(waiter);
              if (set?.size === 0) revisionWaiters.delete(id);
              resolve();
            },
          };
          const timer = setTimeout(() => waiter.done(), waitMs);
          const set = revisionWaiters.get(id) ?? new Set();
          set.add(waiter);
          revisionWaiters.set(id, set);
        });
        if (!ready()) {
          // Waits end in any order: keep the newest revision that was missed.
          const missed = Math.max(revision, missedRevisions.get(id)?.revision ?? -1);
          missedRevisions.set(id, { revision: missed, at: now() });
        }
      }

      const session = current();
      if (session) session.touchedAt = now();
      // Still behind after the wait: the tab's request never came.
      return { session, behind: !ready() };
    },

    applyScenario(session, scenarioId) {
      const scenario = requireScenario(scenarioId);
      session.scenario = scenario.id;
      session.configs = cloneConfigs(scenario.configs);
      session.rules = [];
    },
  };
};
