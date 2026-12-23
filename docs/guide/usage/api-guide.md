# API Reference

You are writing `config.ts` and need to know what a field is called or what it
accepts. Every type the library exports is here.

## Entry Points

The package is split into subpaths by **domain and runtime**, never by assumed usage. The root entry contains types only.

| Import path                            | Nature                            | Exports                                                                                                  |
| -------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `@kakaocloud/mocking-gui`              | Shared type contract (types only) | `MockingConfig`, `HandlerConfigOption`, `ReadonlyHandlerConfig`, `SwaggerSourceConfigOption`, `Scenario` |
| `@kakaocloud/mocking-gui/browser`      | Browser runtime                   | `MockingGUIBoundary`                                                                                     |
| `@kakaocloud/mocking-gui/server`       | Node / SSR runtime                | `setupMockingServer`                                                                                     |
| `@kakaocloud/mocking-gui/experimental` | Pre-release features (see below)  | currently: scenario authoring & injection API, standalone mock server                                    |

### Experimental features

Features published under the `alpha` / `beta` npm dist-tags are exported **only** from `@kakaocloud/mocking-gui/experimental`.

- This entry is **outside semver guarantees**: a minor release may change or remove anything in it. Pin an exact version if you depend on it.
- Exported symbols carry an `@experimental` JSDoc tag.
- When a feature graduates it moves to its domain entry in a minor release (the scenario API is planned for `@kakaocloud/mocking-gui/scenario` in `1.1.0`). The old export stays in `/experimental` as `@deprecated` for **one minor release**, then is removed.
- Install pre-releases with `npm i @kakaocloud/mocking-gui@alpha` (or `@beta`).

### Readonly handler declarations

`MockingConfig.mocks` accepts `readonly ReadonlyHandlerConfig[]`, so handler collections may be declared with `as const`. That is what lets the scenario API infer handler and variant names as literals.

```ts
import { defineRegistry } from '@kakaocloud/mocking-gui/experimental';
import type { ReadonlyHandlerConfig } from '@kakaocloud/mocking-gui';

// Preferred: declare inline in defineRegistry — no `as const`, no `satisfies` needed.
const registry = defineRegistry([
  {
    name: 'Users',
    url: '/api/users',
    method: 'get',
    responseVariants: [{ name: 'Success', status: 200 }],
  },
]);

// When the array lives in its own variable:
export const handlers = [
  {
    name: 'Users',
    url: '/api/users',
    method: 'get',
    responseVariants: [{ name: 'Success', status: 200 }],
  },
] as const satisfies readonly ReadonlyHandlerConfig[];

// Existing arrays annotated as HandlerConfigOption[] still work; only name
// autocomplete degrades to `string`. Runtime validation is unchanged.
```

## Configuration

### `MockingConfig`

The configuration object used in `config.ts`.

```typescript
interface MockingConfig {
  /** Handler collection. Accepts `as const` declarations. */
  mocks?: readonly ReadonlyHandlerConfig[];

  /** List of Swagger/OpenAPI configurations */
  swagger?: SwaggerSourceConfigOption[];

  /** MSW Worker related settings */
  worker?: WorkerStartOptions;

  /**
   * Escape hatch: native MSW RequestHandlers passed straight to the worker.
   * Only for MSW features Mocking GUI does not provide (graphql.*, ws.*).
   * NOT shown in the panel, NOT toggleable, NOT applied on the server.
   * Every http.* handler belongs in `mocks`, not here.
   */
  onDemandHandlers?: RequestHandler[];

  /**
   * Scenario share codes seeded into the panel of every new tab. A scenario the
   * tab already holds (same id) is left as it is; seeding never activates one.
   */
  scenarios?: string[];

  /**
   * Mirror panel state into the `mocking_gui_sync` cookie read by
   * `setupMockingServer`. Default `true`. Set `false` in browser-only
   * projects to keep the cookie off every request.
   */
  ssrSync?: boolean;
}
```

#### `onDemandHandlers` vs `mocks`

