import { getResponse, http, matchRequestUrl, passthrough } from 'msw';

import { currentMockingContext } from './context';
import {
  COOKIE_KEY,
  getCookie,
  isSyncCookieName,
  listCookieNames,
} from '../../utils/common/syncFormat';
import { convertToMswHandler } from '../../utils/handler/convertToMsw';
import { toMswPath } from '../../utils/handler/pathParams';
import { reconstructHandlerConfigsFromCookie } from '../../utils/server/state';
import { loadSwaggerHandlers } from '../../utils/swagger/load';
import { mergeHandlersWithSwagger } from '../../utils/swagger/merge';
import { answerFromDecision, indexByKey } from '../standalone/decision';

import type { MockingContextResolver, MockingRequestContext } from './context';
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
   */
  sessions?: Pick<MockServer, 'decide' | 'readTab'>;
  /**
   * `setupServer` from `msw/node`. By default it is loaded from the dependencies
   * of the working directory; pass it when `msw` is installed somewhere else.
   */
  setupServer?: SetupServerFn;
}

type SetupServerFn = (...handlers: RequestHandler[]) => SetupServer;

/**
 * Loads `msw/node` at run time, from the app's own dependencies. This file ships
 * in an entry that browser bundles load too, and `msw/node` has no browser build,
 * so the module graph must not name it: a bundler resolves every import it finds.
 */
const loadSetupServer = (): SetupServerFn => {
  const nodeModule = globalThis.process?.getBuiltinModule?.('node:module');
  if (!nodeModule) {
    throw new Error(
      '[MockingGUI] installMockingServer needs Node.js 22.3 or later (process.getBuiltinModule).',
    );
  }
  const requireFromApp = nodeModule.createRequire(`${process.cwd()}/`);
  try {
    return (requireFromApp('msw/node') as { setupServer: SetupServerFn }).setupServer;
  } catch {
    throw new Error(
      '[MockingGUI] Could not load "msw/node" from the working directory. ' +
        'Pass it yourself: installMockingServer({ setupServer }).',
    );
  }
};

export interface InstalledMockingServer {
  /** Stops intercepting. Meant for tests; an app keeps it installed for the life of the process. */
  close(): void;
}

type SwaggerSource = { configUrl: string; serverUrl?: string };

/** Handlers of the Swagger sources that loaded, and the sources that did not. */
interface SwaggerLoad {
  handlers: HandlerState[];
  failed: SwaggerSource[];
}

interface Installation extends InstalledMockingServer {
  update(options: InstallMockingServerOptions, swagger: SwaggerLoad): void;
}

/**
 * A Swagger document that does not answer must not hold up the server start:
 * `installMockingServer` is awaited in `instrumentation.ts`.
 */
const SWAGGER_LOAD_TIMEOUT_MS = 5000;

/**
 * How long after a failed load a source is read again. The interceptor is
 * installed once, so a document that was down when the server started (the
 * backend not up yet, no VPN) would otherwise stay out until a restart, while
 * the browser's panel reads it later and turns its handlers on.
 */
const SWAGGER_RETRY_MS = 10_000;

const getGlobal = () =>
  globalThis as unknown as { __MOCKING_GUI_INSTALLED_SERVER__?: Installation };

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
    const method = request.method.toLowerCase();
    const target = `${method} ${url.origin}${url.pathname}`;
    const cached = cache.get(target);
    if (cached !== undefined) return cached;

    // A path-only handler url is matched against the request's own origin.
    const result = routes.some(
      route =>
        (route.method === 'all' || route.method === method) &&
        matchRequestUrl(url, route.path, url.origin).matches,
    );
    if (cache.size >= TARGET_CACHE_LIMIT) cache.clear();
    cache.set(target, result);
    return result;
  };
};

const loadSwaggerSources = async (
  sources: readonly SwaggerSource[],
  { quiet = false }: { quiet?: boolean } = {},
): Promise<SwaggerLoad> => {
  const loaded = await Promise.all(
    sources.map(async source => {
      try {
        return await loadSwaggerHandlers(source.configUrl, source.serverUrl, {
          signal: AbortSignal.timeout(SWAGGER_LOAD_TIMEOUT_MS),
        });
      } catch {
        if (!quiet) {
          console.warn(
            `[MockingGUI Server] Failed to load swagger from ${source.configUrl}; ` +
              'it is read again while the server runs.',
          );
        }
        return null;
      }
    }),
  );
  return {
    handlers: loaded.flatMap(handlers => handlers ?? []),
    failed: sources.filter((_, index) => loaded[index] === null),
  };
};

const mergeHandlers = (
  options: InstallMockingServerOptions,
  swaggerHandlers: HandlerState[],
): HandlerState[] =>
  mergeHandlersWithSwagger([...(options.mocks ?? [])] as HandlerConfigOption[], swaggerHandlers);

const createInstallation = (
  setupServer: SetupServerFn,
  initialOptions: InstallMockingServerOptions,
  initialSwagger: SwaggerLoad,
): Installation => {
  let options = initialOptions;
  let swagger = initialSwagger;
  let swaggerTriedAt = Date.now();
  let handlers = mergeHandlers(options, swagger.handlers);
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
   * Reads the Swagger sources that failed again, in the background, once the
   * last try is `SWAGGER_RETRY_MS` old. Started by a backend request rather than
   * a timer, so an idle server does nothing.
   */
  const retrySwagger = () => {
    if (swagger.failed.length === 0 || Date.now() - swaggerTriedAt < SWAGGER_RETRY_MS) return;
    swaggerTriedAt = Date.now();
    const tried = swagger;
    void loadSwaggerSources(tried.failed, { quiet: true }).then(result => {
      // Installed again meanwhile (a dev server reload): that load is the current one.
      if (swagger !== tried) return;
      swagger = { handlers: [...tried.handlers, ...result.handlers], failed: result.failed };
      if (result.handlers.length > 0) useHandlers(mergeHandlers(options, swagger.handlers));
    });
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
    http.all('*', async ({ request }) => {
      retrySwagger();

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
        return answered ?? passthrough();
      }

      if (context.tab && options.sessions) {
        // Built the way the tab's worker builds it, from the same panel state, so
        // the server render and the tab's own requests get the same answers.
        const configs = await options.sessions.readTab(context.tab);
        const response = await getResponse(handlersForTab(configs), request, resolution);
        return response ?? passthrough();
      }

      const response = await getResponse(handlersFor(context.cookie), request, resolution);
      return response ?? passthrough();
    }),
  );
  server.listen({ onUnhandledRequest: 'bypass' });

  return {
    update(nextOptions, nextSwagger) {
      options = nextOptions;
      swagger = nextSwagger;
      swaggerTriedAt = Date.now();
      useHandlers(mergeHandlers(options, swagger.handlers));
    },
    close() {
      server.close();
      delete getGlobal().__MOCKING_GUI_INSTALLED_SERVER__;
    },
  };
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
  const swagger = await loadSwaggerSources(options.swagger ?? []);

  const running = getGlobal().__MOCKING_GUI_INSTALLED_SERVER__;
  if (running) {
    running.update(options, swagger);
    return running;
  }

  const setupServer = options.setupServer ?? loadSetupServer();
  const installation = createInstallation(setupServer, options, swagger);
  getGlobal().__MOCKING_GUI_INSTALLED_SERVER__ = installation;
  return installation;
};
