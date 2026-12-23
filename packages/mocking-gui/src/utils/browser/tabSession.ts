import { bypass, http, HttpHandler, passthrough } from 'msw';

import { SESSION_STORAGE_KEY } from '@constants/key';

import { clearSyncCookies, getCookie } from './cookie';
import { endpointBase } from './endpoint';
import { getSessionId, subscribeSessionId } from './session';
import { readStorageItem, resolveWebStorage, writeStorageItem } from './webStorage';
import { formatTabRef, MAX_TAB_REVISION, parseTabRef } from '../../api/standalone/tabRef';
import { CONTROL_PREFIX, TAB_COOKIE, TAB_HEADER, TABS_PATH } from '../../api/standalone/types';

import type { TabRef } from '../../api/standalone/types';
import type { StoredHandlerVariants } from '@mocking-gui-types/handler';

/**
 * Tab session (ADR-0018). In a page that sets `experimental.session.endpoint`,
 * the tab keeps a copy of its panel state on the app server, under its tab ID,
 * so a server render answers with the state of the tab it renders for:
 *
 * - `POST <endpoint>/__mogu/tabs/<tab id>` sends `{ revision, configs }` on load,
 *   on focus, when the tab is shown again and on every change, as a beacon.
 * - The `mogu_tab=<tab id>.<revision>` cookie names the tab on a document request
 *   (a reload). It is written ahead of time, on load, focus, show and change:
 *   one written in `beforeunload` misses a Chromium reload (ADR-0018, check 1).
 * - The worker adds `x-mogu-tab` to the app's own Next.js requests, so a tab in
 *   the background is rendered with its own state too (not in a browser that
 *   cannot hand a response stream to its worker: there the cookie names the
 *   tab). The server can lose its copy without the tab knowing (a restart, the
 *   30 minute expiry), so the state is sent again before such a request once
 *   the last send is `TAB_RESEND_MS` old.
 *
 * The tab keeps the original state; the server's copy only follows it.
 */

/**
 * How old the last send may be before a Next.js request sends the state again
 * first. The server does not tell a tab that its copy is gone, so this bounds
 * how long a tab that only navigates inside the page is rendered from the
 * handlers' defaults. Not measured: one extra same-origin request per interval.
 */
export const TAB_RESEND_MS = 5000;

/** A Next.js request does not wait longer than this for the state sent before it. */
const TAB_RESEND_TIMEOUT_MS = 1000;

const tabStorage = () => resolveWebStorage('sessionStorage');

/**
 * The newest revision this document has counted. The page's own code can clear
 * sessionStorage (a logout) while the document, and with it the tab ID, lives
 * on: counting from 0 again under the same ID would make the server take every
 * state that follows for an old one and keep the copy it has.
 */
let countedRevision = 0;

/** Revision of this tab's panel state. Kept in sessionStorage too, so a reload continues it. */
export const readTabRevision = (): number => {
  const raw = readStorageItem(tabStorage(), SESSION_STORAGE_KEY.MOCKING_GUI_TAB_REVISION);
  const value = Number(raw);
  // Above what the server reads (`MAX_TAB_REVISION`) is not a revision this code
  // wrote: a cookie with it would name no tab at all.
  const stored =
    raw !== null && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TAB_REVISION
      ? value
      : 0;
  if (stored < countedRevision) {
    // The storage was cleared: put the revision back, so a reload continues it
    // even when no change comes first (the tab ID can come back the same way).
    writeStorageItem(
      tabStorage(),
      SESSION_STORAGE_KEY.MOCKING_GUI_TAB_REVISION,
      String(countedRevision),
    );
  }
  countedRevision = Math.max(countedRevision, stored);
  return countedRevision;
};

