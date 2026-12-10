import { useEffect, useMemo, useRef, useState } from 'react';

import { useHandlerStore } from '@store/useHandlerStore';
import { setSsrSyncEnabled, syncStateToCookie } from '@utils/browser/cookie';
import { ensureSessionIdentity } from '@utils/browser/session';
import MockingGUIWorkerManager from '@utils/browser/workerManager';
import { convertToMswHandler } from '@utils/handler/convertToMsw';
import { decodeScenario } from '@utils/scenario';
import { mergeHandlersWithSwagger } from '@utils/swagger/merge';

import useSwaggerHandlerSetup from './useSwaggerHandlerSetup';

import type { HandlerConfigOption, MockingConfig } from '@mocking-gui-types/config';
import type { SetupWorker as Worker } from 'msw/browser';

const useSetupMockingGUIWorker = (config: MockingConfig = {}) => {
  const {
    mocks = [],
    swagger = [],
    worker: workerStartOptions = {},
    onDemandHandlers = [],
    scenarios: scenarioCodes = [],
    ssrSync = true,
  } = config;
  // Set synchronously so the store subscription sees it before any update.
  setSsrSyncEnabled(ssrSync);
  const [isWorkerReady, setIsWorkerReady] = useState(false);
  const [isHandlersReady, setIsHandlersReady] = useState(false);
  const handlersReadyRef = useRef(false);
  const [isMockingReady, setIsMockingReady] = useState(false);
  const [worker, setWorker] = useState<Worker | null>(null);
  const [error, setError] = useState<Error | null>(null);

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
    if (isWorkerReady && isHandlersReady && worker) {
      try {
        const convertedMswHandlers = convertToMswHandler(storeHandlers, handlerConfigs);
        // Merge mocking-gui handlers with on-demand (e.g. GraphQL) handlers
        worker.resetHandlers(...convertedMswHandlers, ...onDemandHandlers);
        setIsMockingReady(true);
      } catch (error) {
        console.error('[MockingGUI] Failed to reset handlers:', error);
        throw error;
      }
    }
  }, [handlerConfigs, isWorkerReady, worker, storeHandlers, isHandlersReady, onDemandHandlers]);

  return {
    isReady: isMockingReady,
    isWorkerReady,
    isHandlersReady,
    error,
  };
};

export default useSetupMockingGUIWorker;
