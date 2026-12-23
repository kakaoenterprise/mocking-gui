import type { HandlerConfigOption, ReadonlyHandlerConfig } from '../../types/config';
import type { Scenario, StoredHandlerVariants } from '../../types/handler';

/** Request header that carries the session id. Takes priority over the cookie. */
export const SESSION_HEADER = 'x-mogu-session';

/** Cookie that carries the session id when the header is absent. */
export const SESSION_COOKIE = 'mogu_session';

/** Path prefix of the control API, below the path the app mounts the server at. */
export const CONTROL_PREFIX = '/__mogu';

/**
 * `<control>/decide`: tells a page which answer its session gives to a request
 * the page is about to send. The body is `{ method, url }` of that request; the
 * request itself (headers, body) stays in the page, whose worker builds the
 * response. The answer is a `MockDecision`.
 */
export const DECIDE_PATH = `${CONTROL_PREFIX}/decide`;

/** `<control>/whoami`: the session the calling page belongs to, by header or cookie. */
export const WHOAMI_PATH = `${CONTROL_PREFIX}/whoami`;

/**
 * Request header that carries a tab session (ADR-0018): `<tab id>.<revision>`.
 * The page's worker adds it to the app's own Next.js requests (RSC, server actions).
 */
export const TAB_HEADER = 'x-mogu-tab';

/**
 * Cookie that carries a tab session when the header is absent, as on a reload.
 * The page writes it ahead of time: on load, focus, when shown and on every change.
 */
export const TAB_COOKIE = 'mogu_tab';

/** `<control>/tabs/<tab id>`: `POST { revision, configs }` keeps the server's copy of a tab's panel state. */
export const TABS_PATH = `${CONTROL_PREFIX}/tabs`;

/** A tab session as a request names it: the tab id and the revision of its panel state. */
export interface TabRef {
  id: string;
  /** Counts the tab's panel state changes; the server waits until its copy has this one. */
  revision: number;
}

/** What `respond` gets besides the request. */
export interface RespondInfo {
  /** Path parameters of the matched handler url. */
  params: Record<string, string>;
}

/** What a handler may carry on top of a `MockingConfig.mocks` entry. */
interface RespondOption {
  /**
   * Answers with a web `Response` built from the web `Request`. Used for an Auto
   * answer in place of `responseVariantsFn`. A stream body is sent as it is
   * produced, so this is how a streaming or file response is mocked.
   */
  respond?: (request: Request, info: RespondInfo) => Response | Promise<Response>;
}

/**
 * Handler accepted by the mock server: what `MockingConfig.mocks` accepts, plus
 * an optional `respond`. Pass the same list to `installMockingServer` and the
 * page's `MockingConfig.mocks`: the session decides by handler key, and each
 * runtime builds the answer from its own copy.
 */
export type StandaloneHandler = ReadonlyHandlerConfig & RespondOption;

/** `StandaloneHandler` in the engine's mutable shape. The matcher casts to it once. */
export type EngineHandler = HandlerConfigOption & RespondOption;

export interface MockServerOptions {
  mocks: readonly StandaloneHandler[];
  scenarios?: readonly Scenario[];
  /**
   * Folder this server was started for, usually the repository root. It is returned
   * by `GET /__mogu/health` so a test runner can refuse a server that was left
   * running from another checkout.
   */
  root?: string;
}

