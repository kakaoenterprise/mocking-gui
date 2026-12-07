// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HandlerType } from '../types/handler';

import type { HandlerState } from '../types/handler';

/**
 * Server environment tests (ADR-0014, ADR-0015)
 * Validates: without `window` the stores never touch the process-wide
 * `globalThis.sessionStorage` / `localStorage` Node 25+ defines, warn nothing,
 * and the session identity opens no BroadcastChannel (AC11, AC18)
 *
 * The globals are stubbed with spies so the check also holds on Node 22,
 * where they do not exist.
 */

const createSpyStorage = () => ({
  length: 0,
  clear: vi.fn(),
  getItem: vi.fn((_key: string): string | null => null),
  key: vi.fn((_index: number): string | null => null),
  removeItem: vi.fn(),
  setItem: vi.fn(),
});

type SpyStorage = ReturnType<typeof createSpyStorage>;

const expectUntouched = (storage: SpyStorage) => {
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
};

const USERS: HandlerState = {
  name: 'Users',
  url: '/api/users',
  method: 'get',
  responseVariants: [{ name: 'Success', status: 200 }],
};

const stubNodeStorages = () => {
  const session = createSpyStorage();
  const local = createSpyStorage();
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('localStorage', local);
  return { session, local };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('without window', () => {
  // The resolver itself must not fall back to Node's globals: the store adapters
  // and the session identity also check `window`, which would hide that here.
  it('resolves no storage even though Node defines the globals (AC11)', async () => {
    const { session, local } = stubNodeStorages();
    const { resolveWebStorage } = await import('../utils/browser/webStorage');

    expect(resolveWebStorage('sessionStorage')).toBeNull();
    expect(resolveWebStorage('localStorage')).toBeNull();
    expectUntouched(session);
    expectUntouched(local);
  });

  it('never calls the global Web Storage from store import or actions, and warns nothing (AC11)', async () => {
    const { session, local } = stubNodeStorages();
    const warn = vi.spyOn(console, 'warn');
    vi.resetModules();

    const { useHandlerStore } = await import('./useHandlerStore');
    const { usePanelStore } = await import('./usePanelStore');
    const store = useHandlerStore.getState();
    store.setupInitialState([USERS]);
    store.updateHandlerConfigs('get./api/users', {
      active: true,
      type: HandlerType.MANUAL,
      variant: 'Success',
    });
    store.addToDraft('get./api/users');
    store.addScenario('Server');
    store.resetAllHandlerConfigs();
    usePanelStore.getState().setPanelSize('small');
    useHandlerStore.persist.clearStorage();

    expect(typeof window).toBe('undefined');
    expectUntouched(session);
    expectUntouched(local);
    expect(warn).not.toHaveBeenCalled();
  });

  it('opens no BroadcastChannel and keeps no session ID (AC18)', async () => {
    const { session } = stubNodeStorages();
    const constructed = vi.fn();
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          constructed();
        }
      },
    );
    vi.resetModules();

    const { ensureSessionIdentity, getSessionId } = await import('../utils/browser/session');
    ensureSessionIdentity();

    expect(constructed).not.toHaveBeenCalled();
    expect(getSessionId()).toBeNull();
    expectUntouched(session);
  });
});
