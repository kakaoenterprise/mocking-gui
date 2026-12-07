// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { serializeScenario } from '../api/scenario/serialize';
import {
  LEGACY_1_0_9_HANDLER_STATE,
  LEGACY_1_0_9_HANDLER_STATE_JSON,
} from '../test/fixtures/legacyHandlerState';
import { createMemoryStorage } from '../test/memoryStorage';
import { HandlerType } from '../types/handler';

import type { MemoryStorage } from '../test/memoryStorage';
import type { HandlerState, Scenario } from '../types/handler';

/**
 * Handler store persistence tests (ADR-0014)
 * Validates: the store persists per tab in sessionStorage, reloads from it,
 * takes the 1.0.x localStorage value over once, and never throws on storage
 * failures (spec F1, F2, AC1–AC10, AC20)
 *
 * A "tab" is a fresh store module (`vi.resetModules`) with its own
 * sessionStorage installed on `window`; localStorage is shared by every tab.
 * The storages are installed explicitly because on Node 25+ vitest's jsdom
 * environment keeps Node's own Web Storage globals instead of jsdom's.
 */

const KEY = 'MOCKING_GUI_HANDLERS';

/** Any version the current build has no `migrate` for. */
const PERSIST_VERSION_FROM_THE_FUTURE = 1;

type HandlerStore = (typeof import('./useHandlerStore'))['useHandlerStore'];
type Tab = { session: MemoryStorage; store: HandlerStore };

const originals = {
  sessionStorage: Object.getOwnPropertyDescriptor(window, 'sessionStorage'),
  localStorage: Object.getOwnPropertyDescriptor(window, 'localStorage'),
};

let local: MemoryStorage;

const useSessionStorage = (getter: () => Storage) => {
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: getter });
};

/** Boots the store module in a tab whose sessionStorage is `session`. */
const openTab = async (session: MemoryStorage = createMemoryStorage()): Promise<Tab> => {
  useSessionStorage(() => session.storage);
  vi.resetModules();
  const { useHandlerStore } = await import('./useHandlerStore');
  return { session, store: useHandlerStore };
};

/** Makes `tab` the document whose `window.sessionStorage` the store writes to. */
const focus = (tab: Tab) => useSessionStorage(() => tab.session.storage);

const readSession = (tab: Tab): unknown => JSON.parse(tab.session.storage.getItem(KEY) ?? 'null');

const USERS: HandlerState = {
  name: 'Users',
  url: '/api/users',
  method: 'get',
  responseVariants: [
    { name: 'Success', status: 200 },
    { name: 'Error', status: 500 },
  ],
};

const ON_SUCCESS = { active: true, type: HandlerType.MANUAL, variant: 'Success' };

beforeEach(() => {
  local = createMemoryStorage();
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => local.storage });
});

