import { describe, it, expect } from 'vitest';

import {
  filterScenariosByKeyword,
  getScenarioMatchHint,
  selectImportableScenarios,
} from './scenario';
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

/**
 * Scenario keyword search fixtures, shared by the filter and the match hint tests.
 */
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

describe('filterScenariosByKeyword', () => {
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

describe('getScenarioMatchHint', () => {
  it('H1: should return null for an empty or whitespace-only keyword', () => {
    expect(getScenarioMatchHint(userList, '')).toBeNull();
    expect(getScenarioMatchHint(userList, '   ')).toBeNull();
  });

  it('H2: should return null when the name matches, even if an included API matches too', () => {
    expect(getScenarioMatchHint(loginFailure, 'login')).toBeNull();
  });

  it('H3: should return the handler whose url matches when only the API matches', () => {
    expect(getScenarioMatchHint(emptyCart, '/cart')).toEqual({
      method: 'get',
      url: 'https://api.example.com/cart',
      displayUrl: '/cart',
      moreCount: 0,
    });
  });

  it('H4: should return the handler whose method matches when only the method matches', () => {
    expect(getScenarioMatchHint(loginFailure, 'POST')).toEqual({
      method: 'post',
      url: 'https://api.example.com/auth/login',
      displayUrl: '/auth/login',
      moreCount: 0,
    });
  });

  it('H5: should return the first matching handler and count the other matches', () => {
    expect(getScenarioMatchHint(userList, '/users')).toEqual({
      method: 'get',
      url: 'https://api.example.com/users',
      displayUrl: '/users',
      moreCount: 1,
    });
  });

  it('H6: should trim the keyword and ignore case', () => {
    expect(getScenarioMatchHint(userList, '  /USERS ')).toEqual(
      getScenarioMatchHint(userList, '/users'),
    );
  });

  it('H7: should return null when nothing matches or the scenario has no handlers', () => {
    expect(getScenarioMatchHint(userList, 'zzzz')).toBeNull();
    expect(getScenarioMatchHint(bare, 'get')).toBeNull();
  });

  it('H8: should keep the full url when the keyword is found only in the origin', () => {
    expect(getScenarioMatchHint(emptyCart, 'example.com')).toEqual({
      method: 'get',
      url: 'https://api.example.com/cart',
      displayUrl: 'https://api.example.com/cart',
      moreCount: 0,
    });
  });

  it('H9: should show a relative url as it is', () => {
    expect(getScenarioMatchHint(createScenario('rel', 'Relative'), 'users')?.displayUrl).toBe(
      '/api/users',
    );
  });
});
