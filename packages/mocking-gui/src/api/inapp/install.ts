import { http, matchRequestUrl, passthrough } from 'msw';

import { currentMockingContext, leaveAsyncContext } from './context';
import { loadSwaggerSources } from './swaggerSources';
import {
  COOKIE_KEY,
  getCookie,
  isSyncCookieName,
  listCookieNames,
} from '../../utils/common/syncFormat';
import { convertToMswHandler } from '../../utils/handler/convertToMsw';
import { toMswPath } from '../../utils/handler/pathParams';
import { reconstructHandlerConfigsFromCookie } from '../../utils/server/state';
import { mergeHandlersWithSwagger } from '../../utils/swagger/merge';
import { answerFromDecision, indexByKey } from '../standalone/decision';
import { isHttpUrl } from '../standalone/matcher';

import type { MockingContextResolver, MockingRequestContext } from './context';
import type { SwaggerSources } from './swaggerSources';
import type { MockServer } from '../standalone/types';
import type { HandlerConfigOption, MockingServerConfig } from '@mocking-gui-types/config';
import type { HandlerState, StoredHandlerVariants } from '@mocking-gui-types/handler';
import type { RequestHandler } from 'msw';
import type { SetupServer } from 'msw/node';

export interface InstallMockingServerOptions extends Omit<MockingServerConfig, 'cookie'> {
  /**
   * Tells which browser request is being rendered when the server sends a
   * request to its backend. Defaults to the context set by `withMockingContext`.
   *
   * Next.js (App Router):
   * `context: async () => contextFromHeaders(await headers())`
   */
  context?: MockingContextResolver;
  /**
   * In-app mock server (`createMockServer`). A browser request that carries one
   * of its session ids is answered from that session instead of the panel cookie:
   * the session decides, and the answer is built here from `mocks`. A request
   * that names a tab (ADR-0018) is answered from the server's copy of that tab's
   * panel state, the way the tab's own worker answers it.
   *
   * When a later call brings other `mocks` (an edited handler file), the store
   * is given them too (`MockServer.update`), in the same step as the
   * interceptor: one side deciding from the new file while the other builds
   * from the old one would log an answer nobody gave.
   */
  sessions?: Pick<MockServer, 'decide' | 'readTab'> & Partial<Pick<MockServer, 'update'>>;
  /**
   * `setupServer` from `msw/node`. By default it is loaded from the dependencies
   * of the working directory; pass it when `msw` is installed somewhere else.
   */
  setupServer?: SetupServerFn;
}

type SetupServerFn = (...handlers: RequestHandler[]) => SetupServer;

type MswNode = { setupServer: SetupServerFn };

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * `import()` that no bundler sees. A bundler resolves every `import()` it finds
 * in the module graph, also in the browser bundles that load this entry, and
 * `msw/node` has no browser build. It resolves from where this package is.
 *
 * Built when it is needed and not at module load: this module is evaluated in
 * the browser too, where a content security policy may forbid `new Function`.
 */
const importAtRunTime = (specifier: string): Promise<unknown> =>
  (new Function('specifier', 'return import(specifier)') as (s: string) => Promise<unknown>)(
    specifier,
  );

/**
 * Loads `msw/node` at run time. This file ships in an entry that browser bundles
 * load too, and `msw/node` has no browser build, so the module graph must not
 * name it.
 *
 * `require()` from the working directory first: the app's own msw. Node before
 * 22.12 cannot `require()` a CommonJS build that needs an ES-only package, which
 * the one of msw 2.12.10 does (until-async 3), so `import()` is tried next.
 */
