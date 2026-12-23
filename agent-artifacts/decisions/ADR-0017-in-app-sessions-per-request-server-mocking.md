---
version: 1.1.0
name: 'ADR-0017: In-app mock sessions and per-request server mocking (experimental)'
type: adr
status: proposed
run_id: 2026-11-30-agent-test-automation
description: 'Install server-side mocking once and decide per request; mount the mock server inside the app; let a session answer both server rendering and browser requests so the mock state lives in one place'
---

# ADR-0017: In-app mock sessions and per-request server mocking (experimental)

**Status**: Proposed
**Date**: 2026-12-10
**Deciders**: Project Owner (session cookie name, tab ID as session ID, single source of state: decided 2026-12-10)
**Affected Stakeholders**: Library users who run parallel E2E tests or AI agents against one app; users of `setupMockingServer`
**Links**: ADR-0001 · ADR-0007 · ADR-0014 · ADR-0015 · ADR-0016 · `agent-artifacts/workstreams/2026-11-30-agent-test-automation/`

---

## Context

### Background (Why?)

Three measured problems remained after ADR-0014 (per-tab handler state) and ADR-0016 (standalone mock server).

1. **`setupMockingServer` is switched per request.** It replaces the handlers of one process-wide server, and the documented usage calls `listen()` and `close()` around each render. With a 20 ms wait between setup and fetch, 200 concurrent renders with two different cookies produced 0–1 correct renders; 198–199 were answered by the real backend because one render's `close()` stopped interception for the others (Next.js 16.3.5, three runs).
2. **The standalone server splits the paths.** An agent that uses it runs a different implementation from the one a person sees through the panel, the app has to point its API base URL at another host, and there is no passthrough to the real backend.
3. **The browser and the server hold separate copies of the state.** A change made from outside the browser has to be written to both, and the browser copy needs a completion signal before the next action.

### Technical Evaluation Criteria

- Overlapping renders with different states stay apart: **Critical**
- A change made from outside the browser applies to the next request, browser and server alike, with no second copy to update: **Critical**
- The panel path of a person is unchanged when no session is attached: High
- No new stable API surface (ADR-0007): High
- No app configuration change (API base URL): Medium

---

## Decision

### Final Choice (What?)

1. **`installMockingServer`** installs one catch-all handler for the life of the process. For each backend request it resolves the browser request being rendered (`context`, or the `AsyncLocalStorage` set by `withMockingContext`) and answers from that request's session, or from its `mocking_gui_sync` cookie when it has none. Outside a browser request it lets the request through.
2. **`mountMockServer`** turns the session store (`createMockServer`) into a fetch-style route handler, so the app serves the control API on its own origin. The store answers no mock request itself: the standalone mode of ADR-0016 (`listen()`, `/s/<id>` url prefix, `defaultScenario`, `501` for unmocked requests, CORS, `baseUrl`) was removed on 2026-12-21, see item 10.
3. **The session decides; the side that holds the request builds the answer.** `MockServer.decide({ method, url }, sessionId)` returns a plain-JSON `MockDecision` — `answer` (handler key, params, variant / auto / inline response / fail, delay), `passthrough` or `unknownSession` — and records it in the session log. It never reads the request. The interceptor and the page build the response from that decision with their own handlers and MSW's converters (`answerFromDecision`), so a request that is let through keeps its body and `fail` is MSW's network error on both sides. A handler matches by its whole url, host included, with MSW's `matchRequestUrl` — the same rule MSW applies when the answer is built — and of two handlers with the same method and url the one the engine keeps (ADR-0011: the later one, a different name for a path parameter included) answers on both sides. (Changed 2026-12-23: this item said "the first", but the interceptor and the page build answers from the engine's deduplicated list, which keeps the later one, so a session decided for a handler that list did not hold and the request went to the real backend while the log said a mock answered. The store now removes duplicates by the engine's rule.) An unknown session yields `404 unknown_session` rather than a passthrough.
4. **The session is the single source of mock state** (owner decision). A page inside a session does not answer from its own store: for every request a handler matches, the worker posts `{ method, url }` to `<endpoint>/__mogu/decide` and builds the decided answer itself. Only the decision crosses HTTP, never a request or a response. No browser copy of the state exists, so no completion signal is needed. (Added 2026-12-23) The page learns its session from `<endpoint>/__mogu/whoami`, asked with a POST so that the request carries `Origin` and item 7 applies to it as to a write; a page whose origin is refused stays on the sync cookie with a warning instead of starting a tab session the server never gets. An id the server does not know keeps the page in session mode, so its requests get `unknown_session` as the server render's do (Open Question 6); until that day the page dropped such an id and its requests went to the real backend. The panel of such a page says that the server does not know the session and how to leave it (remove the cookie or header, reload). `endpoint: ''`, which used to count as no option, now means a mock server mounted at the root, as it does for `mountMockServer`.
5. **Names** (owner decision): cookie `mogu_session`, header `x-mogu-session`.
6. **`createSession`** is the client for test runners and agents: create, attach the cookie, `apply`, `pick`, `log`, `waitFor`, `close`.
7. **The mounted route answers its own origin only.** The standalone server (ADR-0016) reflects any `Origin` with credentials because it is called from the app on another origin; mounted inside the app that allowance is not needed and would let any website open in the developer's browser change responses or read the request log. `mountMockServer` rejects a browser call whose `Origin` is not the app's (compared with the request URL, `Host` and `X-Forwarded-Host`) with `403 cross_origin`. Calls without `Origin` pass, unless `Sec-Fetch-Site` says `cross-site` or `same-site` (a browser GET from another site or port; added 2026-12-23).
8. **Inside a session the panel is locked.** It names the session and disables the API, Swagger and Scenario tabs, since the tab's own state answers nothing there. (Added 2026-12-23) A select is disabled by itself too: its list opens on `pointerdown`, which a disabled `fieldset` does not stop, and is drawn outside that fieldset.
9. Everything ships from `./experimental`. Node-only parts load `node:async_hooks` through `process.getBuiltinModule` and `msw/node` through `createRequire` from the working directory, so the entry still has no Node import in its module graph.