afterEach(() => {
  for (const [kind, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(window, kind, descriptor);
  }
  vi.restoreAllMocks();
});

describe('per-tab persistence', () => {
  it('writes the envelope to sessionStorage and nothing to localStorage (AC1)', async () => {
    const tab = await openTab();

    tab.store.getState().updateHandlerConfigs('get./api/users', ON_SUCCESS);

    expect(readSession(tab)).toEqual({
      state: {
        handlerConfigs: { 'get./api/users': ON_SUCCESS },
        scenarios: [],
        activeScenarioId: null,
      },
      version: 0,
    });
    expect(local.storage.getItem(KEY)).toBeNull();
  });

  it('restores handler configs, scenarios and the active scenario on reload (AC2)', async () => {
    const before = await openTab();
    const scenario: Scenario = {
      id: 'saved',
      name: 'Saved',
      configs: { 'get./api/users': ON_SUCCESS },
      createdAt: '1970-01-01T00:00:00.000Z',
    };
    before.store.setState({
      handlerConfigs: { 'get./api/users': ON_SUCCESS },
      scenarios: [scenario],
      activeScenarioId: 'saved',
    });

    const { store } = await openTab(before.session);

    expect(store.getState().handlerConfigs).toEqual({ 'get./api/users': ON_SUCCESS });
    expect(store.getState().scenarios).toEqual([scenario]);
    expect(store.getState().activeScenarioId).toBe('saved');
  });

  it('does not share state between tabs with different sessionStorage (AC3)', async () => {
    const tabA = await openTab();
    tabA.store.getState().updateHandlerConfigs('get./api/users', ON_SUCCESS);
    const savedByA = tabA.session.snapshot();

    const tabB = await openTab();
    expect(tabB.store.getState().handlerConfigs).toEqual({});

    tabB.store.getState().updateHandlerConfigs('get./api/users', { variant: 'Error' });
    expect(tabA.session.snapshot()).toEqual(savedByA);
    expect(tabA.store.getState().handlerConfigs['get./api/users'].variant).toBe('Success');

    focus(tabA);
    tabA.store.getState().updateHandlerConfigs('get./api/pets', ON_SUCCESS);
    expect(tabB.store.getState().handlerConfigs).not.toHaveProperty('get./api/pets');
    expect(readSession(tabB)).not.toHaveProperty(['state', 'handlerConfigs', 'get./api/pets']);
  });
});

describe('panel store', () => {
  it('keeps using localStorage MOCKING_GUI_PANEL with the same envelope (AC4)', async () => {
    local.storage.setItem(
      'MOCKING_GUI_PANEL',
      JSON.stringify({
        state: {
          apiSearchKeyword: 'users',
          apiMethodFilter: 'GET',
          isActiveOnly: true,
          panelPosition: 'top-right',
          panelSize: 'large',
        },
        version: 0,
      }),
    );
    const session = createMemoryStorage();
    useSessionStorage(() => session.storage);
    vi.resetModules();
    const { usePanelStore } = await import('./usePanelStore');

    expect(usePanelStore.getState().panelPosition).toBe('top-right');
    usePanelStore.getState().setPanelSize('small');

    expect(JSON.parse(local.storage.getItem('MOCKING_GUI_PANEL') ?? 'null')).toEqual({
      state: {
        apiSearchKeyword: 'users',
        apiMethodFilter: 'GET',
        isActiveOnly: true,
        panelPosition: 'top-right',
        panelSize: 'small',
      },
      version: 0,
    });
    expect(session.snapshot()).toEqual({});
  });
});

describe('legacy 1.0.x localStorage migration', () => {
  it('boots from the 1.0.9 value, copies it to sessionStorage and removes it (AC5)', async () => {
    local.storage.setItem(KEY, LEGACY_1_0_9_HANDLER_STATE_JSON);

    const tab = await openTab();

    const { handlerConfigs, scenarios, activeScenarioId } = tab.store.getState();
    expect({ handlerConfigs, scenarios, activeScenarioId }).toEqual(
      LEGACY_1_0_9_HANDLER_STATE.state,
    );
    expect(tab.session.storage.getItem(KEY)).toBe(LEGACY_1_0_9_HANDLER_STATE_JSON);
    expect(local.storage.getItem(KEY)).toBeNull();
  });

  it('starts the next new tab from defaults (AC6)', async () => {
    local.storage.setItem(KEY, LEGACY_1_0_9_HANDLER_STATE_JSON);
    await openTab();

    const next = await openTab();

    expect(next.store.getState().handlerConfigs).toEqual({});
    expect(next.store.getState().scenarios).toEqual([]);
  });

  it('ignores the legacy value when the tab already has state (AC7)', async () => {
    const session = createMemoryStorage({
      [KEY]: JSON.stringify({
        state: { handlerConfigs: { 'get./api/users': ON_SUCCESS }, scenarios: [] },
        version: 0,
      }),
    });
    local.storage.setItem(KEY, LEGACY_1_0_9_HANDLER_STATE_JSON);

    const { store } = await openTab(session);

    expect(store.getState().handlerConfigs).toEqual({ 'get./api/users': ON_SUCCESS });
    expect(local.storage.getItem(KEY)).toBe(LEGACY_1_0_9_HANDLER_STATE_JSON);
  });

  it('boots from defaults when the legacy value is not JSON (AC8)', async () => {
    local.storage.setItem(KEY, 'corrupted{');

    const { store } = await openTab();

    expect(store.getState().handlerConfigs).toEqual({});
    expect(local.storage.getItem(KEY)).toBeNull();
  });

  it('boots from defaults, as before, when the legacy envelope has another version (AC8)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    local.storage.setItem(
      KEY,
      JSON.stringify({ ...LEGACY_1_0_9_HANDLER_STATE, version: PERSIST_VERSION_FROM_THE_FUTURE }),
    );

    const { store } = await openTab();

    expect(store.getState().handlerConfigs).toEqual({});
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("boots a 1.x state holding type 'Swagger' entries without error (AC9)", async () => {
    local.storage.setItem(KEY, LEGACY_1_0_9_HANDLER_STATE_JSON);
    const { store } = await openTab();
    const pets: HandlerState = {
      name: 'Pet',
      url: '/api/pets/:petId',
      method: 'get',
      responseVariants: [{ name: 'Found', status: 200 }],
    };
    const orders: HandlerState = {
      name: 'Order',
      url: '/api/orders',
      method: 'post',
      responseVariants: [{ name: 'Created', status: 201 }],
    };

    expect(() => store.getState().setupInitialState([USERS, pets, orders])).not.toThrow();

    // No Swagger variants on the handlers any more: the existing validation
    // re-types those entries and keeps what still applies.
    expect(store.getState().handlerConfigs).toEqual({
      'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Error', delay: 0 },
      'get./api/pets/:petId': {
        active: true,
        type: HandlerType.MANUAL,
        variant: 'Found',
        delay: 300,
      },
      'post./api/orders': { active: false, type: HandlerType.MANUAL, variant: 'Created', delay: 0 },
    });
  });

  it('activates a scenario a test harness still seeds into localStorage (AC20)', async () => {
    const scenario: Scenario = {
      id: 'seeded',
      name: 'Seeded',
      configs: { 'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Error' } },
      createdAt: '1970-01-01T00:00:00.000Z',
    };
    const { key, value } = serializeScenario(scenario);
    local.storage.setItem(key, value);

    const { store, session } = await openTab();
    store.getState().setupInitialState([USERS]);

    expect(store.getState().activeScenarioId).toBe('seeded');
    expect(store.getState().handlerConfigs['get./api/users'].variant).toBe('Error');
    expect(JSON.parse(session.storage.getItem(KEY) ?? 'null')).toMatchObject({
      state: { activeScenarioId: 'seeded' },
    });
    expect(local.storage.getItem(key)).toBeNull();
  });
});

