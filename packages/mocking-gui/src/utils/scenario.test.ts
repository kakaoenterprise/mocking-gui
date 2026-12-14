import { describe, it, expect } from 'vitest';

import { filterScenariosByKeyword, selectImportableScenarios } from './scenario';
import { HandlerType } from '../types/handler';

import type { Scenario } from '../types/handler';

/**
 * Scenario import selection tests
 * Validates: source order preservation, duplicate rejection by id and by name
 */

const createScenario = (id: string, name: string): Scenario => ({
  id,
  name,
  configs: {
    'get./api/users': { active: true, type: HandlerType.MANUAL, variant: 'Success' },
  },
  createdAt: '1970-01-01T00:00:00.000Z',
});

describe('selectImportableScenarios', () => {
  it('should keep the source order of the imported batch', () => {
    const incoming = [
      createScenario('s1', 'S1'),
      createScenario('s2', 'S2'),
      createScenario('s3', 'S3'),
    ];

    const result = selectImportableScenarios(incoming, []);

    expect(result.map(({ id }) => id)).toEqual(['s1', 's2', 's3']);
  });

  it('should drop scenarios already saved by id or by name', () => {
    const existing = [createScenario('s1', 'S1'), createScenario('other-id', 'S2')];
    const incoming = [
      createScenario('s1', 'Renamed'),
      createScenario('s2', '  S2  '),
      createScenario('s3', 'S3'),
    ];

    const result = selectImportableScenarios(incoming, existing);

    expect(result.map(({ id }) => id)).toEqual(['s3']);
  });

  it('should drop duplicates inside the batch itself', () => {
    const incoming = [
      createScenario('s1', 'S1'),
      createScenario('s1', 'Same id'),
      createScenario('s2', 'S1'),
    ];

    const result = selectImportableScenarios(incoming, []);

    expect(result.map(({ id }) => id)).toEqual(['s1']);
  });

  it('should return an empty list when nothing can be imported', () => {
    const existing = [createScenario('s1', 'S1')];

    expect(selectImportableScenarios([createScenario('s1', 'S1')], existing)).toEqual([]);
  });
});

describe('filterScenariosByKeyword', () => {
  const loginFailure: Scenario = {
    id: 'login',
    name: 'Login failure',
    configs: {
      'post.https://api.example.com/auth/login': {
        active: true,
        type: HandlerType.MANUAL,
        variant: 'Unauthorized',
      },
    },
    createdAt: '1970-01-01T00:00:00.000Z',
  };
  const emptyCart: Scenario = {
    id: 'cart',
    name: 'Checkout',
    description: 'Cart is empty for new members',
    configs: {
      'get.https://api.example.com/cart': {
        active: true,
        type: HandlerType.MANUAL,
        variant: 'Empty',
      },
    },
    createdAt: '1970-01-01T00:00:00.000Z',
  };
  const userList: Scenario = {
    id: 'users',
    name: 'Directory',
    configs: {
      'get.https://api.example.com/users': {
        active: true,
        type: HandlerType.SWAGGER,
        variant: 'ok',
      },
      'delete.https://api.example.com/users/:id': {
        active: true,
        type: HandlerType.MANUAL,
        variant: 'Success',
      },
    },
    createdAt: '1970-01-01T00:00:00.000Z',
  };
  const bare: Scenario = {
    id: 'bare',
    name: 'Bare login check',
    configs: {},
    createdAt: '1970-01-01T00:00:00.000Z',
  };
  const scenarios = [loginFailure, emptyCart, userList, bare];
  const ids = (result: Scenario[]) => result.map(({ id }) => id);

  it('U1: should return every scenario in the same order for an empty keyword', () => {
    expect(ids(filterScenariosByKeyword(scenarios, ''))).toEqual([
      'login',
      'cart',
      'users',
      'bare',
    ]);
  });

  it('U2: should return every scenario for a whitespace-only keyword', () => {
    expect(ids(filterScenariosByKeyword(scenarios, '   '))).toEqual([
      'login',
      'cart',
      'users',
      'bare',
    ]);
  });

  it('U3: should match part of the name regardless of case', () => {
    expect(ids(filterScenariosByKeyword([loginFailure, emptyCart], 'LOGIN'))).toEqual(['login']);
  });

  it('U4: should not match a keyword found only in the description, which the card does not show', () => {
    expect(filterScenariosByKeyword(scenarios, 'new MEMBERS')).toEqual([]);
  });

  it('U5: should match a keyword found only in an included handler url', () => {
    expect(ids(filterScenariosByKeyword(scenarios, '/users'))).toEqual(['users']);
  });

  it('U6: should match a keyword found only in an included handler method', () => {
    expect(ids(filterScenariosByKeyword(scenarios, 'post'))).toEqual(['login']);
  });

  it('U7: should trim the keyword before matching', () => {
    expect(ids(filterScenariosByKeyword(scenarios, '  login '))).toEqual(
      ids(filterScenariosByKeyword(scenarios, 'login')),
    );
  });

  it('U8: should exclude scenarios where no field matches', () => {
    expect(ids(filterScenariosByKeyword(scenarios, 'cart'))).toEqual(['cart']);
    expect(filterScenariosByKeyword(scenarios, 'zzzz')).toEqual([]);
  });

  it('U9: should match a scenario without configs by name only', () => {
    expect(() => filterScenariosByKeyword([bare], 'check')).not.toThrow();
    expect(ids(filterScenariosByKeyword([bare], 'check'))).toEqual(['bare']);
    expect(filterScenariosByKeyword([bare], 'get')).toEqual([]);
  });

  it('U10: should keep the original order when several scenarios match', () => {
    expect(ids(filterScenariosByKeyword(scenarios, 'api.example.com'))).toEqual([
      'login',
      'cart',
      'users',
    ]);
    expect(ids(filterScenariosByKeyword(scenarios, 'login'))).toEqual(['login', 'bare']);
  });
});
