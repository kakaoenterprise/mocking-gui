// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHandlerStateStorage, createPanelStateStorage } from './persistStorage';
import { createMemoryStorage } from '../test/memoryStorage';

import type { MemoryStorage } from '../test/memoryStorage';

/**
 * Handler / panel persist storage tests (ADR-0014)
 * Validates: per-tab session storage, the one-time 1.0.x localStorage takeover,
 * and that storage failures never reach the store (spec F1, F2)
 *
 * Storages are injected, so each test decides what one "document" sees. jsdom
 * only provides `window`, which tells the adapter it is not on a server.
 */

const KEY = 'MOCKING_GUI_HANDLERS';

/** What 1.0.9 left in localStorage. */
const LEGACY_VALUE = JSON.stringify({
  state: {
    handlerConfigs: { 'get./api/users': { active: true, type: 'Manual', variant: 'Error' } },
    scenarios: [],
    activeScenarioId: null,
  },
  version: 0,
});

const UNAVAILABLE_WARNING =
  '[MockingGUI] sessionStorage is unavailable; panel state will not survive a reload.';

const quotaExceeded = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

const silenceWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);

describe('createHandlerStateStorage', () => {
  let session: MemoryStorage;
  let local: MemoryStorage;
  let warn: ReturnType<typeof silenceWarn>;

  const adapterFor = (sessionOf: MemoryStorage) =>
    createHandlerStateStorage({ session: () => sessionOf.storage, legacy: () => local.storage });

  beforeEach(() => {
    session = createMemoryStorage();
    local = createMemoryStorage();
    warn = silenceWarn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes to sessionStorage and never to localStorage (AC1)', () => {
    const storage = adapterFor(session);

    storage.setItem(KEY, '{"state":{},"version":0}');

    expect(session.snapshot()).toEqual({ [KEY]: '{"state":{},"version":0}' });
    expect(local.snapshot()).toEqual({});
  });

  it('keeps two documents with different sessionStorage apart (AC3)', () => {
    const tabA = adapterFor(session);
    const sessionB = createMemoryStorage();
    const tabB = adapterFor(sessionB);

    tabA.setItem(KEY, 'A');

    expect(tabB.getItem(KEY)).toBeNull();
    expect(sessionB.snapshot()).toEqual({});

    tabB.setItem(KEY, 'B');

    expect(tabA.getItem(KEY)).toBe('A');
  });

  it('takes the 1.0.x localStorage value over when the session is empty (AC5)', () => {
    local.storage.setItem(KEY, LEGACY_VALUE);

    const value = adapterFor(session).getItem(KEY);

    expect(value).toBe(LEGACY_VALUE);
    expect(session.storage.getItem(KEY)).toBe(LEGACY_VALUE);
    expect(local.storage.getItem(KEY)).toBeNull();
  });

  it('starts the next new session from defaults once the value was taken over (AC6)', () => {
    local.storage.setItem(KEY, LEGACY_VALUE);
    adapterFor(session).getItem(KEY);

    const nextTab = adapterFor(createMemoryStorage());

    expect(nextTab.getItem(KEY)).toBeNull();
  });

  it('leaves the legacy value alone when the session already has one (AC7)', () => {
    session.storage.setItem(KEY, 'session');
    local.storage.setItem(KEY, LEGACY_VALUE);

    expect(adapterFor(session).getItem(KEY)).toBe('session');
    expect(local.storage.getItem(KEY)).toBe(LEGACY_VALUE);
  });

  it('removes a legacy value that is not JSON and starts from defaults (AC8)', () => {
    local.storage.setItem(KEY, '{not json');

    expect(() => adapterFor(session).getItem(KEY)).not.toThrow();
    expect(local.storage.getItem(KEY)).toBeNull();
    expect(session.snapshot()).toEqual({});
  });

  it('copies a legacy envelope of another version unchanged; the version check stays with zustand (AC8)', () => {
    const otherVersion = JSON.stringify({ state: {}, version: 7 });
    local.storage.setItem(KEY, otherVersion);

    expect(adapterFor(session).getItem(KEY)).toBe(otherVersion);
  });

  it('uses the legacy value in this document only and keeps it when sessionStorage is blocked (AC10)', () => {
    local.storage.setItem(KEY, LEGACY_VALUE);
    const storage = createHandlerStateStorage({ session: () => null, legacy: () => local.storage });

    expect(storage.getItem(KEY)).toBe(LEGACY_VALUE);
    expect(() => storage.setItem(KEY, 'next')).not.toThrow();
    expect(() => storage.setItem(KEY, 'next again')).not.toThrow();

    expect(local.storage.getItem(KEY)).toBe(LEGACY_VALUE);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(UNAVAILABLE_WARNING);
  });

  it('keeps the legacy value when copying it hits the quota (AC10)', () => {
    local.storage.setItem(KEY, LEGACY_VALUE);
    vi.spyOn(session.storage, 'setItem').mockImplementation(() => {
      throw quotaExceeded();
    });

    expect(adapterFor(session).getItem(KEY)).toBe(LEGACY_VALUE);
    expect(local.storage.getItem(KEY)).toBe(LEGACY_VALUE);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('swallows QuotaExceededError on write and warns once per document (AC10)', () => {
    vi.spyOn(session.storage, 'setItem').mockImplementation(() => {
      throw quotaExceeded();
    });
    const storage = adapterFor(session);

    expect(() => storage.setItem(KEY, '1')).not.toThrow();
    expect(() => storage.setItem(KEY, '2')).not.toThrow();
    expect(() => storage.setItem(KEY, '3')).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('treats a throwing getItem as an empty session instead of failing hydration (AC10)', () => {
    vi.spyOn(session.storage, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    expect(() => adapterFor(session).getItem(KEY)).not.toThrow();
  });

  it('removes only from sessionStorage', () => {
    session.storage.setItem(KEY, 'session');
    local.storage.setItem(KEY, LEGACY_VALUE);

    adapterFor(session).removeItem(KEY);

    expect(session.snapshot()).toEqual({});
    expect(local.storage.getItem(KEY)).toBe(LEGACY_VALUE);
  });
});

describe('createPanelStateStorage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads and writes the same localStorage key (AC4)', () => {
    const local = createMemoryStorage({ MOCKING_GUI_PANEL: 'saved' });
    const storage = createPanelStateStorage(() => local.storage);

    expect(storage.getItem('MOCKING_GUI_PANEL')).toBe('saved');
    storage.setItem('MOCKING_GUI_PANEL', 'next');
    expect(local.snapshot()).toEqual({ MOCKING_GUI_PANEL: 'next' });
  });

  it('never throws and warns once when localStorage is unavailable (O3)', () => {
    const warn = silenceWarn();
    const storage = createPanelStateStorage(() => null);

    expect(storage.getItem('MOCKING_GUI_PANEL')).toBeNull();
    expect(() => storage.setItem('MOCKING_GUI_PANEL', 'a')).not.toThrow();
    expect(() => storage.setItem('MOCKING_GUI_PANEL', 'b')).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[MockingGUI] localStorage is unavailable; panel settings will not survive a reload.',
    );
  });
});
