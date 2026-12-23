// @vitest-environment jsdom
import { act } from 'react';

import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import MockingGUIBoundary from './MockingGUIBoundary';

import type { PropsWithChildren } from 'react';
import type { Root } from 'react-dom/client';

/**
 * The boundary hands what the worker hook found out about the page's mock
 * session to the panel: the id, and whether the server knows it.
 */

const hookState = vi.hoisted(() => ({
  current: { isReady: true, sessionId: null as string | null, sessionKnown: false },
}));
const panelProps = vi.hoisted(() => ({ seen: [] as Record<string, unknown>[] }));

vi.mock('../hooks/useSetupMockingGUIWorker', () => ({ default: () => hookState.current }));
vi.mock('../hooks/useMockingGUIStyles', () => ({
  useMockingGUIStyles: () => ({ styleText: 'x', isStyleLoading: false }),
}));
vi.mock('./common/ShadowRootPortal', () => ({
  default: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('./MockingGUIPanel', () => ({
  default: (props: Record<string, unknown>) => {
    panelProps.seen.push(props);
    return <div data-panel />;
  },
}));
vi.mock('./MockingGUIToggle', () => ({
  default: ({ onToggle }: { onToggle: () => void }) => (
    <button data-toggle onClick={onToggle}>
      toggle
    </button>
  ),
}));

let root: Root | null = null;
let container: HTMLDivElement;

const openPanel = async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<MockingGUIBoundary config={{}} />);
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-toggle]')?.click();
  });
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
  panelProps.seen = [];
});

describe('MockingGUIBoundary — mock session', () => {
  it('tells the panel that the server does not know the page’s session', async () => {
    hookState.current = { isReady: true, sessionId: 'gone', sessionKnown: false };

    await openPanel();

    expect(panelProps.seen.at(-1)).toMatchObject({ sessionId: 'gone', sessionKnown: false });
  });

  it('tells the panel that the server knows it', async () => {
    hookState.current = { isReady: true, sessionId: 'abc', sessionKnown: true };

    await openPanel();

    expect(panelProps.seen.at(-1)).toMatchObject({ sessionId: 'abc', sessionKnown: true });
  });
});
