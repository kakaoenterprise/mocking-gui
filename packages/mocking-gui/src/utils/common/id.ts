/** Lowercase RFC 4122 version 4 UUID, the only shape `createId` returns. */
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const isUuidV4 = (value: unknown): value is string =>
  typeof value === 'string' && UUID_V4_PATTERN.test(value);

const fillRandomBytes = (bytes: Uint8Array): void => {
  const cryptoApi: Crypto | undefined = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
    return;
  }
  // Identification only: nothing relies on these ids being unguessable.
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
};

/**
 * Returns a lowercase UUID v4.
 *
 * `crypto.randomUUID` exists only in secure contexts, so a dev server reached
 * over a LAN address (`http://192.168.x.x`) does not have it. This falls back
 * to assembling a v4 from `crypto.getRandomValues` (available in every
 * context), then from `Math.random`.
 */
export const createId = (): string => {
  const cryptoApi: Crypto | undefined = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);
  fillRandomBytes(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant

  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
