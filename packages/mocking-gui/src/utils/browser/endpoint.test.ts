// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { endpointBase } from './endpoint';

/**
 * `experimental.session.endpoint` as the page's requests use it: read like the
 * `basePath` of `mountMockServer`, so the page asks the path the server serves.
 */
describe('endpointBase', () => {
  it.each([
    ['/mogu', '/mogu'],
    ['/mogu/', '/mogu'],
    ['/mogu//', '/mogu'],
    ['mogu', '/mogu'],
    ['//mogu', '/mogu'],
    ['mogu/sub/', '/mogu/sub'],
    ['/', ''],
    ['', ''],
  ])('reads %j as the path %j', (endpoint, base) => {
    expect(endpointBase(endpoint)).toBe(base);
  });

  it.each([
    ['http://app.test/mogu/', 'http://app.test/mogu'],
    ['HTTPS://App.test/mogu', 'HTTPS://App.test/mogu'],
    ['http://app.test/', 'http://app.test'],
  ])('keeps the origin of the absolute url %j', (endpoint, base) => {
    expect(endpointBase(endpoint)).toBe(base);
  });
});