export interface MockServer {
  /**
   * Serves the control API, `whoami` and `decide` (paths below `/__mogu`). Mount
   * it in the app with `mountMockServer`; it does not answer mock requests itself.
   */
  handle(request: Request): Promise<Response>;
  /**
   * Decides how a session answers a request, without seeing the request itself:
   * only its method and url. The caller builds the response from the decision
   * with its own handlers (`answerFromDecision`), so the request is never consumed
   * before it is let through, and a network error stays a network error. The
   * decision is recorded in the session log.
   */
  decide(target: DecideTarget, sessionId: string): MockDecision;
  /**
   * The server's copy of a tab's panel state (ADR-0018). Waits until the copy has
   * the revision `ref` names, at most `waitMs` (300 ms by default): a page that
   * reloads right after a change can be ahead of its own request. `null` when the
   * server has no copy of the tab, after a restart or once it expired; the
   * request is then answered from the handlers' defaults.
   */
  readTab(
    ref: TabRef,
    options?: { waitMs?: number },
  ): Promise<Record<string, StoredHandlerVariants> | null>;
  /**
   * Replaces the handlers, and the scenarios when given, and keeps every
   * session. For a dev server that evaluates a handler file again after an edit
   * while the store lives on (on `globalThis`): a session's configs and picks
   * stay, keyed by handler key, and from then on they are matched against the
   * edited handlers. A config or pick that names a variant (or a response
   * function) the edited handler no longer has lets its requests through,
   * logged as `passthrough`, until the handler has it again.
   * `installMockingServer` calls this itself when it is given the store as
   * `sessions` and is called again with other `mocks`.
   */
  update(options: Pick<MockServerOptions, 'mocks' | 'scenarios'>): void;
  /** Ends every pending `wait` call with `ok: false`. */
  close(): Promise<void>;
}

/** The request a decision is asked for. */
export interface DecideTarget {
  method: string;
  /** Absolute url of the request, as the app sends it to its backend. */
  url: string;
  /** Where the request comes from, for the log. Defaults to `server`. */
  origin?: 'browser' | 'server';
}

/** The answer a session picks for one request: what a pick or a stored config asks for. */
export type DecidedAnswer =
  | { kind: 'variant'; variant: string }
  | { kind: 'auto' }
  | { kind: 'response'; response: InlineResponse }
  | { kind: 'fail' };

/**
 * How a session answers one request. Plain JSON, so it crosses any boundary
 * (a function call, an HTTP response) without losing its meaning:
 *
 * - `answer`: build the response from handler `key` with `answer`, after `delay`.
 * - `passthrough`: no mock answers; send the request to the real backend.
 * - `unknownSession`: the session id is not known to the server.
 */
export type MockDecision =
  | {
      kind: 'answer';
      key: string;
      params: Record<string, string>;
      answer: DecidedAnswer;
      delay?: number | 'real' | 'infinite';
    }
  | { kind: 'passthrough'; reason: UnmockedReason }
  | { kind: 'unknownSession'; session: string };

/** Why a request could not be answered with a mock. */
export type UnmockedReason = 'no_handler' | 'inactive' | 'variant_missing' | 'swagger_unsupported';

/** Response written out in a pick instead of naming a variant. */
export interface InlineResponse {
  status: number;
  headers?: Record<string, string>;
  /** JSON body. Give either `body` or `text`. */
  body?: unknown;
  text?: string;
}

/**
 * Body of `POST /__mogu/sessions/:id/picks`: one override laid over the
 * session's scenario. Give exactly one of `variant`, `auto`, `response` and
 * `fail`; `delay` and `times` qualify that answer.
 */
export interface PickBody {
  /** Handler key, name or description (first exact match in that order). */
  handler: string;
  variant?: string;
  auto?: true;
  response?: InlineResponse;
  /** Drops the connection without a response. */
  fail?: 'network';
  /** Milliseconds to wait before answering. */
  delay?: number;
  /** The pick stops applying after it has answered this many requests. */
  times?: number;
}

/** One decided request, as returned by `GET /__mogu/sessions/:id/log`. */
export interface LogEntry {
  /** Starts at 1 within a session. */
  seq: number;
  at: string;
  /** Time the session took to decide. The response is built by the caller. */
  durationMs: number;
  method: string;
  path: string;
  /** `?a=1` form, or `''`. */
  query: string;
  handler: string | null;
  operation: string | null;
  /** `passthrough`: no mock answered, so the request went to the real backend. */
  source: 'scenario' | 'rule' | 'passthrough';
  /** Variant name, `auto`, `inline` or `fail`. `null` when passed through. */
  variant: string | null;
  ruleId: string | null;
  /**
   * Status the decided answer has: `0` for a dropped connection. `null` for an
   * Auto answer and for a request passed through, whose response the session
   * does not see.
   */
  status: number | null;
  /** `browser` for a page's request (`/decide`), `server` for one sent during server rendering. */
  origin: 'browser' | 'server';
  /** Last mark of the session when the request arrived. */
  screen: string | null;
}
