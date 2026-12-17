// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import SavedScenariosList from '.';
import { useHandlerStore } from '../../../../store/useHandlerStore';
import { HandlerType } from '../../../../types/handler';
import { getHandlerKey } from '../../../../utils/common/keys';

import type { HandlerState, Scenario } from '../../../../types/handler';

const handlers: HandlerState[] = [
  { name: 'Login', method: 'post', url: 'https://api.example.com/auth/login' },
  { name: 'Cart', method: 'get', url: 'https://api.example.com/cart' },
  { name: 'Users', method: 'get', url: 'https://api.example.com/users' },
];

const createScenario = (id: string, name: string, handler: HandlerState): Scenario => ({
  id,
  name,
  configs: {
    [getHandlerKey(handler)]: { active: true, type: HandlerType.MANUAL, variant: 'Success' },
  },
  createdAt: '1970-01-01T00:00:00.000Z',
});

const scenarios: Scenario[] = [
  createScenario('login', 'Login failure', handlers[0]),
  createScenario('cart', 'Empty cart', handlers[1]),
  createScenario('users', 'User directory', handlers[2]),
];

const seedStore = (savedScenarios: Scenario[]) => {
  useHandlerStore.setState({
    handlers,
    handlerConfigs: {},
    scenarios: savedScenarios,
    draftScenario: {},
    activeScenarioId: null,
  });
};

describe('SavedScenariosList search', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(<SavedScenariosList />);
    });
  };

  const getSearchInput = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Search saved scenarios"]');

  const getCardNames = () =>
    Array.from(container.querySelectorAll('h4')).map(heading => heading.textContent);

  const typeKeyword = (keyword: string) => {
    const input = getSearchInput();
    if (!input) throw new Error('Search input is not rendered');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setValue?.call(input, keyword);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('C1: should hide the search input and show the empty state when nothing is saved', () => {
    seedStore([]);
    render();

    expect(getSearchInput()).toBeNull();
    expect(container.textContent).toContain('No saved scenarios.');
  });

  it('C2: should show the search input and every card when the keyword is empty', () => {
    seedStore(scenarios);
    render();

    expect(getSearchInput()).not.toBeNull();
    expect(getCardNames()).toEqual(['Login failure', 'Empty cart', 'User directory']);
  });

  it('C3: should show only the matching card and keep the total count in the header', () => {
    seedStore(scenarios);
    render();

    typeKeyword('LOGIN');

    expect(getCardNames()).toEqual(['Login failure']);
    expect(getSearchInput()?.value).toBe('LOGIN');
    expect(container.textContent).toContain('3 scenarios saved');
  });

  it('C4: should show the no-match message instead of the empty state', () => {
    seedStore(scenarios);
    render();

    typeKeyword('zzzz');

    expect(getCardNames()).toEqual([]);
    expect(container.textContent).toContain('No scenarios match "zzzz".');
    expect(container.textContent).not.toContain('No saved scenarios.');
  });

  it('C5: should bring every card back when the keyword is cleared', () => {
    seedStore(scenarios);
    render();

    typeKeyword('cart');
    expect(getCardNames()).toEqual(['Empty cart']);

    typeKeyword('');
    expect(getCardNames()).toEqual(['Login failure', 'Empty cart', 'User directory']);
  });

  it('C6: should apply the scenario of the card left after filtering', () => {
    seedStore(scenarios);
    render();

    typeKeyword('/users');
    expect(getCardNames()).toEqual(['User directory']);

    const applyButton = Array.from(container.querySelectorAll('button')).find(
      button => button.textContent?.trim() === 'Apply',
    );
    act(() => applyButton?.click());

    expect(useHandlerStore.getState().activeScenarioId).toBe('users');
  });

  it('C7: should bring every card back when the clear button is clicked', () => {
    seedStore(scenarios);
    render();

    typeKeyword('cart');
    expect(getCardNames()).toEqual(['Empty cart']);

    const clearButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear search"]',
    );
    act(() => clearButton?.click());

    expect(getSearchInput()?.value).toBe('');
    expect(getCardNames()).toEqual(['Login failure', 'Empty cart', 'User directory']);
  });

  const getMatchHints = () =>
    Array.from(container.querySelectorAll('[data-slot="scenario-match-hint"]')).map(
      hint => hint.textContent,
    );

  it('C9: should show which API matched on a card found through its API', () => {
    seedStore(scenarios);
    render();

    typeKeyword('/users');

    expect(getCardNames()).toEqual(['User directory']);
    expect(getMatchHints()).toEqual(['Matches get /users']);
  });

  it('C10: should not show a match hint when the card was found by its name', () => {
    seedStore(scenarios);
    render();

    typeKeyword('LOGIN');

    expect(getCardNames()).toEqual(['Login failure']);
    expect(getMatchHints()).toEqual([]);
  });

  it('C11: should count the other matching APIs and hide the hint once the keyword is cleared', () => {
    const multiHandler: Scenario = {
      ...createScenario('multi', 'Multi', handlers[1]),
      configs: {
        [getHandlerKey(handlers[1])]: { active: true, type: HandlerType.MANUAL, variant: 'A' },
        [getHandlerKey(handlers[2])]: { active: true, type: HandlerType.MANUAL, variant: 'B' },
      },
    };
    seedStore([multiHandler]);
    render();

    typeKeyword('api.example.com');
    expect(getMatchHints()).toEqual(['Matches get https://api.example.com/cart +1 more']);

    typeKeyword('');
    expect(getMatchHints()).toEqual([]);
  });

  it('C8: should keep the search input stuck to the top over an opaque background, like the API tab', () => {
    seedStore(scenarios);
    render();

    const stickyBar = getSearchInput()?.closest('.sticky');
    expect(stickyBar).not.toBeNull();
    expect(stickyBar?.classList.contains('top-0')).toBe(true);
    expect(stickyBar?.classList.contains('bg-panel')).toBe(true);
  });
});