const bumpTabRevision = (): void => {
  countedRevision = readTabRevision() + 1;
  writeStorageItem(
    tabStorage(),
    SESSION_STORAGE_KEY.MOCKING_GUI_TAB_REVISION,
    String(countedRevision),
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

/**
 * Removes the tab cookie, whichever tab it names. For a page that does not keep
 * a tab session: the server reads `mogu_tab` before `mocking_gui_sync`, so one
 * left behind (an earlier load in tab session mode, an option removed) would
 * keep server renders on a copy nobody updates. The mirror of `startTabSession`
 * removing the sync cookie; a tab that does keep a session writes its cookie
 * again on its next load, focus, show or change.
 */
export const removeTabCookie = (): void => {
  if (getCookie(document.cookie, TAB_COOKIE) === null) return;
  document.cookie = `${TAB_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax`;
};

let warnedSend = false;
/** `Date.now()` of the last time this tab sent its state. */
let lastSentAt = 0;

const tabStateUrl = (endpoint: string, id: string): string =>
  new URL(
    `${endpointBase(endpoint)}${TABS_PATH}/${id}`,
    globalThis.location?.href ?? 'http://localhost',
  ).href;

/** The state as a request the page's own worker lets through. */
const tabStateRequest = (url: string, body: string): Request =>
  bypass(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    credentials: 'same-origin',
  });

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
  const url = tabStateUrl(endpoint, ref.id);
  lastSentAt = Date.now();

  if (
    typeof navigator.sendBeacon === 'function' &&
    navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
  ) {
    return;
  }

  fetch(tabStateRequest(url, body))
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

/** The tab session this document keeps, for the re-send before a Next.js request. */
let activeSession: Pick<TabSessionOptions, 'endpoint' | 'readConfigs'> | null = null;
let pendingResend: Promise<void> | null = null;

/**
 * Sends the state again when the last send is old, and resolves once the server
 * has it (or `TAB_RESEND_TIMEOUT_MS` passed). Awaited, unlike the beacon: the
 * request that follows must be rendered from this copy, and no reload is under
 * way that could cancel it. Requests that arrive together share one send.
 */
const resendIfStale = (): Promise<void> => {
  if (pendingResend) return pendingResend;
  if (!activeSession || Date.now() - lastSentAt < TAB_RESEND_MS) return Promise.resolve();

  const ref = currentTabRef();
  if (!ref) return Promise.resolve();

  const { endpoint, readConfigs } = activeSession;
  lastSentAt = Date.now();
  pendingResend = fetch(
    tabStateRequest(
      tabStateUrl(endpoint, ref.id),
      JSON.stringify({ revision: ref.revision, configs: readConfigs() }),
    ),
    { signal: AbortSignal.timeout(TAB_RESEND_TIMEOUT_MS) },
  )
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      pendingResend = null;
    });
  return pendingResend;
};

/** The app's own Next.js requests: page transitions and `router.refresh()` (`RSC: 1`), server actions (`Next-Action`). */
const isOwnNextRequest = (request: Request): boolean => {
  if (new URL(request.url).origin !== globalThis.location?.origin) return false;
  const fromNext = request.headers.get('rsc') === '1' || request.headers.has('next-action');
  return fromNext && !request.headers.has(TAB_HEADER);
};

/** Statuses whose response cannot carry a body, not even an empty stream (101 never reaches `fetch`). */
const NULL_BODY_STATUS = new Set([204, 205, 304]);

let streamReachesWorker: boolean | null = null;

/**
 * Whether the page can hand a response stream to its service worker; the check
 * msw makes. Where it cannot (WebKit 26.0), msw reads a handler's response to
 * its end before the page gets any of it, so a streamed page transition sent
 * from here would arrive in one piece (1.86 s against 0.07 s for the first
 * paint of a page with a 1.8 s `Suspense` boundary; ADR-0018, check 7).
 */
const canHandStreamToWorker = (): boolean => {
  if (streamReachesWorker === null) {
    try {
      const stream = new ReadableStream({ start: controller => controller.close() });
      const channel = new MessageChannel();
      channel.port1.postMessage(stream, [stream]);
      channel.port1.close();
      streamReachesWorker = true;
    } catch {
      streamReachesWorker = false;
    }
  }
  return streamReachesWorker;
};

