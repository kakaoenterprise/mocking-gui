// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import APIGroup from '.';
import { useHandlerStore } from '../../../../store/useHandlerStore';
import { HandlerType } from '../../../../types/handler';
import { getHandlerKey } from '../../../../utils/common/keys';

import type { HandlerState, StoredHandlerVariants } from '../../../../types/handler';

const handlers: HandlerState[] = Array.from({ length: 3 }, (_, index) => ({
  name: `Handler ${index}`,
  method: 'get',
  url: `https://api.example.com/api/v1/resource-${index}`,
}));

const handlerKeys = handlers.map(getHandlerKey);

const buildConfigs = (active: boolean): Record<string, StoredHandlerVariants> =>
  Object.fromEntries(
    handlerKeys.map(key => [key, { active, type: HandlerType.SWAGGER, variant: 'ok' }]),
  );

describe('APIGroupHeader', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    useHandlerStore.setState({
      handlers,
      handlerConfigs: buildConfigs(false),
      scenarios: [],
      draftScenario: {},
      activeScenarioId: null,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <APIGroup baseURL="https://api.example.com" slicedGroups={[]} apiGroups={handlers} />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('should toggle every handler in the group with a single store update', () => {
    const groupSwitch = container.querySelector<HTMLButtonElement>('[role="switch"]');
    const listener = vi.fn();
    const unsubscribe = useHandlerStore.subscribe(listener);

    act(() => groupSwitch?.click());
    unsubscribe();

    const { handlerConfigs } = useHandlerStore.getState();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(handlerKeys.every(key => handlerConfigs[key].active)).toBe(true);
    expect(groupSwitch?.getAttribute('aria-checked')).toBe('true');
  });
});
