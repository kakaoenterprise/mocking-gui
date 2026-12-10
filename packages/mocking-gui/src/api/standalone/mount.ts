import type { MockServer } from './types';

export interface MountOptions {
  /**
   * Path the mock server is mounted at inside the app (e.g. `/mogu`). The control
   * API is then served at `<basePath>/__mogu/...` and the session path prefix at
   * `<basePath>/s/<id>/...`.
   */
  basePath: string;
  /**
   * Other origins allowed to call the mounted server from a browser (e.g. an
   * app served on another port). By default only the app's own origin may: the
   * route lives on a developer's machine, and any website open in the same
   * browser could otherwise change responses or read the request log.
   */
  allowedOrigins?: readonly string[];
}

const forbidden = (): Response =>
  new Response(JSON.stringify({ error: 'cross_origin' }), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });

const hostOf = (origin: string): string | null => {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
};

/**
 * Whether a browser request comes from somewhere other than the app itself.
 * Requests without `Origin` (server code, test runners, same-origin GETs) pass.
 * The origin is compared with the hosts the request was addressed to, so an app
 * behind a dev proxy is still its own origin.
 */
const isCrossOrigin = (request: Request, url: URL, allowed: readonly string[]): boolean => {
  const origin = request.headers.get('origin');
  if (origin === null) return request.headers.get('sec-fetch-site') === 'cross-site';
  if (origin === url.origin || allowed.includes(origin)) return false;

  const host = hostOf(origin);
  if (host === null) return true;
  return host !== request.headers.get('host') && host !== request.headers.get('x-forwarded-host');
};

const normalizeBasePath = (basePath: string): string => {
  const trimmed = basePath.replace(/\/+$/, '');
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
};

/**
 * Turns a mock server into a fetch-style route handler that can be exported from
 * a framework route (a Next.js route handler, a Remix resource route, a Hono
 * handler, ...). The app then serves the control API itself, on its own origin,
 * and no second server has to run.
 */
export const mountMockServer = (
  server: Pick<MockServer, 'handle'>,
  { basePath, allowedOrigins = [] }: MountOptions,
): ((request: Request) => Promise<Response>) => {
  const base = normalizeBasePath(basePath);

  return async request => {
    const url = new URL(request.url);
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) {
      return new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (isCrossOrigin(request, url, allowedOrigins)) return forbidden();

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