/**
 * Matches the app's own Next.js requests and nothing else. A handler that
 * matches a request counts as handling it for MSW, even without a response, so
 * a catch-all here would silence the worker's `onUnhandledRequest` for every
 * request. Written as a subclass: `http.all` takes a predicate function only
 * from msw 2.11, and the package supports msw from 2.8.
 */
class TabHeaderHandler extends HttpHandler {
  // A plain boolean on purpose: msw before 2.11 reads the result without awaiting
  // it, so a promise would match every request. Later versions type it as a
  // promise and await it, which a boolean satisfies at run time.
  predicate(args: { request: Request }): Promise<boolean> {
    return isOwnNextRequest(args.request) as unknown as Promise<boolean>;
  }
}

/**
 * Worker handler that lets the page's own calls to the app's mock server
 * through. The tab's state goes as a beacon, which cannot carry the
 * `msw/passthrough` mark: without a handler the worker reports each one as
 * unhandled, and a worker started with `onUnhandledRequest: 'error'` would
 * answer it with a 500 of its own, so the state would never reach the server.
 */
export const createMockServerPassthroughHandler = (endpoint: string): HttpHandler =>
  http.all(`${endpointBase(endpoint)}${CONTROL_PREFIX}/*`, () => passthrough());

/**
 * Worker handler that adds `x-mogu-tab` to the app's own Next.js requests.
 * Put it after the mock handlers.
 */
export const createTabHeaderHandler = (): HttpHandler =>
  new TabHeaderHandler(/.+/, /.*/, async ({ request }) => {
    await resendIfStale();
    const ref = currentTabRef();
    if (!ref) return undefined;
    // The response could not be streamed to the page from here. Without one the
    // worker sends the original request, and the `mogu_tab` cookie names the tab:
    // right for the tab the user is in, not for one in the background.
    if (!canHandStreamToWorker()) return undefined;
    // `redirect: 'manual'` ends in an `opaqueredirect` response (status 0), which
    // the worker cannot build for the page: the request is the worker's to send.
    if (request.redirect === 'manual') return undefined;

    const headers = new Headers(request.headers);
    headers.set(TAB_HEADER, formatTabRef(ref));
    let response: Response;
    try {
      response = await fetch(bypass(request, { headers }));
    } catch {
      // The server is down or the request was cancelled. Without a response the
      // worker sends the original request, which fails the way it would without
      // this handler; a throw here would turn into a 500 the worker makes up.
      return undefined;
    }

    // The page gets a response the worker builds, and such a response is never
    // `redirected`. Next.js reads that flag to move the address to where a
    // redirected navigation ended (a middleware redirect). So a redirected GET
    // is not answered from here: without a response the worker sends the
    // original request itself and the page gets the network's own response. That
    // request carries no header, so its render is named by the `mogu_tab` cookie.
    // A request with a body (a server action) is not sent a second time.
    if (response.redirected && request.method === 'GET') {
      void response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    // The page got an empty stream with a status that carries no body (through
    // its own worker), and the worker cannot build `new Response(stream, { status: 204 })`:
    // the page's request would end as a network error.
    if (NULL_BODY_STATUS.has(response.status)) {
      return new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
    return response;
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
  const session = { endpoint, readConfigs };
  activeSession = session;

  /** Names this tab in the cookie, then sends its state. Cookie first: a reload may follow at once. */
  const publish = () => {
    const ref = currentTabRef();
    if (!ref) return;
    writeTabCookie(ref);
    sendTabState(endpoint, ref, readConfigs());
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') publish();
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (event.persisted) publish();
  };

  publish();
  // The window got focus: the next reload, if any, is this tab's. The state goes
  // along, in case the server lost its copy while the window was left alone.
  window.addEventListener('focus', publish);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  // A duplicated tab gets its own ID a moment after it loads.
  const stopId = subscribeSessionId(publish);
  const stopChanges = subscribe(() => {
    bumpTabRevision();
    publish();
  });

  return () => {
    if (activeSession === session) activeSession = null;
    window.removeEventListener('focus', publish);
    window.removeEventListener('pageshow', handlePageShow);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    stopId();
    stopChanges();
    const id = getSessionId();
    if (id) clearTabCookie(id);
  };
};
