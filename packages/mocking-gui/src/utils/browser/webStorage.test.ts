// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { resolveWebStorage } from './webStorage';
import { createMemoryStorage } from '../../test/memoryStorage';

/**
 * resolveWebStorage tests (ADR-0014)
 * Validates: only `window.*Storage` is used, and a blocked or missing storage
 * resolves to `null` instead of throwing (spec F1, AC10)
 *
 * Storages are installed per test: on Node 25+ vitest's jsdom environment keeps
 * Node's own `sessionStorage` / `localStorage` globals instead of jsdom's.
 */

const originals = {
  sessionStorage: Object.getOwnPropertyDescriptor(window, 'sessionStorage'),
  localStorage: Object.getOwnPropertyDescriptor(window, 'localStorage'),
};

afterEach(() => {
  for (const [kind, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(window, kind, descriptor);
  }
});

describe('resolveWebStorage', () => {
  it('returns the window storage of the requested kind', () => {
    const session = createMemoryStorage().storage;
    const local = createMemoryStorage().storage;
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: session });
    Object.defineProperty(window, 'localStorage', { configurable: true, value: local });

    expect(resolveWebStorage('sessionStorage')).toBe(session);
    expect(resolveWebStorage('localStorage')).toBe(local);
  });

  it('returns null when the getter throws SecurityError (blocked storage) (AC10)', () => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      },
    });

    expect(resolveWebStorage('sessionStorage')).toBeNull();
  });

  it('returns null when the window has no such storage', () => {
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: undefined });

    expect(resolveWebStorage('sessionStorage')).toBeNull();
  });
});
