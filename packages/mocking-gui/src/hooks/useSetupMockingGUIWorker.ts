import { useEffect, useMemo, useRef, useState } from 'react';

import { useHandlerStore } from '@store/useHandlerStore';
import { setSsrSyncEnabled, syncStateToCookie } from '@utils/browser/cookie';
import { endpointBase } from '@utils/browser/endpoint';
import { ensureSessionIdentity } from '@utils/browser/session';
import { createSessionForwardHandlers, probeSession } from '@utils/browser/sessionForward';
import {
  createMockServerPassthroughHandler,
  createTabHeaderHandler,
  removeTabCookie,
  startTabSession,
} from '@utils/browser/tabSession';
import MockingGUIWorkerManager from '@utils/browser/workerManager';
import { convertToMswHandler } from '@utils/handler/convertToMsw';
import { decodeScenario } from '@utils/scenario';
import { mergeHandlersWithSwagger } from '@utils/swagger/merge';

import useSwaggerHandlerSetup from './useSwaggerHandlerSetup';

import type { HandlerConfigOption, MockingConfig } from '@mocking-gui-types/config';
import type { SessionProbe } from '@utils/browser/sessionForward';
import type { SetupWorker as Worker } from 'msw/browser';

/** One array for every render: a new one each time would install the handlers again each time. */
const NO_ON_DEMAND_HANDLERS: NonNullable<MockingConfig['onDemandHandlers']> = [];

