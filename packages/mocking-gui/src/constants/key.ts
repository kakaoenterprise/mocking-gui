/**
 * Keys in `window.sessionStorage` — one browser tab (session). ADR-0014.
 *
 * Internal: no entry point exports these. Resolve the storage through
 * `resolveWebStorage`, never through the bare `sessionStorage` global.
 */
export const SESSION_STORAGE_KEY = {
  MOCKING_GUI_HANDLERS: 'MOCKING_GUI_HANDLERS',
  MOCKING_GUI_SESSION_ID: 'MOCKING_GUI_SESSION_ID',
  /** Revision of the panel state the tab last sent to its app server (ADR-0018). */
  MOCKING_GUI_TAB_REVISION: 'MOCKING_GUI_TAB_REVISION',
} as const;

/**
 * Keys in `window.localStorage` — shared by every tab of the origin.
 *
 * Internal: no entry point exports these.
 */
export const LOCAL_STORAGE_KEY = {
  MOCKING_GUI_PANEL: 'MOCKING_GUI_PANEL',
  /**
   * Where 1.0.x kept the handler store. A tab whose sessionStorage is empty
   * takes the value over once and removes it from here (ADR-0014). Same string
   * as `SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS` on purpose: only the medium
   * changed, so `serializeScenario().key` did not.
   */
  LEGACY_MOCKING_GUI_HANDLERS: 'MOCKING_GUI_HANDLERS',
} as const;

/**
 * `BroadcastChannel` names. Each carries its purpose so later channels of the
 * same origin cannot collide with it.
 */
export const BROADCAST_CHANNEL_NAME = {
  /** Duplicate session ID detection between tabs (ADR-0015). */
  SESSION: 'mocking-gui:session',
} as const;

/**
 * Version stamped on the persisted store envelope.
 *
 * Passed explicitly to zustand's `persist` **and** used by the scenario
 * serializer, so the value the store expects on rehydrate and the value an
 * injected payload carries are the same constant — not two numbers that happen
 * to agree. Bumping it requires adding a `migrate` handler to the store.
 *
 * It describes the envelope's shape, not where it is stored: moving the store
 * from localStorage to sessionStorage (ADR-0014) left it at 0. Bumping it
 * without a `migrate` would also discard the 1.0.x value the legacy migration
 * hands over.
 *
 * Zustand's own default is 0; making it explicit is what removes the guesswork.
 */
export const PERSIST_VERSION = 0;
