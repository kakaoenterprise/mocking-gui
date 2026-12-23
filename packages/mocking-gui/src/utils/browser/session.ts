import { BROADCAST_CHANNEL_NAME, SESSION_STORAGE_KEY } from '@constants/key';
import { createId, isUuidV4 } from '@utils/common/id';

import { readStorageItem, resolveWebStorage, writeStorageItem } from './webStorage';

/**
 * Per-tab session ID. ADR-0015.
 *
 * Each document keeps a UUID v4 in sessionStorage (`MOCKING_GUI_SESSION_ID`).
 * Duplicating a tab — or `window.open` with an opener — copies sessionStorage,
 * ID included, so a document that boots with an ID already stored asks the
 * other tabs whether it is in use:
 *
 * - `probe { sid, from }`: sent by a document that inherited `sid`.
 * - `taken { sid, from, to }`: sent back by a live document already using `sid`.
 *
 * Only the document that probed re-issues on `taken`; the one that was there
 * first never changes its ID. Two documents that inherited the same ID and
 * boot together answer each other, so both re-issue. There is no timer: a late
 * answer (the original tab frozen) just changes the ID late. Uniqueness is
 * eventual, not immediate — read the ID with `getSessionId()` when it is
 * needed rather than caching it at boot.
 *
 * The ID names the tab's session on its app server when the page sets
 * `experimental.session.endpoint` (ADR-0018): it then travels in the `mogu_tab`
 * cookie, the `x-mogu-tab` header and the path of the tab's `POST`. Otherwise it stays in the
 * tab. No entry point exports it. Inspect it in DevTools → Application →
 * Session Storage.
 */

type SessionMessage =
  | { kind: 'probe'; sid: string; from: string }
  | { kind: 'taken'; sid: string; from: string; to: string };

const isSessionMessage = (data: unknown): data is SessionMessage => {
  if (typeof data !== 'object' || data === null) return false;
  const message = data as Record<string, unknown>;
  if (typeof message.sid !== 'string' || typeof message.from !== 'string') return false;
  if (message.kind === 'probe') return true;
  return message.kind === 'taken' && typeof message.to === 'string';
};

/** The part of a `BroadcastChannel` the identity uses. */
export interface SessionChannel {
  post(message: SessionMessage): void;
  close(): void;
}

/** Opens a channel delivering other documents' messages, or `null` when there is none. */
export type OpenSessionChannel = (onMessage: (data: unknown) => void) => SessionChannel | null;

export interface SessionIdentityDeps {
  storage: () => Storage | null;
  openChannel: OpenSessionChannel;
  createId: () => string;
  /** Called when the ID is re-issued after a copy was detected. */
  onChange?: (id: string) => void;
}

export interface SessionIdentity {
  /** Adopts the stored ID or issues one, then listens (and probes if inherited). Idempotent. */
  start(): void;
  /** `null` until started. */
  getId(): string | null;
  /** `pagehide`: close the channel so a document in the bfcache never answers. */
  suspend(): void;
  /** `pageshow` from the bfcache: re-read the stored ID, reopen the channel and probe. */
  resume(): void;
}

export const createSessionIdentity = ({
  storage,
  openChannel,
  createId: nextId,
  onChange,
}: SessionIdentityDeps): SessionIdentity => {
  // Memory only: tells this document's messages apart from a copy's.
  const instanceId = nextId();
  let sid: string | null = null;
  let channel: SessionChannel | null = null;

  // Without sessionStorage the ID lives in this document's memory only.
  const save = (id: string) => {
    writeStorageItem(storage(), SESSION_STORAGE_KEY.MOCKING_GUI_SESSION_ID, id);
  };

  const issue = () => {
    sid = nextId();
    save(sid);
  };

  /** Adopts a well-formed stored ID; anything else is treated as none. */
  const adoptStored = (): boolean => {
    const stored = readStorageItem(storage(), SESSION_STORAGE_KEY.MOCKING_GUI_SESSION_ID);
    if (!isUuidV4(stored)) return false;
    sid = stored;
    return true;
  };

  const handleMessage = (data: unknown) => {
    if (!isSessionMessage(data) || sid === null) return;
    if (data.sid !== sid || data.from === instanceId) return;

    if (data.kind === 'probe') {
      channel?.post({ kind: 'taken', sid, from: instanceId, to: data.from });
      return;
    }
    if (data.to === instanceId) {
      issue();
      if (sid !== null) onChange?.(sid);
    }
  };

  const connect = (probe: boolean) => {
    channel = openChannel(handleMessage);
    if (probe && channel && sid !== null) {
      channel.post({ kind: 'probe', sid, from: instanceId });
    }
  };

  return {
    start() {
      if (sid !== null) return;
      const inherited = adoptStored();
      // A fresh UUID cannot collide, so only an inherited ID is probed.
      if (!inherited) issue();
      connect(inherited);
    },
    getId: () => sid,
    suspend() {
      channel?.close();
      channel = null;
    },
    resume() {
      if (sid === null || channel !== null) return;
      if (!adoptStored()) save(sid);
      connect(true);
    },
  };
};

/** Node's `BroadcastChannel` (also what jsdom test runners expose) can be `unref`ed; a browser's cannot. */
const hasUnref = (channel: object): channel is { unref: () => void } =>
  'unref' in channel && typeof channel.unref === 'function';

const openBroadcastChannel: OpenSessionChannel = onMessage => {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME.SESSION);
    // In Node an open channel with a listener keeps the process alive until it
    // is closed, and this one closes only on `pagehide`. Without `unref`, a
    // consumer's jsdom test run would not exit after mounting the boundary.
    if (hasUnref(channel)) channel.unref();
    channel.onmessage = (event: MessageEvent<unknown>) => onMessage(event.data);
    return {
      post: message => {
        try {
          channel.postMessage(message);
        } catch {
          // Closed underneath us: detection is best effort.
        }
      },
      close: () => channel.close(),
    };
  } catch {
    return null;
  }
};

let identity: SessionIdentity | null = null;
const idListeners = new Set<(id: string) => void>();

/**
 * Starts this document's session identity, once.
 *
 * Called from the boundary's mount effect, never at import: Node 18+ has a
 * global `BroadcastChannel`, and one opened while a client module is evaluated
 * during SSR would keep the server's event loop alive. Later calls (StrictMode's
 * second effect pass, a remount) are no-ops, and nothing is torn down on
 * unmount — the ID belongs to the document, not to a component.
 */
export const ensureSessionIdentity = (): void => {
  if (identity !== null || typeof window === 'undefined') return;

  const current = createSessionIdentity({
    storage: () => resolveWebStorage('sessionStorage'),
    openChannel: openBroadcastChannel,
    createId,
    onChange: id => idListeners.forEach(listener => listener(id)),
  });
  identity = current;
  current.start();

  window.addEventListener('pagehide', () => current.suspend());
  window.addEventListener('pageshow', event => {
    if (event.persisted) current.resume();
  });
};

/** This document's session ID; `null` on the server and before the boundary mounted. Internal. */
export const getSessionId = (): string | null => identity?.getId() ?? null;

/**
 * Calls `listener` when this document's ID is re-issued (a duplicated tab finds
 * out it shares its ID). Returns the unsubscribe function. Internal.
 */
export const subscribeSessionId = (listener: (id: string) => void): (() => void) => {
  idListeners.add(listener);
  return () => {
    idListeners.delete(listener);
  };
};