export const loadSetupServer = async (
  importModule: (specifier: string) => Promise<unknown> = importAtRunTime,
): Promise<SetupServerFn> => {
  const nodeModule = globalThis.process?.getBuiltinModule?.('node:module');
  if (!nodeModule) {
    throw new Error(
      '[MockingGUI] installMockingServer needs Node.js 22.3 or later (process.getBuiltinModule).',
    );
  }
  const requireFromApp = nodeModule.createRequire(`${process.cwd()}/`);
  try {
    return (requireFromApp('msw/node') as MswNode).setupServer;
  } catch (requireError) {
    try {
      return ((await importModule('msw/node')) as MswNode).setupServer;
    } catch (importError) {
      throw new Error(
        '[MockingGUI] Could not load "msw/node". ' +
          `require() from the working directory: ${reasonOf(requireError)} ` +
          `import(): ${reasonOf(importError)} ` +
          'Pass it yourself: installMockingServer({ setupServer }).',
      );
    }
  }
};

export interface InstalledMockingServer {
  /** Stops intercepting. Meant for tests; an app keeps it installed for the life of the process. */
  close(): void;
}

interface Installation extends InstalledMockingServer {
  /**
   * Takes new options when their Swagger sources are the ones already loaded,
   * so the documents are not read again; `false` when they differ.
   */
  reuse(options: InstallMockingServerOptions, call: number): boolean;
  /** Not applied when a call made after `call` was applied already: the latest call wins, not the slowest. */
  update(options: InstallMockingServerOptions, swagger: SwaggerSources, call: number): void;
  /** Takes in a Swagger source that loaded after the installation, if `swagger` is still the current one. */
  refresh(swagger: SwaggerSources): void;
}

const getGlobal = () =>
  globalThis as unknown as {
    __MOCKING_GUI_INSTALLED_SERVER__?: Installation;
    /** Counts `installMockingServer` calls, across the bundles a framework splits the server into. */
    __MOCKING_GUI_INSTALL_CALLS__?: number;
  };

/** Converted handlers are reused while the panel state stays the same. */
const HANDLER_CACHE_LIMIT = 32;

/** The sync cookie as sent, single or chunked: a cheap key for the handler cache. */
const syncKeyOf = (cookie: string | null | undefined): string => {
  if (!cookie) return '';
  const single = getCookie(cookie, COOKIE_KEY) ?? '';
  const chunks = listCookieNames(cookie)
    .filter(name => name !== COOKIE_KEY && isSyncCookieName(name))
    .sort()
    .map(name => `${name}=${getCookie(cookie, name) ?? ''}`)
    .join(';');
  return `${single}|${chunks}`;
};

/**
 * Keeps MSW's `fetch` in place when the `fetch` from before the installation is
 * assigned again. A dev server does that: Next.js puts back the `fetch` it saw
 * when it started on every server-side hot reload (`resetFetch` in its router
 * server), and the interceptor, installed once, would be gone after the first
 * edited file while the page's worker went on mocking. Any other value is kept
 * as assigned, so a wrapper (Next.js's own cache layer, a tracer) still wraps
 * the mocked `fetch`. Not done in production, where nothing reloads. Returns
 * the function that makes `fetch` a plain property again.
 */
const keepFetchPatched = (pristine: typeof fetch): (() => void) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const patched = globalThis.fetch;
  if (
    globalThis.process?.env?.NODE_ENV === 'production' ||
    !descriptor?.configurable ||
    // Somebody else's accessor: theirs to keep, and to put back.
    !('value' in descriptor) ||
    patched === pristine
  ) {
    return () => {};
  }

  let current = patched;
  let released = false;
  const get = () => current;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get,
    set(next: typeof fetch) {
      current = !released && next === pristine ? patched : next;
    },
  });

  return () => {
    released = true;
    if (Object.getOwnPropertyDescriptor(globalThis, 'fetch')?.get !== get) {
      // Something else redefined the property meanwhile and may put this
      // accessor back later (a test runner's stub does). From here on it only
      // holds a value: the `fetch` from before the installation, not MSW's,
      // which is closed and would refuse the next installation.
      if (current === patched) current = pristine;
      return;
    }
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      enumerable: descriptor.enumerable,
      writable: true,
      value: current,
    });
  };
};

/** Answers of `canAnswer` are kept per request target while the handlers stay the same. */
const TARGET_CACHE_LIMIT = 1000;

