# Troubleshooting

Something is not being mocked, and the panel says it should be. These are the
causes we have actually seen, in the order they are worth checking.

## Handler is enabled but mock is not applied

### Symptom

You enabled a handler and selected a response variant in the GUI panel, but requests are still being forwarded to the real server.

### Cause & Solution

**1. URL pattern does not match the actual request**

The handler's `url` must exactly match the actual request URL. Check whether the base URL is included.

```typescript
// Actual request: https://api.example.com/users/123
// ✗ Does not match
{ url: '/users/:id', method: 'get' }

// ✓ Matches
{ url: 'https://api.example.com/users/:id', method: 'get' }
```

---

## Handler is registered but does not appear in the panel

### Symptom

Requests are being mocked (you can see mocked responses in the Network tab), but the handler is missing from the API tab of the panel, cannot be toggled, and is not part of any scenario. This is common right after migrating from a plain MSW setup, especially when the migration was done by an AI agent.

### Cause & Solution

**1. The handler was put in `onDemandHandlers` instead of `mocks`**

`onDemandHandlers` is passed straight to MSW and never enters Mocking GUI's handler store, so by design it is **never shown in the panel**. It exists only for MSW features Mocking GUI does not provide (`graphql.*`, `ws.*`).

```typescript
// ✗ http.* handlers here are mocked but invisible and uncontrollable
onDemandHandlers: [http.get('/api/user', () => HttpResponse.json({ id: 1 }))],

// ✓ Convert to HandlerConfigOption and register in mocks
mocks: [
  {
    name: 'Get User',
    url: '/api/user',
    method: 'get',
    responseVariants: [{ name: 'Success', status: 200, body: { id: 1 } }],
  },
],
```

