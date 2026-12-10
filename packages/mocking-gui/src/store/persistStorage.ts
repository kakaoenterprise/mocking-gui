import { LOCAL_STORAGE_KEY } from '@constants/key';
import {
  readStorageItem,
  removeStorageItem,
  resolveWebStorage,
  writeStorageItem,
} from '@utils/browser/webStorage';

import type { StateStorage } from 'zustand/middleware';

type StorageGetter = () => Storage | null;

const HANDLER_STATE_WARNING =
  '[MockingGUI] sessionStorage is unavailable; panel state will not survive a reload.';
const PANEL_STATE_WARNING =
  '[MockingGUI] localStorage is unavailable; panel settings will not survive a reload.';

/** One warning per adapter — that is, per document, as each store is a module singleton. */
const createWarnOnce = (message: string) => {
  let warned = false;
  return () => {
    if (warned) return;
    warned = true;
    console.warn(message);
  };
};

const isJson = (raw: string): boolean => {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
};

interface HandlerStateStorageOptions {
  /** Defaults to `window.sessionStorage`, resolved on every call. */
  session?: StorageGetter;
  /** Where the 1.0.x value is looked up. Defaults to `window.localStorage`. */
  legacy?: StorageGetter;
}

/**
 * Storage for the handler store: `window.sessionStorage`, so every tab keeps
 * its own handler selection and scenarios. ADR-0014.
 *
 * - **Legacy migration (consume-on-read).** When the session has no value, the
 *   1.0.x localStorage value is copied over unchanged and removed from
 *   localStorage — only after the copy succeeded. A value that is not JSON is
 *   removed and the store starts from defaults. The version check and
 *   `validateAndUpdateStoredConfig` then apply exactly as before. Runs inside
 *   zustand's synchronous hydrate, so it is finished when the store module has
 *   been evaluated and needs no bootstrap call.
 * - **Never throws.** A failed write (`QuotaExceededError`, blocked storage) is
 *   swallowed with a single warning per document; the store keeps working in
 *   memory. zustand does not catch `setItem` errors itself, and a throwing
 *   storage getter would make it warn on every update instead.
 * - **Server.** Without `window` every call is a silent no-op.
 */
export const createHandlerStateStorage = ({
  session = () => resolveWebStorage('sessionStorage'),
  legacy = () => resolveWebStorage('localStorage'),
}: HandlerStateStorageOptions = {}): StateStorage => {
  const warnUnavailable = createWarnOnce(HANDLER_STATE_WARNING);

  const takeLegacyValue = (name: string): string | null => {
    const local = legacy();
    const legacyKey = LOCAL_STORAGE_KEY.LEGACY_MOCKING_GUI_HANDLERS;
    const raw = readStorageItem(local, legacyKey);
    if (raw === null) return null;

    if (!isJson(raw)) {
      removeStorageItem(local, legacyKey);
      return null;
    }

    if (writeStorageItem(session(), name, raw)) {
      removeStorageItem(local, legacyKey);
    } else {
      // Use it in this document only; the next tab that can store it takes it over.
      warnUnavailable();
    }
    return raw;
  };

  return {
    getItem: name => {
      if (typeof window === 'undefined') return null;
      return readStorageItem(session(), name) ?? takeLegacyValue(name);
    },
    setItem: (name, value) => {
      if (typeof window === 'undefined') return;
      if (!writeStorageItem(session(), name, value)) warnUnavailable();
    },
    removeItem: name => {
      if (typeof window === 'undefined') return;
      removeStorageItem(session(), name);
    },
  };
};

/**
 * Storage for the panel store: `window.localStorage`, shared by every tab of
 * the origin (layout and filters are a preference, not per-tab state).
 *
 * Same guard as the handler store — `window` only, never throws, one warning
 * per document — without the migration.
 */
export const createPanelStateStorage = (
  local: StorageGetter = () => resolveWebStorage('localStorage'),
): StateStorage => {
  const warnUnavailable = createWarnOnce(PANEL_STATE_WARNING);

  return {
    getItem: name => {
      if (typeof window === 'undefined') return null;
      return readStorageItem(local(), name);
    },
    setItem: (name, value) => {
      if (typeof window === 'undefined') return;
      if (!writeStorageItem(local(), name, value)) warnUnavailable();
    },
    removeItem: name => {
      if (typeof window === 'undefined') return;
      removeStorageItem(local(), name);
    },
  };
};
