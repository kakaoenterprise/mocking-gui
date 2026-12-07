import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { useHandlerStore } from './useHandlerStore';
import { HandlerType } from '../types/handler';
import { getHandlerKey } from '../utils/common/keys';

import type { HandlerState, Scenario, StoredHandlerVariants } from '../types/handler';

/**
 * Scenario import store tests
 * Validates: imported batches land in file order, duplicates are skipped
 */

const createScenario = (id: string, name: string): Scenario => ({
  id,
  name,
  configs: {
    'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Success' },
  },
  createdAt: '1970-01-01T00:00:00.000Z',
});

describe('importScenarios', () => {
  beforeEach(() => {
    useHandlerStore.setState({ scenarios: [] });
  });

  it('should prepend an imported batch in its source order', () => {
    useHandlerStore.setState({ scenarios: [createScenario('saved', 'Saved')] });

    const count = useHandlerStore
      .getState()
      .importScenarios([
        createScenario('s1', 'S1'),
        createScenario('s2', 'S2'),
        createScenario('s3', 'S3'),
      ]);

    expect(count).toBe(3);
    expect(useHandlerStore.getState().scenarios.map(({ name }) => name)).toEqual([
      'S1',
      'S2',
      'S3',
      'Saved',
    ]);
  });

  it('should skip entries colliding with saved scenarios and keep the rest in order', () => {
    useHandlerStore.setState({ scenarios: [createScenario('s2', 'S2')] });

    const count = useHandlerStore
      .getState()
      .importScenarios([
        createScenario('s1', 'S1'),
        createScenario('s2', 'S2'),
        createScenario('s3', 'S3'),
      ]);

    expect(count).toBe(2);
    expect(useHandlerStore.getState().scenarios.map(({ name }) => name)).toEqual([
      'S1',
      'S3',
      'S2',
    ]);
  });

  it('should leave the list untouched when every entry is a duplicate', () => {
    const saved = createScenario('s1', 'S1');
    useHandlerStore.setState({ scenarios: [saved] });

    expect(useHandlerStore.getState().importScenarios([createScenario('s1', 'S1')])).toBe(0);
    expect(useHandlerStore.getState().scenarios).toEqual([saved]);
  });
});

describe('importScenario', () => {
  beforeEach(() => {
    useHandlerStore.setState({ scenarios: [] });
  });

  it('should report whether the scenario was saved', () => {
    const { importScenario } = useHandlerStore.getState();

    expect(importScenario(createScenario('s1', 'S1'))).toBe(true);
    expect(importScenario(createScenario('s1', 'S1'))).toBe(false);
    expect(useHandlerStore.getState().scenarios).toHaveLength(1);
  });
});

/**
 * `config.scenarios` seeding store tests
 * Validates: declared scenarios are added once, persisted copies win, seeding
 * never activates, and seeding before setupInitialState preserves the active id
 */

const USERS_HANDLER: HandlerState = {
  name: 'Users',
  url: '/api/users',
  method: 'get',
  responseVariants: [{ name: 'Success', status: 200 }],
};

describe('initScenarios', () => {
  beforeEach(() => {
    useHandlerStore.setState({
      scenarios: [],
      activeScenarioId: null,
      handlerConfigs: {},
      handlers: [],
    });
  });

  it('should add a declared scenario that is not persisted yet', () => {
    useHandlerStore.getState().initScenarios([createScenario('declared', 'Declared')]);

    expect(useHandlerStore.getState().scenarios.map(({ id }) => id)).toEqual(['declared']);
  });

  it('should keep the persisted copy when the id is already saved', () => {
    const edited = createScenario('shared', 'Renamed by the visitor');
    useHandlerStore.setState({ scenarios: [edited] });

    useHandlerStore.getState().initScenarios([createScenario('shared', 'Shipped name')]);

    const { scenarios } = useHandlerStore.getState();
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0].name).toBe('Renamed by the visitor');
  });

  it('should not activate anything it seeds', () => {
    useHandlerStore.getState().initScenarios([createScenario('declared', 'Declared')]);

    expect(useHandlerStore.getState().activeScenarioId).toBeNull();
  });

  it('should preserve a persisted active scenario when seeded before setupInitialState', () => {
    // The persisted shape a returning visitor arrives with: the active id refers
    // to a scenario that lives in config, not in storage.
    useHandlerStore.setState({
      scenarios: [],
      activeScenarioId: 'declared',
      handlerConfigs: {
        'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Success' },
      },
    });

    useHandlerStore.getState().initScenarios([createScenario('declared', 'Declared')]);
    useHandlerStore.getState().setupInitialState([USERS_HANDLER]);

    expect(useHandlerStore.getState().activeScenarioId).toBe('declared');
  });

  it('should drop the active scenario if setupInitialState runs before seeding', () => {
    // Guards the ordering in useSetupMockingGUIWorker: computeActiveScenarioId
    // cannot find a scenario that has not been seeded yet, so it clears the id.
    useHandlerStore.setState({
      scenarios: [],
      activeScenarioId: 'declared',
      handlerConfigs: {
        'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Success' },
      },
    });

    useHandlerStore.getState().setupInitialState([USERS_HANDLER]);

    expect(useHandlerStore.getState().activeScenarioId).toBeNull();
  });
});