10. **One path, one matching rule, a short pick** (2026-12-21, owner decision after the PR #50 review). The standalone mode is removed: it is the only reason the store matched by path alone, and that rule disagreed with MSW's on four reproduced cases (two hosts sharing a path, a host wildcard, a `baseUrl` path boundary, a pick spent on a decision the caller could not build). A pick has exactly one answer, with optional `delay` and `times`; `after` and delay-only picks are removed, so the newest pick with `times` left answers and `times` is spent only when that pick answers. A request passed through is logged with `source: 'passthrough'` and no status. Rationale and the before/after table: `agent-artifacts/workstreams/2026-11-19-standalone-mock-server/executions/2026-12-21-in-app-only-simplification.md`.

### Alternatives Considered

| Option                                               | Why not                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Keep `setupMockingServer`, fix only the docs         | Removes the `close()` failure but not the shared handler set; overlapping renders with different states still collide     |
| Standalone server only (ADR-0016)                    | Splits the human and agent paths; needs an API base URL change; no passthrough                                            |
| Copy the session state into the browser store        | Two copies to keep in step; needs a version handshake before each next action (prototyped: works, 5.7–6.5 ms median)      |
| Session state in files                               | Needed only for several server processes; deferred until that environment is a target                                     |
| `AsyncLocalStorage` entered inside a React component | Did not reach child server components (0/200); the request scope has to wrap the whole request or come from the framework |

---

## Consequences

- Positive: 200/200 concurrent renders correct for cookie state and for sessions; 6 browser contexts × 20 changes in parallel, 120/120 next requests and 24/24 reloads correct, with no browser-side step (Next.js 16.3.5 dev and start).
- Positive: a person without a session is unaffected; the tab's panel state and the sync cookie work as in ADR-0014.
- Negative: every mocked browser request of a page inside a session makes one same-origin round trip to the app.
- Negative: the panel of a page inside a session does not show the session's state; it shows the tab's own state, locked, with a notice.
- Negative: the origin check does not stop DNS rebinding (an attacker's host name resolving to the developer's machine matches its own `Host`).
- Negative: sessions live in one process's memory and are lost on restart.
- Negative: `msw/node` must be resolvable from the working directory, or passed in.
- Negative (found 2026-12-23, Node.js 22.3 and 22.11 with msw 2.12.10): `require('msw/node')` fails there with `ERR_REQUIRE_ESM`, because msw's CommonJS build requires the ES-only `until-async` 3 and `require()` of an ES module needs Node.js 22.12. The installation now falls back to `import()`, made through `new Function` so that no bundler resolves it for the browser bundles that load this entry, and built only when the fallback runs (the module is evaluated in browsers too, where a content security policy may forbid it). The fallback resolves from the package's own location, and is not available where modules are evaluated in a `vm` context without an import callback (seen in vitest 1.6.1): pass `setupServer` there. An app that loads the package's CommonJS build on such a Node.js cannot load msw at all, with or without this.
- Negative (found 2026-12-23, `next dev`): installing once does not survive a dev server by itself. Next.js 16.3.5 assigns the `fetch` it saw at start on every server-side hot reload (`resetFetch`, `dist/server/lib/router-server.js`), which removed MSW's patch: after the first edited server file every server render went to the real backend while the page's worker went on mocking (the old `setupMockingServer` listens per request, so it was not affected). Outside production the installation now keeps its `fetch` when that original is assigned again, through an accessor on `globalThis.fetch`; a wrapper assigned later is kept. Measured on the example app in `next dev`: before, a session's render answered `REAL_BACKEND` after one page file edit; after, it kept answering from the mock.
- Negative (same day): `instrumentation.ts` is not run again when a handler file changes, so the server render kept the handlers of the server start. Calling `installMockingServer` again takes new handlers in without reading the Swagger documents again, and `MockServer.update` replaces the store's handlers while keeping its sessions; the app calls both from a module that is evaluated per render (the root layout, in development only). This is one more line of setup, the price of not installing per request.
- Negative (2026-12-23, review of the above): a store whose handlers are replaced can hold picks that name a variant the edited handler no longer has. Such a pick used to be logged and spent as answered while the request went to the real backend; it now lets the request through, logged as `passthrough`, and keeps its `times`. To keep the store and the interceptor on the same handler file, `installMockingServer` gives a new `mocks` array to its `sessions` store in the same step (it replaces the store's handlers, so both are to be given the same list), and the app no longer calls `MockServer.update` itself; the store therefore takes an edit in with the next render that installs again, not when a route module is evaluated.
- Negative: the `fetch` accessor only recognises the `fetch` it saw when it was installed. An installation made first after something wrapped `fetch` (not at server start) is still removed by the reset.
- Negative: another MSW server that was listening before the installation removes the installation's listener when it closes (MSW's interceptor is shared per process); only a restart brings it back. Documented as a limit.
- Negative: an app without its own server (a statically hosted SPA) cannot use sessions; a dev-server plugin is Open Question 5.
- Negative: a static or ISR render that fetches a url a handler matches reads the request context, and Next.js fails that render when the context comes from `headers()`. The interceptor reads the context only for requests a handler matches, so pages that fetch other urls regenerate as before (Next.js 16.3.5 `next start`: an ISR page with `revalidate = 2` stopped regenerating with any fetch before this check, and regenerates after it when its url has no handler).

### Policy note (ADR-0007)

`MockingConfig.experimental.session` adds an optional field to a type exported from stable entries. It is tagged `@experimental` and documented as outside semver, but ADR-0007 words the rule in terms of exports from `./experimental`. Whether a tagged config field is acceptable, or the option has to move behind an experimental-only wrapper, is to be settled in the review of this ADR.

---

## Open Questions

1. **Tab ID as session ID** (owner decision: yes; supersedes the "identification only" part of ADR-0015). Not implemented here: a person's tab creating its own session, the cookie carrying the ID instead of the state on tab return, accepting externally assigned IDs, copying the session when a tab is duplicated. Design: ADR-0018 (proposed).
2. **Panel and session**: showing a session's state in the panel, and writing panel changes to the session. Needs a control call that changes one handler without dropping the rules. Writing panel changes to a tab's own session: ADR-0018 (proposed).
3. **Session ID format**: tabs generate UUID v4, the server 12 hex characters.
4. **Saved scenarios created in the panel**: same retention as imported ones (tab lifetime) or not.
5. **Other frameworks and tools**: Next.js Pages Router, Vite dev-server plugin, drivers that cannot set a cookie before the first request.
6. **Session cleanup**: no expiry yet. A browser keeps the cookie of a deleted session and gets `unknown_session` until it is cleared. Tab sessions expire after a period without use: ADR-0018 (proposed).
7. **Handler edits during development**: the interceptor and the mock server hold the handler list they were installed with.
8. **Production guard**: nothing in the library refuses to install or mount in a production build.
9. **Static renders of mocked urls**: telling a static or ISR render from a request render needs a framework signal. Next.js keeps it in an internal store (`work-unit-async-storage`); no public API for it was found. Until then a page that fetches a mocked url has to be dynamic while it is mocked.
