import { bypass, http } from 'msw';

import { SESSION_STORAGE_KEY } from '@constants/key';

import { clearSyncCookies, getCookie } from './cookie';
import { getSessionId, subscribeSessionId } from './session';
import { readStorageItem, resolveWebStorage, writeStorageItem } from './webStorage';
import { formatTabRef, parseTabRef } from '../../api/standalone/tabRef';
import { TAB_COOKIE, TAB_HEADER, TABS_PATH } from '../../api/standalone/types';

import type { TabRef } from '../../api/standalone/types';
import type { StoredHandlerVariants } from '@mocking-gui-types/handler';
import type { HttpHandler } from 'msw';

/**
 * Tab session (ADR-0018). In a page that sets `experimental.session.endpoint`,
 * the tab keeps a copy of its panel state on the app server, under its tab ID,
 * so a server render answers with the state of the tab it renders for:
 *
 * - `POST <endpoint>/__mogu/tabs/<tab id>` sends `{ revision, configs }` on load,
 *   when the tab is shown again and on every change, as a beacon.
 * - The `mogu_tab=<tab id>.<revision>` cookie names the tab on a document request
 *   (a reload). It is written ahead of time, on load, focus, show and change:
 *   one written in `beforeunload` misses a Chromium reload (ADR-0018, check 1).
 * - The worker adds `x-mogu-tab` to the app's own Next.js requests, so a tab in
 *   the background is rendered with its own state too.
 *
 * The tab keeps the original state; the server's copy only follows it.
 */

const trimEndpoint = (endpoint: string): string => endpoint.replace(/\/+$/, '');

const tabStorage = () => resolveWebStorage('sessionStorage');

/** Revision of this tab's panel state. Kept in sessionStorage, so a reload continues it. */
export const readTabRevision = (): number => {
  const raw = readStorageItem(tabStorage(), SESSION_STORAGE_KEY.MOCKING_GUI_TAB_REVISION);
  const value = Number(raw);
  return raw !== null && Number.isSafeInteger(value) && value >= 0 ? value : 0;
};

const bumpTabRevision = (): void => {
  writeStorageItem(
    tabStorage(),
    SESSION_STORAGE_KEY.MOCKING_GUI_TAB_REVISION,
    String(readTabRevision() + 1),
  );
};

/** This tab as requests name it; `null` before the tab ID exists. */
export const currentTabRef = (): TabRef | null => {
  const id = getSessionId();
  return id ? { id, revision: readTabRevision() } : null;
};

/** No `max-age`: the cookie keeps naming the tab the user saw last until the browser closes. */
export const writeTabCookie = (ref: TabRef): void => {
  document.cookie = `${TAB_COOKIE}=${formatTabRef(ref)}; path=/; SameSite=Lax`;
};

/** Removes the cookie, but only while it still names this tab: another tab may own it now. */
const clearTabCookie = (id: string): void => {
  if (parseTabRef(getCookie(document.cookie, TAB_COOKIE))?.id !== id) return;
  document.cookie = `${TAB_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax`;
};

let warnedSend = false;

/**
 * Sends the tab's state to the app server as a beacon. A reload may start right
 * after a change, and the state has to arrive before the reload is rendered: a
 * beacon did in Chromium, Firefox and WebKit, while Firefox lost every
 * `keepalive` fetch that went through the page's own worker (ADR-0018, check 4).
 * A state over the beacon quota (64 KiB in flight) is sent with `fetch`, marked
 * with `bypass` so the worker lets it through; that one can be lost to a reload.
 */
export const sendTabState = (
  endpoint: string,
  ref: TabRef,
  configs: Record<string, StoredHandlerVariants>,
): void => {
  const body = JSON.stringify({ revision: ref.revision, configs });
  const url = new URL(
    `${trimEndpoint(endpoint)}${TABS_PATH}/${ref.id}`,
    globalThis.location?.href ?? 'http://localhost',
  ).href;

  if (
    typeof navigator.sendBeacon === 'function' &&
    navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
  ) {
    return;
  }

  const request = bypass(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    credentials: 'same-origin',
  });
  fetch(request)
    .then(response => {
      if (response.ok || warnedSend) return;
      warnedSend = true;
      console.warn(
        `[MockingGUI] ${url} answered ${response.status}, so server renders may not follow this tab's panel.`,
      );
    })
    .catch(() => {
      // Cancelled by a navigation or the server is down: the next load or show sends it again.
    });
};

/**
 * Worker handler that adds `x-mogu-tab` to the app's own Next.js requests: page
 * transitions and `router.refresh()` (`RSC: 1`) and server actions (`Next-Action`).
 * Other requests fall through to the next handler. Put it after the mock handlers.
 */
export const createTabHeaderHandler = (): HttpHandler =>
  http.all(/.*/, ({ request }) => {
    if (new URL(request.url).origin !== globalThis.location?.origin) return undefined;
    const fromNext = request.headers.get('rsc') === '1' || request.headers.has('next-action');
    if (!fromNext || request.headers.has(TAB_HEADER)) return undefined;

    const ref = currentTabRef();
    if (!ref) return undefined;

    const headers = new Headers(request.headers);
    headers.set(TAB_HEADER, formatTabRef(ref));
    return fetch(bypass(request, { headers }));
  });

export interface TabSessionOptions {
  /** `experimental.session.endpoint` of the page. */
  endpoint: string;
  /** The tab's current panel state. */
  readConfigs: () => Record<string, StoredHandlerVariants>;
  /** Calls `onChange` whenever the panel state changes; returns the unsubscribe function. */
  subscribe: (onChange: () => void) => () => void;
}

/**
 * Starts keeping this tab's session on the app server. The SSR sync cookie is
 * removed: with a tab session it would only be a second, shared copy. Returns
 * the stop function.
 */
export const startTabSession = ({
  endpoint,
  readConfigs,
  subscribe,
}: TabSessionOptions): (() => void) => {
  clearSyncCookies();

  /** Names this tab in the cookie, then sends its state. Cookie first: a reload may follow at once. */
  const publish = () => {
    const ref = currentTabRef();
    if (!ref) return;
    writeTabCookie(ref);
    sendTabState(endpoint, ref, readConfigs());
  };

  /** The window got focus: the next reload, if any, is this tab's. */
  const handleFocus = () => {
    const ref = currentTabRef();
    if (ref) writeTabCookie(ref);
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') publish();
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (event.persisted) publish();
  };

  publish();
  window.addEventListener('focus', handleFocus);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  // A duplicated tab gets its own ID a moment after it loads.
  const stopId = subscribeSessionId(publish);
  const stopChanges = subscribe(() => {
    bumpTabRevision();
    publish();
  });

  return () => {
    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('pageshow', handlePageShow);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    stopId();
    stopChanges();
    const id = getSessionId();
    if (id) clearTabCookie(id);
  };
};