const HANDLER_COUNT = 640;

const bulkHandlers = Array.from({ length: HANDLER_COUNT }, (_, index) => ({
  name: `Handler ${index}`,
  method: 'get',
  url: `https://api.example.com/api/v1/resource-${index}`,
})) as unknown as HandlerState[];

const bulkHandlerKeys = bulkHandlers.map(getHandlerKey);

const buildConfigs = (active: boolean): Record<string, StoredHandlerVariants> =>
  Object.fromEntries(
    bulkHandlerKeys.map(key => [
      key,
      { active, type: HandlerType.SWAGGER, variant: 'ok', delay: 300 },
    ]),
  );

const bulkScenario: Scenario = {
  id: 'scenario-1',
  name: 'Scenario',
  configs: { [bulkHandlerKeys[0]]: { active: true, type: HandlerType.SWAGGER, variant: 'ok' } },
  createdAt: '2026-12-03T00:00:00.000Z',
};

describe('updateHandlersActive', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    useHandlerStore.setState({
      handlers: bulkHandlers,
      handlerConfigs: buildConfigs(false),
      scenarios: [],
      draftScenario: {},
      activeScenarioId: null,
    });
  });

  it('should activate every handler with a single store update', () => {
    const listener = vi.fn();
    const unsubscribe = useHandlerStore.subscribe(listener);

    useHandlerStore.getState().updateHandlersActive(bulkHandlerKeys, true);
    unsubscribe();

    const { handlerConfigs } = useHandlerStore.getState();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(bulkHandlerKeys.every(key => handlerConfigs[key].active)).toBe(true);
  });

  it('should keep the other config fields and leave unlisted handlers untouched', () => {
    const [firstKey, secondKey] = bulkHandlerKeys;

    useHandlerStore.getState().updateHandlersActive([firstKey], true);

    const { handlerConfigs } = useHandlerStore.getState();
    expect(handlerConfigs[firstKey]).toEqual({
      active: true,
      type: HandlerType.SWAGGER,
      variant: 'ok',
      delay: 300,
    });
    expect(handlerConfigs[secondKey].active).toBe(false);
  });

  it('should mirror the change only into handlers already in the draft scenario', () => {
    const [firstKey, secondKey] = bulkHandlerKeys;
    useHandlerStore.setState({
      handlerConfigs: buildConfigs(true),
      draftScenario: { [firstKey]: { active: true, type: HandlerType.SWAGGER, variant: 'ok' } },
    });

    useHandlerStore.getState().updateHandlersActive(bulkHandlerKeys, false);

    const { draftScenario } = useHandlerStore.getState();
    expect(draftScenario[firstKey].active).toBe(false);
    expect(draftScenario[secondKey]).toBeUndefined();
  });

  it('should clear the active scenario once its handlers no longer match', () => {
    useHandlerStore.setState({
      handlerConfigs: buildConfigs(true),
      scenarios: [bulkScenario],
      activeScenarioId: bulkScenario.id,
    });

    useHandlerStore.getState().updateHandlersActive(bulkHandlerKeys, false);

    expect(useHandlerStore.getState().activeScenarioId).toBeNull();
  });

  it('should keep the active scenario while its handlers still match', () => {
    const otherKeys = bulkHandlerKeys.slice(1);
    useHandlerStore.setState({
      handlerConfigs: buildConfigs(true),
      scenarios: [bulkScenario],
      activeScenarioId: bulkScenario.id,
    });

    useHandlerStore.getState().updateHandlersActive(otherKeys, false);

    expect(useHandlerStore.getState().activeScenarioId).toBe(bulkScenario.id);
  });
});

/**
 * addScenario id generation tests (O2)
 * Validates: saving a scenario does not depend on `crypto.randomUUID`, which
 * only exists in secure contexts (AC16)
 */

describe('addScenario', () => {
  beforeEach(() => {
    useHandlerStore.setState({ scenarios: [], draftScenario: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('saves with a UUID v4 id when crypto.randomUUID is unavailable (AC16)', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: <T extends ArrayBufferView | null>(array: T): T => array,
    });
    useHandlerStore.getState().addToDraft('get./api/users', {
      active: true,
      type: HandlerType.MANUAL,
      variant: 'Success',
    });

    const result = useHandlerStore.getState().addScenario('Insecure context');

    expect(result).toEqual({ success: true });
    const [saved] = useHandlerStore.getState().scenarios;
    expect(saved.name).toBe('Insecure context');
    expect(saved.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
