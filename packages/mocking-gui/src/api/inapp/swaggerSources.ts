import { loadSwaggerHandlers } from '../../utils/swagger/load';

import type { HandlerState } from '@mocking-gui-types/handler';

export interface SwaggerSource {
  configUrl: string;
  serverUrl?: string;
}

export interface SwaggerSources {
  /** Handlers of the sources that have loaded so far, in the order the sources were given. */
  handlers(): HandlerState[];
  /** Reads the sources that failed again, each once its wait is over. Returns at once. */
  retry(): void;
}

export interface LoadSwaggerSourcesOptions {
  /** Called when a source loads after `loadSwaggerSources` has returned. */
  onChange?: () => void;
  /**
   * How long the first read may hold up the caller. The server start awaits it
   * (`instrumentation.ts`), so a document that does not answer must not stop it;
   * the read itself goes on and the document is taken in when it arrives.
   */
  startWaitMs?: number;
  /** Wait before a failed source is read again. Doubles after every failure, up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** One read is given up after this long, so a connection that hangs is tried again. */
  attemptTimeoutMs?: number;
  now?: () => number;
  /**
   * Runs a read. A retry is started from inside a backend request, which runs
   * inside the render that sent it: the installer passes a function that leaves
   * that render's async context, so the framework does not take the read for a
   * fetch of the page.
   */
  run?: <T>(load: () => T) => T;
}

interface Slot {
  source: SwaggerSource;
  handlers: HandlerState[] | null;
  loading: boolean;
  /** Earliest time of the next read, and the wait that follows the next failure. */
  retryAt: number;
  wait: number;
  warned: boolean;
}

/**
 * Reads the Swagger sources of the server-side interceptor. The interceptor is
 * installed once for the process, so unlike `setupMockingServer`, which reads
 * the documents on every call, a document that was down or slow when the server
 * started has to come in afterwards: otherwise the browser's panel, which reads
 * it later, turns on handlers the server render never gets.
 */
export const loadSwaggerSources = async (
  sources: readonly SwaggerSource[],
  {
    onChange,
    startWaitMs = 5000,
    retryMs = 10_000,
    maxRetryMs = 5 * 60_000,
    attemptTimeoutMs = 60_000,
    now = Date.now,
    run = load => load(),
  }: LoadSwaggerSourcesOptions = {},
): Promise<SwaggerSources> => {
  const slots: Slot[] = sources.map(source => ({
    source,
    handlers: null,
    loading: false,
    retryAt: 0,
    wait: retryMs,
    warned: false,
  }));
  let returned = false;

  const load = async (slot: Slot): Promise<void> => {
    slot.loading = true;
    try {
      slot.handlers = await run(() =>
        loadSwaggerHandlers(slot.source.configUrl, slot.source.serverUrl, {
          signal: AbortSignal.timeout(attemptTimeoutMs),
          silent: true,
        }),
      );
      if (returned) onChange?.();
    } catch (error) {
      if (!slot.warned) {
        slot.warned = true;
        console.warn(
          `[MockingGUI Server] Failed to load swagger from ${slot.source.configUrl}: ` +
            `${error instanceof Error ? error.message : String(error)}. ` +
            'It is read again while the server runs. Shown once per source.',
        );
      }
      slot.retryAt = now() + slot.wait;
      slot.wait = Math.min(slot.wait * 2, maxRetryMs);
    } finally {
      slot.loading = false;
    }
  };

  let stopWaiting: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(slots.map(load)),
    new Promise<void>(resolve => {
      stopWaiting = setTimeout(resolve, startWaitMs);
    }),
  ]);
  clearTimeout(stopWaiting);
  returned = true;

  return {
    handlers: () => slots.flatMap(slot => slot.handlers ?? []),
    retry() {
      for (const slot of slots) {
        if (slot.handlers === null && !slot.loading && now() >= slot.retryAt) void load(slot);
      }
    },
  };
};
