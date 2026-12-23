import { convertSwaggerToHandlers } from './convert';

import type { OpenAPI } from './convert';
import type { HandlerState } from '@mocking-gui-types/handler';

/**
 * Fetches Swagger(OpenAPI) URL and converts it to HandlerState[]
 */
export const loadSwaggerHandlers = async (
  configUrl: string,
  serverUrl?: string,
  { signal, silent = false }: { signal?: AbortSignal; silent?: boolean } = {},
): Promise<HandlerState[]> => {
  try {
    const res = await fetch(configUrl, { method: 'GET', signal });
    // Error handling (e.g., 403 Forbidden, 404 Not Found, etc.)
    if (!res.ok) {
      const statusText = res.statusText || 'Unknown Error';
      throw new Error(`HTTP ${res.status} ${statusText}`);
    }

    const baseUrl = serverUrl ?? new URL(configUrl).origin;
    const configJson = (await res.json()) as OpenAPI;
    return convertSwaggerToHandlers(baseUrl, configJson);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A caller that reads the document again and again reports the failure itself, once.
    if (!silent) {
      console.warn(`[MockingGUI] Failed to load swagger handlers from ${configUrl}: ${message}`);
    }
    throw err;
  }
};