| Behavior                              | `mocks` | `onDemandHandlers` |
| ------------------------------------- | ------- | ------------------ |
| Visible / controllable in the panel   | Yes     | No                 |
| Included in Scenarios                 | Yes     | No                 |
| Applied by `setupMockingServer` (SSR) | Yes     | No                 |
| Registration order in MSW             | first   | after `mocks`      |
| `graphql.*` / `ws.*` support          | No      | Yes                |

Because `mocks` is registered first and a disabled `mocks` entry returns `passthrough()`, registering the same endpoint in both places makes the `onDemandHandlers` copy unreachable. See the [Handler Guide](./handler-guide#escape-hatch-ondemandhandlers) for the migration rule.

### `SwaggerSourceConfigOption`

```typescript
interface SwaggerSourceConfigOption {
  /** Name to display in the panel */
  name: string;

  /** URL of the Swagger JSON document */
  configUrl: string;

  /** (Optional) Base URL to send actual API requests to (use if different from the host in Swagger doc) */
  serverUrl?: string;
}
```

## Server-Side

### `setupMockingServer`

Sets up the mocking server in Node.js environments (e.g., Next.js SSR, RSC).

It returns `null` with a console warning only when called in a browser (a DOM is present and no Node.js runtime is detected); Node-based test environments such as `jsdom` and `happy-dom` create the server as usual.

```typescript
import { setupMockingServer } from '@kakaocloud/mocking-gui/server';

// Usage example
const server = await setupMockingServer({
  ...MockingConfig,
  cookie: '...', // Browser cookie string (for client state synchronization)
});

server.listen(); // Start intercepting requests
server.close(); // Stop intercepting requests
```

> **Concurrent renders.** `setupMockingServer` replaces the handlers of one server shared by the whole process, and `server.close()` stops interception for every render in flight, not only the one that called it. When two requests with different panel states are rendered at the same time, or one finishes while another is still fetching, a render can be answered with the other request's mocks or by the real backend. Call `listen()` once and do not `close()` per request; for renders that overlap (parallel tests, several agents), use [`installMockingServer`](#installmockingserver-experimental), which decides per request.

#### How `cookie` synchronization works

The GUI panel keeps the browser and the server in step through one cookie, `mocking_gui_sync`.

- It lists only the handlers that are **enabled** in the panel. Each entry is a short hash of the handler key plus the response type and variant, and those two are written only when they differ from the handler's default. Disabled handlers are not sent at all, so the cookie carries the delta from the default state.
- The server resolves each hash against the handlers it registered from `mocks` and `swagger`. Both sides must therefore be configured with the same handlers (same `url`, `method`, and Swagger `serverUrl`).
- Every write first removes any `mocking_gui_sync*` cookie a previous write left behind, so stale state never accumulates in the request header.
- The value is budgeted at 3 800 bytes (roughly 300 enabled handlers). Beyond that, Swagger handler overrides are dropped first and a warning naming them is logged in the browser console; if Manual/Auto overrides alone exceed the budget, trailing ones are dropped too so that the leading ones still sync, with a warning. The budget exists because request headers have a total limit (16 KB in Node, 8 KB in nginx) shared with every other cookie on the site.
- The value uses only characters that `encodeURIComponent` leaves untouched, so cookie APIs that re-serialize values (such as Next.js `cookies().toString()`) pass it through unchanged.
- If your project never calls `setupMockingServer`, pass `ssrSync: false` in `MockingConfig`. The cookie is then not written at all, and any `mocking_gui_sync*` cookie an earlier version left behind is removed on the next panel change.
- Panel state is kept per browser tab, but cookies are shared by every tab of the site, so the cookie reflects **the tab that last wrote it** — including a tab that just opened with the defaults. A tab writes the cookie again when it becomes visible, but a server render can still show another tab's state (for example with two windows side by side); see [Server render shows another tab's handler state](../troubleshooting#server-render-shows-another-tab-s-handler-state).
- A page that keeps a tab session does not write this cookie and removes one left behind: its server render reads the tab's state from the mounted server instead. That is a page that sets `experimental.session.endpoint`, got an answer from the mounted server's `whoami`, and is not inside a mock session; a page whose `whoami` did not answer, or one inside a session, still writes the cookie. See [Tab sessions](#tab-sessions).

### `createMockServer` (experimental)

Creates the store of mock **sessions** an app serves from its own route. Each session is an independent mock state (a scenario plus the picks laid over it), so one running app can serve several test workers, capture jobs or agents at the same time. It reads the same `mocks` and scenarios as the worker and `setupMockingServer`.

The store only decides. For each request the app sends to its backend it answers, from the method and url alone, which answer the session gives (`decide`). The server render's interceptor ([`installMockingServer`](#installmockingserver-experimental)) and the page's worker build the response themselves from that decision with their own handlers, so a request that is let through keeps its body and a `fail` answer is a real network error where it runs. The store is reached over HTTP through a route of the app; see [Sessions inside the app](#sessions-inside-the-app).

```typescript
import { createMockServer } from '@kakaocloud/mocking-gui/experimental';

const mockServer = createMockServer({
  mocks: registry.handlers, // the same list the app passes to installMockingServer and MockingConfig
  scenarios: [listed, empty],
});
```

A handler matches a request by its whole url, host included, the same way MSW matches it when the answer is built. A path-only handler url (`/api/users`) matches on the request's own origin. When two handlers share a method and url (another name for a path parameter is still the same url), the later one replaces the earlier one, as in the panel, so a session, the panel and the server render all answer with the same handler. A request that is not http(s) (`data:`, `blob:`) or whose path cannot be decoded is never matched.

`mockServer.update({ mocks, scenarios })` replaces the handlers, and the scenarios when given, and keeps every session. It is for a dev server that evaluates a handler file again while the store lives on. `installMockingServer` calls it itself when the store is its `sessions` and it is called again with another `mocks` array, so an app seldom has to; see [Editing handlers while `next dev` runs](#editing-handlers-while-next-dev-runs). A pick or a stored config that names a variant the edited handler no longer has lets its requests through (logged as `passthrough`, the pick's `times` untouched) until the handler has that variant again.

**Control API.** Plain HTTP under `<basePath>/__mogu`, so a test runner, a script and an agent all drive a session the same way.

| Call                                                          | What it does                                                                                                                           |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /__mogu/health`                                          | Counts of handlers, scenarios and sessions, and the `root` folder the store was created with                                           |
| `GET /__mogu/handlers`, `GET /__mogu/scenarios`               | The names the calls below accept                                                                                                       |
| `POST /__mogu/sessions`                                       | Creates a session from a `scenario`, from a copy of another session (`from`) or from explicit `configs`. Returns its header and cookie |
| `GET /__mogu/sessions`, `GET` / `DELETE /__mogu/sessions/:id` | Lists the sessions, reads one session's state, removes it                                                                              |
| `PUT /__mogu/sessions/:id/scenario`                           | Replaces the session's scenario and drops its picks                                                                                    |
| `POST` / `DELETE /__mogu/sessions/:id/picks`                  | Lays one override over the scenario, or clears all of them                                                                             |
| `POST /__mogu/sessions/:id/mark`                              | Labels the requests that follow with a screen name                                                                                     |
| `GET /__mogu/sessions/:id/log`                                | The requests the session decided: path, handler, variant, status, and whether the page or the server render sent it                    |
| `GET /__mogu/sessions/:id/wait`                               | Responds once a handler has been requested the given number of times                                                                   |

A pick names a `handler` and exactly one answer: `variant`, `auto: true`, an inline `response` or `fail: 'network'`. It may add `delay` (ms before that answer) and `times` (it stops after answering that many requests, and the pick below it or the scenario answers again). The newest pick with `times` left answers.

```sh
curl -X POST "$APP/mogu/__mogu/sessions/$SESSION/picks" -H 'content-type: application/json' \
  -d '{ "handler": "Users", "response": { "status": 500, "body": { "code": "INTERNAL" } }, "times": 1 }'
```

- A request no enabled mock answers goes to the real backend. The log records it with `source: 'passthrough'` and no status. Swagger handler configs are not answered by a session.
- The log keeps the newest 5 000 entries. `wait` counts up to 5 000 requests of one handler, also ones other traffic has pushed out of the log; a larger `count` is refused.
- A pick or a config that could not be built later is refused when it is sent: a header name or value a response cannot carry, an inline `body` nested deeper than 100 levels, a `delay` above 2 147 483 647 ms (the longest a timer holds). In a tab's copy such a delay is dropped instead.
- `POST /sessions` and `PUT …/scenario` take a `name` next to written-out `configs`; it is what the session list shows as its scenario. Next to a registered `scenario` id or `from` it is refused. A body that is refused changes nothing.
- A tab session is not a mock session: `whoami` and `decide` answer its id like an unknown one.
- The log has no status for an Auto answer either: the session decides it, but the response function runs where the request is.
- A handler may define `respond(request, { params })`, which returns a web `Response`. A stream body is sent chunk by chunk, which is how a streaming or file response is mocked. Only a mock session answers with `respond`: the panel in the browser, a tab session and the `mocking_gui_sync` path use `responseVariants` and `responseVariantsFn`, so a handler with nothing but `respond` goes to the real backend there.

### `installMockingServer` (experimental)

Installs server-side mocking **once** for the process. Nothing is switched per request: every backend request the server sends is answered from the browser request that is being rendered — its mock session when it carries one, the server's copy of its tab's panel state when it names a tab ([Tab sessions](#tab-sessions)), the panel cookie (`mocking_gui_sync`) otherwise. Renders that overlap never see each other's mocks. A request made outside any browser request (build-time render, background work) goes to the real backend.

```typescript
// instrumentation.ts (Next.js App Router) — runs once when the server starts
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV !== 'production') {
    const { contextFromHeaders, installMockingServer } = await import(
      '@kakaocloud/mocking-gui/experimental'
    );
    const { headers } = await import('next/headers');

    await installMockingServer({
      ...mockingConfig,
      // Which browser request is being rendered right now.
      context: async () => contextFromHeaders(await headers()),
    });
  }
}
```

- `context` tells the interceptor which browser request a backend request belongs to. `contextFromHeaders` reads the session id (`x-mogu-session` header, then `mogu_session` cookie), the tab (`x-mogu-tab` header, then `mogu_tab` cookie) and the cookie string from web `Headers` or Node's `req.headers`.
- `context` is read only for a backend request that a handler matches by method and url. A static or ISR page that fetches other urls is not affected by the installation.
- When `context` throws, the request goes to the real backend and the first such failure of the process is logged with `console.warn`, naming the request and the reason.
- A static or ISR page (`export const revalidate = …`) that fetches a url a handler matches still reads `context` while it is regenerated, and Next.js fails that render when `headers()` is called ("Page changed from static to dynamic at runtime"): the page keeps its old HTML. Make such a page dynamic while you mock it.
- On a Node server you run yourself (Express, a custom server), wrap the request handling instead and leave `context` out: `withMockingContext(contextFromHeaders(req.headers), () => handle(req, res))`.
- Swagger sources are read when the server starts. The start waits at most 5 s for them; a document that answers later is taken in when it arrives. A source that failed is read again by a backend request 10 s after the failure, then after twice as long each time, up to 5 minutes, and the failure is logged once per source.
- `msw/node` is loaded with `require()` from the dependencies of the working directory. When that fails it is loaded with `import()` from where this package is installed: Node.js before 22.12 cannot `require()` a CommonJS build that needs an ES-only package, and the one of msw 2.12.10 does. Pass `setupServer` yourself when `msw` is installed somewhere else, or when the code runs where `import()` is not available to it (a test runner that evaluates modules in a `vm` context).
- Calling `installMockingServer` again replaces the handlers and the other options of the running installation. With the same Swagger sources the documents are not read again, and with the same `mocks` array nothing is rebuilt, so the call can be made on every render. Edited handlers are recognised by a new `mocks` array (what a re-evaluated module gives); an array changed in place is not taken in. When calls overlap, the options of the one made last are kept, also when an earlier one finishes later.
- A new `mocks` array is given to the `sessions` store in the same step (`mockServer.update`), so the store never decides from another handler file than the interceptor builds from. It replaces the store's handlers: give `createMockServer` and `installMockingServer` the same list, or a handler only the store had is gone after the next call. A call without `mocks` leaves the store alone. If the two differ anyway and a session decides on a handler or a variant the installation lacks, the request goes to the real backend and the first such case is logged with `console.warn`.
- Outside production the installation keeps its `fetch` in place when the `fetch` from before it is assigned again. Next.js does that on every server-side hot reload in `next dev`, which would otherwise turn server-side mocking off after the first edited file. A wrapper put around `fetch` later is kept. This holds only when the first installation happens at server start (`instrumentation.ts`), before anything wraps `fetch`: an installation made first from a layout sees an already wrapped `fetch` and cannot tell when the original is put back.
- Another MSW server in the same process shares MSW's interceptor with the installation. Install first, and do not close a server that was listening before the installation: closing it removes the installation's listener too, and only a restart brings it back.
- A request the real backend redirects is followed by Node, not sent again through the interceptor, so a redirect to a mocked url is answered by the real backend.
- Node.js only (22.3 or later). Edge runtimes are not supported. An app that loads this package with `require()` needs Node.js 22.12 or later with such an msw (2.12.10 is one): there the package's CommonJS build cannot load msw's.

#### Editing handlers while `next dev` runs

`instrumentation.ts` runs once, when the dev server starts, so a handler file edited afterwards reaches the browser but not the server render. Install again from a module that is evaluated on every render, the root layout:

```tsx
// app/layout.tsx
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV === 'development') {
    // The function instrumentation.ts calls. Imported here, so a production
    // build does not carry the mock modules because of this line.
    const { installMocking } = await import('@/mocks/server');
    await installMocking();
  }
  return (/* … */);
}
```

```typescript
// mocks/server.ts: the store lives on `globalThis`, so it survives the re-evaluation
export const mockServer = (globalThis.__MOCK_SERVER__ ??= createMockServer({ mocks }));
export const installMocking = () =>
  installMockingServer({ mocks, sessions: mockServer /* , context */ });
