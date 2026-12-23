import { errorJson } from './http';

import type { MockServer } from './types';

export interface MountOptions {
  /**
   * Path the mock server is mounted at inside the app (e.g. `/mogu`), or `/` for
   * the root. The control API is then served at `<basePath>/__mogu/...`.
   */
  basePath: string;
}

const forbidden = (): Response =>
  errorJson(403, 'cross_origin', 'Only pages of the app itself may call its mock server.');

const hostOf = (origin: string): string | null => {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
};

/**
 * Whether a browser request comes from somewhere other than the app itself.
 * Only the app's own pages may call the route: it lives on a developer's
 * machine, and any website open in the same browser could otherwise change
 * responses or read the request log. Requests without `Origin` (server code,
 * test runners, same-origin GETs) pass. The origin is compared with the hosts
 * the request was addressed to, so an app behind a dev proxy is still its own origin.
 */
const isCrossOrigin = (request: Request, url: URL): boolean => {
  const origin = request.headers.get('origin');
  if (origin === null) {
    // A browser leaves `Origin` out of a plain GET, but says where it came from:
    // `same-site` is another port or subdomain of the app's host.
    const site = request.headers.get('sec-fetch-site');
    return site === 'cross-site' || site === 'same-site';
  }
  if (origin === url.origin) return false;

  const host = hostOf(origin);
  if (host === null) return true;
  // A chain of proxies lists every host it passed: `app.dev, internal:3000`.
  const forwarded = (request.headers.get('x-forwarded-host') ?? '')
    .split(',')
    .map(value => value.trim());
  return host !== request.headers.get('host') && !forwarded.includes(host);
};

/** `/mogu/` and `mogu` become `/mogu`; `/` and the empty string become `''` (mounted at the root). */
const normalizeBasePath = (basePath: string): string => {
  const trimmed = basePath.replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
};

/**
 * Turns a mock server into a fetch-style route handler that can be exported from
 * a framework route (a Next.js route handler, a Remix resource route, a Hono
 * handler, ...). The app then serves the control API itself, on its own origin,
 * and no second server has to run.
 */
export const mountMockServer = (
  server: Pick<MockServer, 'handle'>,
  { basePath }: MountOptions,
): ((request: Request) => Promise<Response>) => {
  const base = normalizeBasePath(basePath);

  return async request => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) {
      return errorJson(404, 'not_found', `The mock server is mounted at ${base || '/'}.`);
    }

    if (isCrossOrigin(request, url)) return forbidden();

    url.pathname = url.pathname.slice(base.length) || '/';
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const body = hasBody ? await request.arrayBuffer() : null;

    return server.handle(
      new Request(url, {
        method: request.method,
        headers: request.headers,
        body: body && body.byteLength > 0 ? body : null,
      }),
    );
  };
};
