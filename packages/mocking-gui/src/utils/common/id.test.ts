import { afterEach, describe, expect, it, vi } from 'vitest';

import { createId, isUuidV4 } from './id';

/**
 * createId tests
 * Validates: a lowercase UUID v4 comes back whether or not the context offers
 * `crypto.randomUUID` (secure contexts only) or `crypto` at all (AC16)
 */

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createId', () => {
  it('uses crypto.randomUUID when the context provides it', () => {
    const randomUUID = vi.spyOn(globalThis.crypto, 'randomUUID');

    const id = createId();

    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(id).toMatch(UUID_V4);
  });

  it('assembles a v4 from getRandomValues without randomUUID, as on a LAN http address (AC16)', () => {
    const getRandomValues = vi.fn(<T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) array.fill(0xff);
      return array;
    });
    vi.stubGlobal('crypto', { getRandomValues });

    const id = createId();

    expect(getRandomValues).toHaveBeenCalledTimes(1);
    // Every random bit set: only the version and variant bits are forced.
    expect(id).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(id).toMatch(UUID_V4);
  });

  it('falls back to Math.random when crypto is missing entirely (AC16)', () => {
    vi.stubGlobal('crypto', undefined);
    vi.spyOn(Math, 'random').mockReturnValue(0);

    expect(createId()).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('returns distinct values across calls on the fallback path (AC16)', () => {
    vi.stubGlobal('crypto', undefined);

    const ids = new Set(Array.from({ length: 50 }, () => createId()));

    expect(ids.size).toBe(50);
    ids.forEach(id => expect(id).toMatch(UUID_V4));
  });
});

describe('isUuidV4', () => {
  it('accepts what createId returns and rejects other shapes', () => {
    expect(isUuidV4(createId())).toBe(true);
    expect(isUuidV4('ffffffff-ffff-4fff-bfff-ffffffffffff')).toBe(true);

    expect(isUuidV4('FFFFFFFF-FFFF-4FFF-BFFF-FFFFFFFFFFFF')).toBe(false);
    expect(isUuidV4('ffffffff-ffff-1fff-bfff-ffffffffffff')).toBe(false);
    expect(isUuidV4('not-a-uuid')).toBe(false);
    expect(isUuidV4('')).toBe(false);
    expect(isUuidV4(null)).toBe(false);
  });
});
