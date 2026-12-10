export type WebStorageKind = 'sessionStorage' | 'localStorage';

/**
 * Returns `window[kind]`, or `null` where it cannot be used. ADR-0014.
 *
 * Only `window.*Storage` is ever read. Node 25+ defines a process-wide
 * `globalThis.sessionStorage` (and a `localStorage` getter that warns), so
 * referencing the bare global during SSR or in a test worker would share one
 * store across requests and test files.
 *
 * - No `window` (server, Node test environment): `null`.
 * - The getter throws `SecurityError` (storage blocked for the document,
 *   sandboxed frame): `null`.
 * - A `window` stub without the property: `null`.
 *
 * Resolve on every use rather than caching the result, so a test or a host
 * that installs `window` after this module loads is seen as it is.
 */
export const resolveWebStorage = (kind: WebStorageKind): Storage | null => {
  if (typeof window === 'undefined') return null;
  try {
    const storage: Storage | undefined = window[kind];
    return storage ?? null;
  } catch {
    return null;
  }
};

/** `storage.getItem` that reports a failure as a missing value. */
export const readStorageItem = (storage: Storage | null, key: string): string | null => {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

/**
 * `storage.setItem` that reports a failure (`QuotaExceededError`,
 * `SecurityError`, no storage) as `false` instead of throwing.
 */
export const writeStorageItem = (storage: Storage | null, key: string, value: string): boolean => {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

/** `storage.removeItem` that never throws. */
export const removeStorageItem = (storage: Storage | null, key: string): void => {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to recover: the value stays where it was.
  }
};