Every `http.*` handler should be converted to `HandlerConfigOption` and moved to `mocks`. See [Escape Hatch: `onDemandHandlers`](./usage/handler-guide#escape-hatch-ondemandhandlers) for the full migration rule.

**2. The same endpoint is registered in both `mocks` and `onDemandHandlers`**

The `mocks` entry always takes priority. Mocking GUI registers `mocks` before `onDemandHandlers`, and MSW stops at the first handler that returns a response. When the `mocks` entry is turned off in the panel it returns `passthrough()` — which MSW also counts as a response — so the request goes to the real server and the `onDemandHandlers` copy never runs.

Remove the duplicate from `onDemandHandlers`; keep each endpoint in exactly one place.

**3. Expecting `onDemandHandlers` to work on the server**

`setupMockingServer` only applies `mocks` and `swagger`. Handlers in `onDemandHandlers` are registered in the browser Service Worker only.

---

## Swagger source is added but fails to load

### Symptom

The source status in the Swagger tab stays as pending or shows an error.

### Cause & Solution

**1. CORS error**

If the `configUrl` server does not allow CORS, the browser will fail to fetch it. Check the response headers in the browser's Network tab.

**2. `configUrl` does not return a valid OpenAPI JSON**

The `configUrl` must be the direct URL to the OpenAPI spec JSON, not the Swagger UI page URL.

```typescript
// ✗ Swagger UI page URL
{
  configUrl: 'https://api.example.com/swagger-ui';
}

// ✓ OpenAPI JSON URL
{
  configUrl: 'https://api.example.com/v3/api-docs';
}
```

---

## Service Worker fails to install in a local HTTPS environment

### Symptom

The Service Worker is not installed and Mocking GUI does not work when running the local dev server over HTTPS.

### Cause & Solution

If your local HTTPS setup has an untrusted or self-signed certificate, the browser will block the Service Worker from being registered. Resolve the certificate issue first, then retry.

**Common fixes:**

- Use a tool like [mkcert](https://github.com/FiloSottile/mkcert) to generate a locally-trusted certificate and add it to your system's trust store.
- If using a self-signed certificate, manually trust it in your browser before accessing the dev server.
- Alternatively, run the dev server over HTTP during local development if HTTPS is not strictly required.

> **Note:** Service Workers require either `localhost` or a secure HTTPS origin with a valid certificate. An untrusted certificate is treated the same as an insecure origin.

---

## Colon action endpoints (`/resource/:id:action`) merge into one handler, or every request returns 500

### Symptom

- Handlers such as `…/subscriptions/:id:cancel` and `…/subscriptions/:id:accept-pending` show up as a single entry in the panel, and the missing actions cannot be mocked.
- Or, after registering a URL like `…/:id:cancel`, **every** request (including static assets) fails with a 500 and the console shows `Must have text between two parameters`.

### Cause & Solution

MSW's router (path-to-regexp) only accepts a literal colon when it is escaped as `\:`. Versions up to 1.0.6 passed the URL through unchanged, so an unescaped `:action` threw at match time, while an escaped `\:action` was mangled by the handler-key normalization and merged with sibling actions.

Since the fix for [#44](https://github.com/kakaoenterprise/mocking-gui/issues/44), write the colon as-is — `…/subscriptions/:subscription_id:cancel` — and Mocking GUI escapes it for MSW when the handler is registered. See [URL format](./usage/handler-guide#url-format). If you had worked around the bug with a trailing `/(cancel)?` group, you can remove it.

---

## Every request fails with `431 Request Header Fields Too Large`

### Symptom

The dev server (Next.js, Vite SSR, …) answers every request — the page, static chunks, and the panel itself — with `431 Request Header Fields Too Large`, so nothing loads. DevTools → Application → Cookies shows `mocking_gui_sync` together with several `mocking_gui_sync_0`, `_1`, … cookies.

### Cause & Solution

Versions up to 1.0.7 could leave stale `mocking_gui_sync*` cookies behind when handlers were toggled, and with a large handler set the request header could exceed Node's default limit (16 KB). Later versions remove their previous cookies on every write and keep the single sync cookie under 4 KB, so this cannot recur once the page has loaded with an upgraded library.

**1. Clear the cookies once**

Because the panel cannot load while the server rejects every request, delete the `mocking_gui_sync*` cookies by hand (DevTools → Application → Cookies → right-click → Delete), then reload. The upgraded library rewrites a single compact cookie on the next change.

**2. Do not rely on raising the Node limit**

```bash
NODE_OPTIONS=--max-http-header-size=65536 next dev
```

This hides the symptom but keeps sending stale state to the server and does not help behind a reverse proxy (nginx rejects headers over 8 KB by default). Upgrade the library instead.

---

## A new tab starts with mocks off, or saved scenarios are gone

### Symptom

Handlers you enabled are off in a newly opened tab, or scenarios saved in the panel are missing after the tab was closed.

### Cause & Solution

The panel keeps handler settings and saved scenarios per browser tab (`sessionStorage`). A reload keeps them, but a new tab starts from the defaults, and closing a tab discards what was saved in it. Each tab can be set up differently without affecting the others.

- To start every tab from a known setup, add the scenario's share code to `scenarios` in `MockingConfig`, then click **Apply** on it in the new tab.
- To keep a scenario you saved in the panel, export it before closing the tab, or copy its share code into `config.scenarios`.
- Duplicating a tab copies its current setup into the new tab.

After upgrading from 1.0.x, the first tab that loads takes over the setup the previous version stored; tabs opened after that start from the defaults.

**Before upgrading from 1.0.x**, export the scenarios you saved in the panel (or add their share codes to `config.scenarios`). The saved list moves into that first tab together with the rest of the setup and is gone when the tab closes. Scenarios declared in code — `config.scenarios`, `defineScenario` — are not affected: they are read again on every load.

---

## Server render shows another tab's handler state

### Symptom

With `setupMockingServer` (Next.js, Vite SSR, …), the server-rendered part of a page shows responses that do not match the panel of that tab after a reload — typically the defaults, or the setup of another tab.

Only data the browser fetches follows the tab's panel again once the client code has loaded. What the server rendered is not fetched again: Server Component output and server-fetched props keep the values from that render until the next navigation or reload, so one page can show real responses in its server-rendered parts and mock responses in its client-fetched parts.

### Cause & Solution

The server reads the panel state from the `mocking_gui_sync` cookie, and a cookie is shared by every tab of the site. It holds the state of **the tab that last wrote it**. A tab writes it when it loads, whenever its handlers change, and each time it becomes the visible tab again.

Switching back to a tab therefore restores that tab's state in the cookie, and reloading the tab you are looking at renders with its own setup. The mismatch remains when the cookie was written by another tab while this one stayed visible — two windows side by side, for example: set a handler to `Error` in window A, load window B next to it (it starts from the defaults and writes them), then reload window A without switching away from it — its server render uses B's defaults.

- Reload the tab once more, or change any handler in it: the cookie then holds that tab's state again.
- Work with server rendering in one tab at a time.
- If the project does not render on the server, pass `ssrSync: false` and the cookie is not used at all.
- With `installMockingServer` (experimental), mount a mock server and set `experimental.session.endpoint`: each tab then keeps its own state on the server and is rendered with it, also with two windows side by side and for a tab in the background. See [Tab sessions](./usage/api-guide#tab-sessions).

---

## Still having issues?

If the above solutions didn't help, feel free to reach out through the following channels.

- **Issues**: [GitHub Issues](https://github.com/kakaoenterprise/mocking-gui/issues) — Bug reports and feature requests
- **Discussions**: [GitHub Discussions](https://github.com/kakaoenterprise/mocking-gui/discussions) — Usage questions and general feedback