/**
 * Whether any handler could answer a request, by its method and url alone. Only
 * such a request asks for the browser request being rendered: the context
 * resolver may read the framework's request (Next.js `headers()`), and a static
 * or ISR render that reads it fails ("Page changed from static to dynamic at
 * runtime"). A request no handler matches goes through without that read, so
 * installing the interceptor leaves pages that fetch other urls alone.
 */
const createTargetFilter = (handlers: HandlerState[]): ((request: Request) => boolean) => {
  const routes = handlers.map(handler => ({
    method: handler.method.toLowerCase(),
    path: toMswPath(handler.url),
  }));
  const cache = new Map<string, boolean>();

  return request => {
    const url = new URL(request.url);
    // `fetch` also reads `data:` and `blob:` urls, which no handler answers.
    if (!isHttpUrl(url)) return false;
    const method = request.method.toLowerCase();
    const target = `${method} ${url.origin}${url.pathname}`;
    const cached = cache.get(target);
    if (cached !== undefined) return cached;

    // A path-only handler url is matched against the request's own origin.
    const result = routes.some(route => {
      if (route.method !== 'all' && route.method !== method) return false;
      try {
        return matchRequestUrl(url, route.path, url.origin).matches;
      } catch {
        // A path parameter with a malformed escape: the backend's to refuse.
        return false;
      }
    });
    if (cache.size >= TARGET_CACHE_LIMIT) cache.clear();
    cache.set(target, result);
    return result;
  };
};

/** Which Swagger documents an installation reads, to tell whether a new call names the same ones. */
const swaggerKeyOf = (options: InstallMockingServerOptions): string =>
  JSON.stringify(
    (options.swagger ?? []).map(source => [source.configUrl, source.serverUrl ?? null]),
  );

const mergeHandlers = (
  options: InstallMockingServerOptions,
  swaggerHandlers: HandlerState[],
): HandlerState[] =>
  mergeHandlersWithSwagger([...(options.mocks ?? [])] as HandlerConfigOption[], swaggerHandlers);

/**
 * The response of the first handler that answers, like MSW's `getResponse`. Run
 * here because a path-only handler url needs `resolutionContext`, and
 * `getResponse` takes one only from msw 2.10.3; the package supports msw from 2.8.
 */
const firstResponse = async (
  handlers: RequestHandler[],
  request: Request,
  resolutionContext: { baseUrl: string },
): Promise<Response | undefined> => {
  const requestId = globalThis.crypto.randomUUID();
  for (const handler of handlers) {
    const result = await handler.run({ request, requestId, resolutionContext });
    if (result?.response) return result.response;
  }
  return undefined;
};

