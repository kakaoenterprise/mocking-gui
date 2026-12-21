/**
 * `@kakaocloud/mocking-gui/experimental`
 *
 * Staging entry for features published under the `alpha` / `beta` dist-tags.
 * Everything exported here is **outside semver guarantees**: a minor release may
 * change or remove it. When a feature graduates it moves to its domain entry
 * (e.g. `@kakaocloud/mocking-gui/scenario`) and stays here as a `@deprecated`
 * re-export for one minor release. See ADR-0007.
 */

/** @experimental Scenario authoring & injection API. Graduates to `./scenario`. */
export {
  applyScenario,
  defineRegistry,
  defineScenario,
  extendScenario,
  serializeScenario,
} from './api/scenario';

/** @experimental */
export type {
  ApplyScenarioOptions,
  DefinedHandler,
  HandlerByName,
  HandlerNameOf,
  HandlerRef,
  HandlerRegistry,
  InitScriptCapable,
  ScenarioOptions,
  ScenarioStateEntry,
  Selection,
  VariantName,
} from './api/scenario';
export type { Scenario } from './types/handler';

/**
 * @experimental Store of mock sessions the app serves from its own route: tests
 * and agents change a session over HTTP, and the server render and the page
 * answer from it. Where it graduates to is open. See ADR-0017.
 */
export { createMockServer, mountMockServer } from './api/standalone';

/** @experimental */
export type {
  DecidedAnswer,
  DecideTarget,
  InlineResponse,
  LogEntry,
  MockDecision,
  MockServer,
  MockServerOptions,
  MountOptions,
  PickBody,
  RespondInfo,
  StandaloneHandler,
} from './api/standalone';

/**
 * @experimental Server-side mocking that is installed once and answers each backend
 * request from the browser request being rendered: its mock session when it has
 * one, the panel cookie otherwise. Node only. See ADR-0017.
 */
export {
  contextFromHeaders,
  currentMockingContext,
  installMockingServer,
  withMockingContext,
} from './api/inapp';

/** @experimental */
export type {
  InstalledMockingServer,
  InstallMockingServerOptions,
  MockingContextResolver,
  MockingRequestContext,
} from './api/inapp';

/**
 * @experimental Client of the mock server for test runners and agents: creates a
 * session, attaches a browser to it and changes it while the app runs.
 */
export { createSession, MockSessionError } from './api/session';

/** @experimental */
export type {
  CookieCapable,
  CreateSessionOptions,
  MockSession,
  PickOptions,
  SessionLog,
} from './api/session';