describe('storage failures', () => {
  it('keeps actions working and warns once when setItem hits the quota (AC10)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const session = createMemoryStorage();
    vi.spyOn(session.storage, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    const { store } = await openTab(session);

    expect(() => {
      store.getState().setupInitialState([USERS]);
      store.getState().updateHandlerConfigs('get./api/users', ON_SUCCESS);
      store.getState().resetAllHandlerConfigs();
    }).not.toThrow();

    expect(store.getState().handlers).toEqual([USERS]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[MockingGUI] sessionStorage is unavailable; panel state will not survive a reload.',
    );
  });

  it('boots from the legacy value, keeps it, and warns once when sessionStorage is blocked (AC10)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    local.storage.setItem(KEY, LEGACY_1_0_9_HANDLER_STATE_JSON);
    useSessionStorage(() => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    });
    vi.resetModules();
    const { useHandlerStore } = await import('./useHandlerStore');

    expect(useHandlerStore.getState().activeScenarioId).toBe('legacy-swagger-scenario');
    expect(() => {
      useHandlerStore.getState().updateHandlerConfigs('get./api/users', ON_SUCCESS);
      useHandlerStore.getState().updateHandlerConfigs('get./api/users', { variant: 'Error' });
    }).not.toThrow();

    expect(local.storage.getItem(KEY)).toBe(LEGACY_1_0_9_HANDLER_STATE_JSON);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