```

With nothing edited the call returns at once. With an edited file it gives the new handlers to the interceptor and to the `sessions` store together. Sessions and tab copies are kept across an edit. The store takes the edit in with the next page render: a session created through the control API between the edit and that render still sees the handlers from before.

#### Sessions inside the app

Pass a mock server as `sessions` and mount it on a route of the app. Tests and agents then create **sessions** over HTTP, and each session answers both the server rendering and the browser requests of the browser attached to it. One running app can serve many of them in parallel.

```typescript
// mocks/server.ts
import { createMockServer } from '@kakaocloud/mocking-gui/experimental';

// On globalThis: Next.js bundles route handlers and server components separately.
const store = globalThis as unknown as { __mockServer?: ReturnType<typeof createMockServer> };
export const mockServer = (store.__mockServer ??= createMockServer({ mocks: mockingConfig.mocks }));

// instrumentation.ts
await installMockingServer({ ...mockingConfig, sessions: mockServer, context });

// app/mogu/[...path]/route.ts — the control API, served by the app itself
import { mountMockServer } from '@kakaocloud/mocking-gui/experimental';
const route = mountMockServer(mockServer, { basePath: '/mogu' });
export {
  route as GET,
  route as POST,
  route as PUT,
  route as PATCH,
  route as DELETE,
  route as HEAD,
  route as OPTIONS,
};

