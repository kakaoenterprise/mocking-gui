/**
 * `experimental.session.endpoint` as the page's requests use it, read the way
 * `mountMockServer` reads its `basePath`: `mogu` and `/mogu/` are `/mogu`, `/`
 * and the empty string are the root (`''`). An absolute URL keeps its origin.
 * Without the leading slash a page at `/shop/items/1` would ask
 * `/shop/items/mogu/...`, find nothing and run without a session, silently.
 */
export const endpointBase = (endpoint: string): string => {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(endpoint)) return endpoint.replace(/\/+$/, '');
  const path = endpoint.replace(/^\/+|\/+$/g, '');
  return path ? `/${path}` : '';
};