const useSetupMockingGUIWorker = (config: MockingConfig = {}) => {
  const {
    mocks = [],
    swagger = [],
    worker: workerStartOptions = {},
    onDemandHandlers = NO_ON_DEMAND_HANDLERS,
    scenarios: scenarioCodes = [],
    ssrSync = true,
    experimental,
  } = config;
  // Read like `mountMockServer` reads its base path; the root is `/` here, so
  // "no endpoint" stays the only falsy value.
  const configuredEndpoint = experimental?.session?.endpoint;
  const sessionEndpoint =
    typeof configuredEndpoint === 'string' ? endpointBase(configuredEndpoint) || '/' : undefined;
  const [isWorkerReady, setIsWorkerReady] = useState(false);
  const [isHandlersReady, setIsHandlersReady] = useState(false);
  const handlersReadyRef = useRef(false);
  const [isMockingReady, setIsMockingReady] = useState(false);
  // The answer of the app's mock server, kept with the endpoint it came from.
  const [probe, setProbe] = useState<({ endpoint: string } & SessionProbe) | null>(null);
  // `undefined` until the current endpoint has answered; `null` when this page has no session.
  // Derived during render, so an endpoint set after mount is "not asked yet" in the
  // very render it appears, before any effect could install the tab's handlers.
  const mockSessionId: string | null | undefined = !sessionEndpoint
    ? null
    : probe?.endpoint === sessionEndpoint
      ? probe.id
      : undefined;
  const [worker, setWorker] = useState<Worker | null>(null);
  const [error, setError] = useState<Error | null>(null);
  // Outside an agent session, a page whose mock server answered keeps its panel
  // state in a tab session on the app server (ADR-0018).
  const tabSessionEndpoint =
    sessionEndpoint &&
    mockSessionId === null &&
    probe?.endpoint === sessionEndpoint &&
    probe.mounted
      ? sessionEndpoint
      : null;
  // Set synchronously so the store subscription sees it before any update. With
  // a tab session the server reads the tab's state from its copy, so the shared
  // sync cookie is removed rather than written.
  setSsrSyncEnabled(ssrSync && !tabSessionEndpoint);

  const memoizedMocks = useMemo(() => {
    return (mocks as HandlerConfigOption[]).map(mock => {
      if (!mock.responseVariants) return mock;

      const variantsMap = new Map<string, (typeof mock.responseVariants)[number]>();
      mock.responseVariants.forEach(variant => {
        variantsMap.set(`${variant.status}-${variant.name}`, variant);
      });

      return {
        ...mock,
        responseVariants: Array.from(variantsMap.values()),
      };
    });
  }, [JSON.stringify(mocks)]);

  const memoizedSwaggerSources = useMemo(() => swagger, [JSON.stringify(swagger)]);

  const memoizedScenarioCodes = useMemo(() => scenarioCodes, [JSON.stringify(scenarioCodes)]);

  const { swaggerHandlers, isSwaggerReady } = useSwaggerHandlerSetup(memoizedSwaggerSources);

  const setupInitialState = useHandlerStore(state => state.setupInitialState);
  const initScenarios = useHandlerStore(state => state.initScenarios);
  const handlerConfigs = useHandlerStore(state => state.handlerConfigs);
  const storeHandlers = useHandlerStore(state => state.handlers);
  useEffect(() => {
    const setupMockingGUIWorker = async () => {
      try {
        const worker = MockingGUIWorkerManager.getWorker();
        setWorker(worker);

        if (!MockingGUIWorkerManager.isStarted) {
          await MockingGUIWorkerManager.start(workerStartOptions);
        }

        setIsWorkerReady(true);
      } catch (err) {
        console.error('[MockingGUI] Worker setup failed, mocking disabled:', err);
        setError(err as Error);
      }
    };

    (async () => {
      await setupMockingGUIWorker();
    })();
  }, []);

  useEffect(() => {
    // Per-tab session ID, identification only (ADR-0015). Started on mount
    // rather than at import so SSR never opens a BroadcastChannel; idempotent,
    // so StrictMode's second pass is a no-op. Not torn down on unmount: the ID
    // belongs to the document, not to this component.
    ensureSessionIdentity();
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      // Backgrounded tabs can have their Service Worker idle-terminated by the
      // browser, which silently drops mocking until a reload. Re-run the
      // MOCK_ACTIVATE handshake as soon as the tab is visible again instead.
      if (document.visibilityState !== 'visible') return;
      MockingGUIWorkerManager.reactivate();

      // Handler state is per tab (sessionStorage) but the SSR sync cookie is
      // shared by every tab, so another tab may have overwritten it while this
      // one was in the background. Write this tab's state back as soon as it is
      // visible again, so a reload renders on the server with the state its
      // panel shows. Skipped until the handlers are set up: before that the
      // store only holds what was persisted. A no-op with `ssrSync: false`.
      if (!handlersReadyRef.current) return;
      const { handlerConfigs: configs, handlers } = useHandlerStore.getState();
      syncStateToCookie(configs, handlers);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!isSwaggerReady) return;

    // Seeded before setupInitialState on purpose: that call runs
    // computeActiveScenarioId, which clears a persisted activeScenarioId whose
    // scenario it cannot find in the list. Seeding afterwards would therefore
    // drop the active scenario on every reload.
    const declaredScenarios = memoizedScenarioCodes.flatMap(code => {
      const scenario = decodeScenario(code);
      if (!scenario) {
        console.warn('[MockingGUI] Skipped an unreadable code in `config.scenarios`.');
        return [];
      }
      return [scenario];
    });
    if (declaredScenarios.length > 0) initScenarios(declaredScenarios);

    // Initialize with merged Handler State when Swagger handler is ready
    const configuredHandlers = mergeHandlersWithSwagger(memoizedMocks, swaggerHandlers);
    setupInitialState(configuredHandlers);
    handlersReadyRef.current = true;
    setIsHandlersReady(true);
  }, [
    memoizedMocks,
    isSwaggerReady,
    swaggerHandlers,
    setupInitialState,
    memoizedScenarioCodes,
    initScenarios,
  ]);

  useEffect(() => {
    if (!sessionEndpoint) return;
    let cancelled = false;
    // Asked once per endpoint: a session is attached before the page loads (a cookie
    // or a header set by the automation tool), so it does not change afterwards.
    probeSession(sessionEndpoint).then(answer => {
      if (!cancelled) setProbe({ endpoint: sessionEndpoint, ...answer });
    });
    return () => {
      cancelled = true;
    };
  }, [sessionEndpoint]);

  useEffect(() => {
    // Known to run on its own panel state without a tab session (no endpoint, or
    // no mock server answered): a tab cookie left behind must not outrank the
    // sync cookie on the server.
    if (mockSessionId === null && !tabSessionEndpoint) removeTabCookie();
  }, [mockSessionId, tabSessionEndpoint]);

  useEffect(() => {
    if (!tabSessionEndpoint) return;
    return () => {
      // The page leaves this tab session (the option was taken away or changed).
      // The session removed the sync cookie when it started, so write it now: no
      // server render may be left without a state, not even while another
      // endpoint is being asked. Nothing is written when another tab session
      // follows at once or the page unmounts: the sync cookie is off then.
      if (!handlersReadyRef.current) return;
      const { handlerConfigs: configs, handlers } = useHandlerStore.getState();
      syncStateToCookie(configs, handlers);
    };
  }, [tabSessionEndpoint]);

  useEffect(() => {
    // Children render only after the handlers are in place, so the answer of the
    // session probe has to be known first: otherwise the first requests of a page
    // inside a session would be answered from the tab's own panel state.
    if (isWorkerReady && isHandlersReady && worker && mockSessionId !== undefined) {
      try {
        const convertedMswHandlers =
          mockSessionId !== null && sessionEndpoint
            ? createSessionForwardHandlers(storeHandlers, sessionEndpoint)
            : convertToMswHandler(storeHandlers, handlerConfigs);
        // Merge mocking-gui handlers with on-demand (e.g. GraphQL) handlers. The tab
        // header goes last: it only tags the app's own requests no mock answered.
        worker.resetHandlers(
          ...convertedMswHandlers,
          ...onDemandHandlers,
          ...(tabSessionEndpoint
            ? [createMockServerPassthroughHandler(tabSessionEndpoint), createTabHeaderHandler()]
            : []),
        );
        setIsMockingReady(true);
      } catch (error) {
        console.error('[MockingGUI] Failed to reset handlers:', error);
        throw error;
      }
    }
  }, [
    handlerConfigs,
    isWorkerReady,
    worker,
    storeHandlers,
    isHandlersReady,
    onDemandHandlers,
    mockSessionId,
    sessionEndpoint,
    tabSessionEndpoint,
  ]);

  useEffect(() => {
    // After the handlers are in place: the tab's state goes as a beacon, which
    // cannot be marked for the worker, so the handler that lets it through has
    // to be installed before the first one is sent.
    if (!tabSessionEndpoint || !isMockingReady) return;
    return startTabSession({
      endpoint: tabSessionEndpoint,
      readConfigs: () => useHandlerStore.getState().handlerConfigs,
      subscribe: onChange =>
        useHandlerStore.subscribe((state, previous) => {
          if (state.handlerConfigs !== previous.handlerConfigs) onChange();
        }),
    });
  }, [tabSessionEndpoint, isMockingReady]);

  return {
    isReady: isMockingReady,
    isWorkerReady,
    isHandlersReady,
    /** Session this page runs inside, or `null`. The panel's own state is not used there. */
    sessionId: mockSessionId ?? null,
    /** Whether the server knows that session. `false` for one it deleted or lost: its requests get `unknown_session`. */
    sessionKnown: mockSessionId != null && probe?.known === true,
    error,
  };
};

export default useSetupMockingGUIWorker;