const createInstallation = (
  setupServer: SetupServerFn,
  initialOptions: InstallMockingServerOptions,
  initialSwagger: SwaggerSources,
  createdBy: number,
): Installation => {
  let options = initialOptions;
  let swagger = initialSwagger;
  let handlers = mergeHandlers(options, swagger.handlers());
  let byKey = indexByKey(handlers);
  let canAnswer = createTargetFilter(handlers);
  const cache = new Map<string, RequestHandler[]>();
  // Keyed by the copy itself: a tab's `POST` replaces the object, which retires the entry.
  let tabCache = new WeakMap<Record<string, StoredHandlerVariants>, RequestHandler[]>();
  let defaults: RequestHandler[] | null = null;

  /** The handlers a tab's worker would run with its panel state, or the defaults without one. */
  const handlersForTab = (configs: Record<string, StoredHandlerVariants> | null) => {
    if (!configs) {
      defaults ??= convertToMswHandler(handlers, {}) as RequestHandler[];
      return defaults;
    }
    const cached = tabCache.get(configs);
    if (cached) return cached;
    const converted = convertToMswHandler(handlers, configs) as RequestHandler[];
    tabCache.set(configs, converted);
    return converted;
  };

  const handlersFor = (cookie: string | null | undefined): RequestHandler[] => {
    const key = syncKeyOf(cookie);
    const cached = cache.get(key);
    if (cached) return cached;

    const configs = cookie ? reconstructHandlerConfigsFromCookie(cookie, handlers) : {};
    const converted = convertToMswHandler(handlers, configs) as RequestHandler[];
    if (cache.size >= HANDLER_CACHE_LIMIT) cache.clear();
    cache.set(key, converted);
    return converted;
  };

  const useHandlers = (next: HandlerState[]) => {
    handlers = next;
    byKey = indexByKey(handlers);
    canAnswer = createTargetFilter(handlers);
    cache.clear();
    tabCache = new WeakMap();
    defaults = null;
  };

  /**
   * Takes the options of a later call. Other `mocks` are an edited handler
   * file: the session store gets them in the same step as the interceptor.
   */
  const takeOptions = (next: InstallMockingServerOptions) => {
    const edited = next.mocks !== options.mocks;
    options = next;
    // A call without `mocks` says nothing about the handler file: the store keeps its own.
    if (edited && options.mocks) options.sessions?.update?.({ mocks: options.mocks });
    return edited;
  };

  let warnedUnbuilt = false;
  /**
   * A session decided on an answer this installation cannot build: it lacks the
   * handler, or its handler lacks the variant. The request goes through while
   * the session log says it was answered, so the first such case is reported.
   */
  const reportUnbuilt = (key: string) => {
    if (warnedUnbuilt) return;
    warnedUnbuilt = true;
    console.warn(
      `[MockingGUI Server] A session decided on an answer of the handler "${key}" that this installation cannot build ` +
        '(it has no such handler or variant), so the request went to the real backend while the session log says it was answered. ' +
        'Give `createMockServer` and `installMockingServer` the same `mocks`. Shown once per process.',
    );
  };

  let warnedContext = false;

  /**
   * The browser request being rendered, or `null`. A resolver that throws is
   * outside a browser request (build-time render, background work), or in a
   * static or ISR render that may not read the request: the backend request goes
   * through, and the first such failure is reported so the passthrough can be traced.
   */
  const resolveContext = async (request: Request): Promise<MockingRequestContext | null> => {
    try {
      return (await (options.context ?? currentMockingContext)()) ?? null;
    } catch (error) {
      if (!warnedContext) {
        warnedContext = true;
        console.warn(
          `[MockingGUI Server] The context resolver failed for ${request.method} ${request.url}, ` +
            `so the request went to the real backend: ${error instanceof Error ? error.message : String(error)}. ` +
            'This is expected outside a browser request (build, background work). A static or ISR ' +
            'page that fetches a mocked url fails this way; make it dynamic while it is mocked. ' +
            'Shown once per process.',
        );
      }
      return null;
    }
  };

  // One handler for the life of the process. Which mock answers is decided per
  // request, from the browser request being rendered, so concurrent renders with
  // different states never see each other's handlers.
  const server: SetupServer = setupServer(
    // A pattern rather than `'*'`: MSW decodes what a wildcard captures, and a url
    // with a malformed escape (`%E0%A4%A`) would fail the fetch before it got here.
    http.all(/.*/, async ({ request }) => {
      // A Swagger source that failed is read again in the background, started by a
      // backend request rather than a timer, so an idle server does nothing.
      swagger.retry();

      // Checked before the context: reading it is what a static render must not do.
      if (!canAnswer(request)) return passthrough();

      const context = await resolveContext(request);
      if (!context) return passthrough();

      // A path-only handler url (`/api/users`) is matched on the origin of this
      // request, as `canAnswer` and the session's matcher do: MSW cannot resolve
      // one on its own in Node.
      const resolution = { baseUrl: new URL(request.url).origin };

      if (context.sessionId && options.sessions) {
        // The session decides from the method and url alone; the answer is built
        // here from a clone, so a request let through still carries its body.
        const decision = options.sessions.decide(
          { method: request.method, url: request.url, origin: 'server' },
          context.sessionId,
        );
        const answered = await answerFromDecision(
          decision,
          key => byKey.get(key),
          request,
          resolution,
        );
        if (!answered && decision.kind === 'answer') reportUnbuilt(decision.key);
        return answered ?? passthrough();
      }

      if (context.tab && options.sessions) {
        // Built the way the tab's worker builds it, from the same panel state, so
        // the server render and the tab's own requests get the same answers.
        const configs = await options.sessions.readTab(context.tab);
        const response = await firstResponse(handlersForTab(configs), request, resolution);
        return response ?? passthrough();
      }

      const response = await firstResponse(handlersFor(context.cookie), request, resolution);
      return response ?? passthrough();
    }),
  );
  const pristineFetch = globalThis.fetch;
  server.listen({ onUnhandledRequest: 'bypass' });
  const releaseFetch = keepFetchPatched(pristineFetch);
  let closed = false;
  /** The newest `installMockingServer` call whose options are in use: at first, the one that made this. */
  let applied = createdBy;

  const installation: Installation = {
    reuse(nextOptions, call) {
      if (swaggerKeyOf(nextOptions) !== swaggerKeyOf(options)) return false;
      applied = call;
      // The same array is the same handler file evaluation: nothing to convert again.
      if (takeOptions(nextOptions)) useHandlers(mergeHandlers(options, swagger.handlers()));
      return true;
    },
    update(nextOptions, nextSwagger, call) {
      // This call waited for its Swagger documents while a later one was applied.
      if (call < applied) return;
      applied = call;
      takeOptions(nextOptions);
      swagger = nextSwagger;
      useHandlers(mergeHandlers(options, swagger.handlers()));
    },
    refresh(loaded) {
      // Installed again meanwhile (a dev server reload): that load is the current one.
      if (loaded === swagger) useHandlers(mergeHandlers(options, swagger.handlers()));
    },
    close() {
      // A second close must not take down an installation made after the first.
      if (closed) return;
      closed = true;
      releaseFetch();
      server.close();
      const global = getGlobal();
      if (global.__MOCKING_GUI_INSTALLED_SERVER__ === installation) {
        delete global.__MOCKING_GUI_INSTALLED_SERVER__;
      }
    },
  };
  return installation;
};

