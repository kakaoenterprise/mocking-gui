import { getResponse, http, passthrough } from 'msw';

import { currentMockingContext } from './context';
import { getHandlerKey } from '../../utils/common/keys';
import {
  COOKIE_KEY,
  getCookie,
  isSyncCookieName,
  listCookieNames,
} from '../../utils/common/syncFormat';
import { convertToMswHandler } from '../../utils/handler/convertToMsw';
import { reconstructHandlerConfigsFromCookie } from '../../utils/server/state';
import { loadSwaggerHandlers } from '../../utils/swagger/load';
import { mergeHandlersWithSwagger } from '../../utils/swagger/merge';
import { answerFromDecision } from '../standalone/decision';

import type { MockingContextResolver, MockingRequestContext } from './context';
import type { MockServer } from '../standalone/types';
import type { HandlerConfigOption, MockingServerConfig } from '@mocking-gui-types/config';
import type { HandlerState } from '@mocking-gui-types/handler';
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
   * the session decides, and the answer is built here from `mocks`.
   */
  sessions?: Pick<MockServer, 'decide'>;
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

interface Installation extends InstalledMockingServer {
  update(options: InstallMockingServerOptions, handlers: HandlerState[]): void;
}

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

const loadSwaggerHandlersSafe = async (source: { configUrl: string; serverUrl?: string }) => {
  try {
    return await loadSwaggerHandlers(source.configUrl, source.serverUrl);
  } catch {
    console.warn(`[MockingGUI Server] Failed to load swagger from ${source.configUrl}`);
    return [];
  }
};

const createInstallation = (
  setupServer: SetupServerFn,
  initialOptions: InstallMockingServerOptions,
  initialHandlers: HandlerState[],
): Installation => {
  let options = initialOptions;
  let handlers = initialHandlers;
  let byKey = new Map(handlers.map(handler => [getHandlerKey(handler), handler]));
  const cache = new Map<string, RequestHandler[]>();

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

  const resolveContext = async (): Promise<MockingRequestContext | null> => {
    try {
      return (await (options.context ?? currentMockingContext)()) ?? null;
    } catch {
      // Outside a browser request (build-time render, background work): nothing to apply.
      return null;
    }
  };

  // One handler for the life of the process. Which mock answers is decided per
  // request, from the browser request being rendered, so concurrent renders with
  // different states never see each other's handlers.
  const server: SetupServer = setupServer(
    http.all('*', async ({ request }) => {
      const context = await resolveContext();
      if (!context) return passthrough();

      if (context.sessionId && options.sessions) {
        // The session decides from the method and url alone; the answer is built
        // here from a clone, so a request let through still carries its body.
        const decision = options.sessions.decide(
          { method: request.method, url: request.url, origin: 'server' },
          context.sessionId,
        );
        const answered = await answerFromDecision(decision, key => byKey.get(key), request, {
          baseUrl: new URL(request.url).origin,
        });
        return answered ?? passthrough();
      }

      const response = await getResponse(handlersFor(context.cookie), request);
      return response ?? passthrough();
    }),
  );
  server.listen({ onUnhandledRequest: 'bypass' });

  return {
    update(nextOptions, nextHandlers) {
      options = nextOptions;
      handlers = nextHandlers;
      byKey = new Map(handlers.map(handler => [getHandlerKey(handler), handler]));
      cache.clear();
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
 * session when it has one, the panel cookie otherwise. A request made outside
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
  const { mocks = [], swagger = [] } = options;
  const swaggerHandlers = (await Promise.all(swagger.map(loadSwaggerHandlersSafe))).flat();
  const handlers = mergeHandlersWithSwagger([...mocks] as HandlerConfigOption[], swaggerHandlers);

  const running = getGlobal().__MOCKING_GUI_INSTALLED_SERVER__;
  if (running) {
    running.update(options, handlers);
    return running;
  }

  const setupServer = options.setupServer ?? loadSetupServer();
  const installation = createInstallation(setupServer, options, handlers);
  getGlobal().__MOCKING_GUI_INSTALLED_SERVER__ = installation;
  return installation;
};
