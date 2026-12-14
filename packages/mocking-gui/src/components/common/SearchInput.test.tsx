// @vitest-environment jsdom
import { act, useState } from 'react';

import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import SearchInput from './SearchInput';

const ControlledSearchInput = ({ initialValue }: { initialValue: string }) => {
  const [value, setValue] = useState(initialValue);
  return <SearchInput value={value} onChange={setValue} aria-label="Search" />;
};

describe('SearchInput clear button', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (initialValue: string) => {
    act(() => {
      root.render(<ControlledSearchInput initialValue={initialValue} />);
    });
  };

  const getInput = () => container.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  const getClearButton = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');

  const typeValue = (value: string) => {
    const input = getInput();
    if (!input) throw new Error('Search input is not rendered');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setValue?.call(input, value);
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

  it('S1: should not show the clear button while the input is empty', () => {
    render('');

    expect(getClearButton()).toBeNull();
  });

  it('S2: should show the clear button once something is typed', () => {
    render('');

    typeValue('users');

    const button = getClearButton();
    expect(button).not.toBeNull();
    expect(button?.type).toBe('button');
  });

  it('S3: should empty the input, hide the button and keep focus in the input when clicked', () => {
    render('users');

    act(() => {
      getClearButton()?.click();
    });

    expect(getInput()?.value).toBe('');
    expect(getClearButton()).toBeNull();
    expect(document.activeElement).toBe(getInput());
  });
});