/**
 * Installs server-side mocking once for the process. Unlike `setupMockingServer`,
 * nothing is switched per request: the handler set stays installed and each
 * backend request is answered from the browser request that caused it — its
 * session when it has one, the server's copy of its tab's panel state when it
 * names a tab (ADR-0018), the panel cookie otherwise. A request made outside
 * any browser request goes to the real backend.
 *
 * @experimental
 * Call it once at server start (Next.js: `instrumentation.ts`). Calling it again
 * replaces the options of the running installation, which is what a dev server
 * does after a reload.
 */
export const installMockingServer = async (
  options: InstallMockingServerOptions = {},
): Promise<InstalledMockingServer> => {
  // Called again with the same Swagger sources (a dev server after an edited
  // handler file, or once per render to pick such edits up): the documents that
  // are loaded stay, and only the handlers are taken in.
  const global = getGlobal();
  const call = (global.__MOCKING_GUI_INSTALL_CALLS__ =
    (global.__MOCKING_GUI_INSTALL_CALLS__ ?? 0) + 1);
  const installed = global.__MOCKING_GUI_INSTALLED_SERVER__;
  if (installed?.reuse(options, call)) return installed;

  const swagger: SwaggerSources = await loadSwaggerSources(options.swagger ?? [], {
    onChange: () => getGlobal().__MOCKING_GUI_INSTALLED_SERVER__?.refresh(swagger),
    // Called at server start, outside any request: reads started later, from
    // inside a render's backend request, run here instead of in that render.
    run: leaveAsyncContext(),
  });

  const running = getGlobal().__MOCKING_GUI_INSTALLED_SERVER__;
  if (running) {
    running.update(options, swagger, call);
    return running;
  }

  const setupServer = options.setupServer ?? (await loadSetupServer());
  const installation = createInstallation(setupServer, options, swagger, call);
  getGlobal().__MOCKING_GUI_INSTALLED_SERVER__ = installation;
  return installation;
};