// MockingConfig passed to MockingGUIBoundary
const mockingConfig = { mocks, experimental: { session: { endpoint: '/mogu' } } };
```

With `experimental.session`, a page that carries a session asks the mounted server how its session answers every request a handler matches (`POST <endpoint>/__mogu/decide` with the method and url) and builds that answer in its worker, so the session is the only place its mock state lives: a change applies to the next request, in the browser and on the server, without a reload. The request itself never leaves the page. A page without a session uses the panel state of its tab, which the server renders from a [tab session](#tab-sessions). `endpoint` is read like the `basePath` of `mountMockServer`: `mogu` and `/mogu/` are `/mogu`, `/` and the empty string are the root.

```typescript
import {
  createSession,
  defineRegistry,
  defineScenario,
} from '@kakaocloud/mocking-gui/experimental';

const session = await createSession(context, {
  origin: 'http://localhost:3000',
  scenario: paymentFailed, // built with defineScenario, or the id of a registered one
});

await page.goto('/checkout'); // server render and browser requests use the session
await session.pick('Pay', 'Success'); // applies from the next request on
await session.pick('Pay', { variant: 'Error', times: 1 });
const { entries } = await session.log(); // what the session answered, server and browser
await session.close();
```

| What                          | How                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attach a browser              | `createSession(context, …)` writes the `mogu_session` cookie (Playwright `addCookies`, WebdriverIO `setCookies`)                                                                                                                                                                                                                                      |
| One session per tab           | `createSession(null, …)`, then send `session.header` yourself, e.g. `page.setExtraHTTPHeaders`                                                                                                                                                                                                                                                        |
| No browser automation library | Call the control API directly: `POST /mogu/__mogu/sessions`, `POST …/sessions/:id/picks`, `GET …/log`                                                                                                                                                                                                                                                 |
| Unknown or deleted session    | A request one of `mocks` matches is answered with `404 unknown_session`, not by the real backend, so a stale id cannot pass a test by accident. In the browser too, also in a page loaded after the session was deleted: its panel says so and stays locked until the cookie or header is removed and the page reloaded (the page asks once per load) |

The mounted route answers browser calls from the app's own origin only. A page on another origin (another website open in the same browser, or another port of the same machine) gets `403 cross_origin`; callers that send neither `Origin` nor `Sec-Fetch-Site`, such as a test runner or server code, are not affected. Behind proxies the origin is compared with `Host` and with every host in `X-Forwarded-Host`. The routes also answer with a trailing slash, for an app that redirects every path to that form (`trailingSlash: true`).

A proxy in front of the app that rewrites `Host` has to pass the original one in `X-Forwarded-Host` (nginx: `proxy_set_header X-Forwarded-Host $host;`). Without it the route takes the app's own pages for another origin. A page asks `whoami` with a POST, which carries `Origin`, so it finds that out when it loads: it logs a warning and stays on the `mocking_gui_sync` cookie instead of starting a tab session the server would never get. A page inside a mock session stays in it, and its mocked requests show the `403 cross_origin`.

A page waits up to 3 seconds for `whoami`. Without an answer it runs without a session, as if `experimental.session` were not set, and logs a warning.

Inside a session the panel shows the session id and locks the API, Swagger and Scenario tabs, selects included: the page's responses come from the session, so the tab's own handler state is not in use.

Limits: sessions are kept in the memory of one server process; the panel of a page inside a session does not show the session's state yet; keep the route and the interceptor out of production builds, since anyone who can reach the route can change what the app receives.

#### Tab sessions

With the setup above, a page that is not inside a session keeps a copy of its panel state on the mounted server, named by the tab's id, and the server renders each browser request with the state of the tab it comes from. Two windows side by side and a tab in the background get their own state, and the state is not limited by the cookie budget. The tab keeps the original state; the server's copy only follows it, so the page's own requests are still answered in the browser.

| What                     | How                                                                                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The tab sends its state  | `POST <endpoint>/__mogu/tabs/<tab id>` with `{ revision, configs }`, as a beacon, when the page loads, when the window gets focus, when the tab is shown again and on every change. Before a Next.js request it is sent again first when the last send is older than 5 s |
| A reload names the tab   | `mogu_tab=<tab id>.<revision>` cookie, written when the page loads, when the window gets focus, when the tab is shown again and on every change                                                                                                                          |
| Next.js requests name it | The worker adds `x-mogu-tab` to the app's own requests with `RSC: 1` or `Next-Action` (page transitions, `router.refresh()`, server actions)                                                                                                                             |
| Order on the server      | Mock session, then tab, then `mocking_gui_sync`, then the handlers' defaults                                                                                                                                                                                             |
| Copy behind the request  | The first backend request of that tab and revision waits up to 300 ms for the revision the request names; then it and the following ones are answered from the copy the server has, and a warning is logged once per process                                             |
| Unknown tab              | Rendered with the handlers' defaults, not an error: the tab sends its state again when it loads, gets focus or is shown, and before a Next.js request once 5 s have passed                                                                                               |
| Tab session nobody uses  | Dropped after 30 minutes without a write or a read                                                                                                                                                                                                                       |

`GET <endpoint>/__mogu/sessions` lists tab sessions with `kind: 'tab'` and their `revision`. A tab session can be read and deleted, not changed with picks or scenarios (`409 tab_session`); create a session with `{ from: '<tab id>' }` to start from a tab's state and change that.

Limits:

- The first render after the server restarts or the tab session expired uses the defaults. A tab that only navigates inside the page gets its state back with the first Next.js request sent more than 5 s after its last send.
- A page transition the server redirects (a middleware redirect) is sent without `x-mogu-tab` and named by the cookie, so in a background tab that one render uses the state of the tab the user saw last. A response built by the worker is never `redirected`, and Next.js needs that flag to move the address.
- In a browser that cannot hand a response stream to its service worker (WebKit 26.0; Chromium 161, Firefox 162 and WebKit 27.2 can), the worker does not add `x-mogu-tab`: msw would hold such a response until it ends, so a streamed page would arrive in one piece. Those requests are named by the cookie, so a background tab is rendered with the state of the tab the user saw last.
- If the page's own code clears `sessionStorage`, the tab keeps its id and revision, and the server's copy keeps following the panel. The id is not stored again, so a reload after that usually starts a new tab session.
- With the tab session on, the app's Next.js requests appear in the MSW console as answered by a handler (`[MSW] GET …?_rsc=…`), because the worker sends them again with the header. Start the worker with `quiet: true` to hide them.
- With the tab session on, the worker's `onUnhandledRequest` still sees every request no handler matches. The page's own calls to `<endpoint>/__mogu/…` are let through and not reported.
- Cookies are shared by every port of a host. Two apps on `localhost` that both use the library take turns with `mogu_tab` and `mocking_gui_sync`: each rewrites its own cookie on its next load, focus, show or change. A `mogu_session` cookie set for one of them reaches the other too, which does not know that session: its pages get `unknown_session` and a locked panel that says so.
- The first document request of a new tab, a restored session or a reopened tab carries the id of the tab the user saw last, so that first render uses that tab's state.
- A reload clicked in an inactive window may reach the server before the window's focus rewrote the cookie.
- Code that changes the panel state and calls `location.reload()` in the same task can render the previous state in Chromium. A reload the user starts after a change is not affected.
- A state larger than the beacon quota (64 KiB) is sent with `fetch`, which a reload right after the change can cancel.
- A page that is not in tab session mode (no `endpoint`, or the mock server did not answer `whoami` in 3 s or refused the page's origin) removes the `mogu_tab` cookie when it finds that out, so its server renders follow `mocking_gui_sync` again. A page that leaves tab session mode while it is open (the option is taken away) writes `mocking_gui_sync` at once. If another tab of the same app keeps a tab session, that tab writes `mogu_tab` again on its next focus, and a reload of the first page is then rendered from that tab's copy.
- A delay the server cannot use (a negative number, a non-number) is dropped from the tab's copy; the rest of the state is kept.
- A request the app's own code sends with `redirect: 'manual'` is not tagged, even with a Next.js header: its answer (an `opaqueredirect`) cannot be rebuilt by the worker. It is named by the cookie.
- Only the Next.js request headers above are tagged. With other frameworks, requests in the page are named by the cookie, which follows the tab that last loaded, got focus or changed.

## Types

### `HandlerConfigOption`

The core interface defining the state of each API handler.

```typescript
interface HandlerConfigOption {
  name: string;
  description?: string;
  url: string;
  method: 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options';

  /**
   * (Manual Mode) List of statically defined response variants
   */
  responseVariants?: HandlerResponseVariant[];

  /**
   * (Auto Mode) Function to dynamically generate a response based on request info (params, request, etc.)
   */
  responseVariantsFn?: (
    info: HttpResolverInfo,
  ) => HandlerResponseVariant | Promise<HandlerResponseVariant>;

  /** Default delay time (ms) */
  delay?: number;
}
```

### `HandlerResponseVariant`

```typescript
interface HandlerResponseVariant {
  name: string;
  status: number;
  headers?: HeadersInit;
  body?: JsonBodyType; // JSON response body
  rawBody?: RawBody; // text, html, binary, etc.
}
```
