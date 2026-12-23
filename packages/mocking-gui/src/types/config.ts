import { http, RequestHandler } from 'msw';

import type { HandlerResponseVariant, HttpResolverInfo } from './handler';
import type { StartOptions as WorkerStartOptions } from 'msw/browser';

/**
 * Recursively marks every array and property as `readonly`, leaving functions
 * callable.
 *
 * The function branch comes first on purpose: without it a function type would
 * fall into the object branch and be mapped into a plain property bag, losing
 * its call signature (`responseVariantsFn` would stop being invokable).
 */
type ReadonlyDeep<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends (infer U)[]
    ? readonly ReadonlyDeep<U>[]
    : T extends object
      ? { readonly [K in keyof T]: ReadonlyDeep<T[K]> }
      : T;

/**
 * Handler config as accepted from user code: {@link HandlerConfigOption} with
 * every array and property relaxed to `readonly`.
 *
 * The relaxation is what lets consumers pin declarations with `as const` — which
 * is in turn what lets the testing API infer handler and variant names as
 * literals. `as const` produces readonly arrays and readonly tuples, and neither
 * is assignable to a mutable array.
 *
 * Note the relaxation is only needed when a *variable* is passed. An inline
 * `[...] as const satisfies readonly HandlerConfigOption[]` checks fine against
 * the engine's own type, because `satisfies` on a fresh literal is a different
 * check from assigning an already-readonly value.
 *
 * Expressed by applying {@link ReadonlyDeep} rather than by restating fields, so
 * the two shapes cannot drift: a field added to the engine's type appears here
 * automatically, with no second definition to keep in sync. Named rather than
 * inlined so compiler errors and IDE hovers print a short name instead of the
 * fully expanded mapped type.
 *
 * Handler configs are only ever read by the engine, never mutated, so accepting
 * readonly input costs nothing. The two reads that need the engine's shape cast
 * at their boundary (`useSetupMockingGUIWorker`, `createMockingServer`).
 */
export type ReadonlyHandlerConfig = ReadonlyDeep<HandlerConfigOption>;

// Client configuration type for Mocking GUI
export type MockingConfig = {
  mocks?: readonly ReadonlyHandlerConfig[];
  swagger?: SwaggerSourceConfigOption[];
  worker?: WorkerStartOptions;
  /**
   * Escape hatch: native MSW RequestHandlers passed straight to the worker,
   * registered AFTER the handlers converted from `mocks` / `swagger`.
   *
   * Use only for MSW features Mocking GUI does not provide (`graphql.*`, `ws.*`).
   * These handlers never enter the handler store, so they are NOT shown in the
   * GUI panel, NOT toggleable, NOT part of scenarios, and NOT applied by
   * `setupMockingServer` (browser worker only).
   *
   * Every `http.*` handler belongs in `mocks` as a `HandlerConfigOption`.
   * Do not register the same endpoint here and in `mocks`: the `mocks` entry
   * answers first (or returns `passthrough()` when disabled), so the copy here
   * is unreachable.
   */
  onDemandHandlers?: RequestHandler[];
  /**
   * Scenario codes to seed the panel with — the same base64 strings the share
   * button produces and the import box accepts.
   *
   * Seeding merges with whatever the tab has persisted: a code whose scenario
   * id is already saved is left untouched, so a visitor's own edits survive a
   * reload of that tab. Panel state is kept per tab (sessionStorage), so every
   * new tab is seeded again from this list — add scenarios here to keep them
   * beyond the tab they were saved in. Seeding never activates a scenario
   * either — which one is active is read from the persisted state, so the panel
   * stays in charge of that.
   *
   * An unreadable code is reported and skipped; the rest still load.
   */
  scenarios?: string[];
  /**
   * Whether the panel state is mirrored into the `mocking_gui_sync` cookie that
   * `setupMockingServer` reads. Defaults to `true`.
   *
   * Set to `false` in browser-only projects that never call
   * `setupMockingServer`: the cookie is then not written, and any
   * `mocking_gui_sync*` cookie left by an earlier version is removed.
   */
  ssrSync?: boolean;
  /**
   * @experimental Outside semver guarantees; may change or move in a minor release.
   */
  experimental?: {
    /**
     * Lets a mock session answer the requests of this page. `endpoint` is the path
     * the app serves its mock server at (`mountMockServer`), e.g. `/mogu`. It is
     * read like that function's `basePath`: `mogu` and `/mogu/` are `/mogu`, `/`
     * and the empty string are the root.
     *
     * When the page carries a session (the `mogu_session` cookie or the
     * `x-mogu-session` header), every request a handler matches is answered by
     * that session on the server, the same one that answers server rendering. The
     * panel state of the tab is then not used for answering.
     *
     * Without a session the page answers from its own panel as usual, but its
     * server renders change source: when the mock server at `endpoint` answers,
     * the tab sends its panel state there (a tab session, ADR-0018), the server
     * renders each request with the state of the tab it comes from, and the
     * shared `mocking_gui_sync` cookie is no longer written.
     */
    session?: { endpoint: string };
  };
};

export type MockingServerConfig = {
  /**
   * Cookie string passed from the browser (e.g., request.headers.get('cookie'))
   * Applies the browser GUI settings to the server when provided.
   */

  cookie?: string | null;
} & Omit<MockingConfig, 'method' | 'url' | 'name' | 'ssrSync' | 'experimental'>;

/** Handler Config Options */
export interface HandlerConfigOption {
  name: string;
  description?: string;
  /**
   * URL to intercept. `:name` at the start of a path segment is a path parameter;
   * any other colon in the path is a literal (e.g. `/subscriptions/:id:cancel`).
   * Literal colons are escaped for MSW automatically — do not write `\:`.
   */
  url: string;
  method: keyof typeof http;
  /**
   * Function to statically change the response
   */
  responseVariants?: HandlerResponseVariant[];
  /**
   * Function to dynamically generate the response
   * - Can generate response using request parameters, headers, etc.
   */
  responseVariantsFn?: (
    info: HttpResolverInfo,
  ) => HandlerResponseVariant | Promise<HandlerResponseVariant>;
  delay?: number;
}

/** Swagger Config Options */
export interface SwaggerSourceConfigOption {
  /**
   * Defines the name for identifying the swagger source
   */
  name: string;
  /**
   * Endpoint URL for accessing Swagger/OpenAPI documentation (JSON)
   */
  configUrl: string;
  /**
   * Swagger UI web documentation URL provided by the service or other Docs
   * Supports link navigation in the API tab when provided
   */
  docsUrl?: string;
  /**
   * Specifies the server domain (URL) to be used for actual MSW API calls.
   * Instead of the server URL defined in Swagger config, specifies the target domain for MSW to intercept requests.
   */
  serverUrl?: string;
}
