import { describe, expect, it, vi } from 'vitest';

import { applyScenario } from '../../adapter';
import { serializeScenarioCookie, serializeScenario } from '../../serialize';

import type { Scenario } from '../../../../types/handler';

const ORIGIN = 'https://example.com';

const scenario: Scenario = {
  id: 'scenario-1',
  name: 'Test Scenario',
  configs: {},
  createdAt: new Date().toISOString(),
};

type InitScriptArg = { key: string; value: string; origin: string };

class FakeContext {
  addInitScriptCalls: Array<{
    script: (arg: InitScriptArg) => void;
    arg: InitScriptArg;
  }> = [];

  addCookiesCalls: Array<{ name: string; value: string; url: string }[]> = [];

  async addInitScript(script: (arg: InitScriptArg) => void, arg: InitScriptArg): Promise<void> {
    this.addInitScriptCalls.push({ script, arg });
  }

  async addCookies(cookies: { name: string; value: string; url: string }[]): Promise<void> {
    this.addCookiesCalls.push(cookies);
  }
}

class FakeWdioBrowser {
  addInitScriptCalls: Array<{ script: (arg: InitScriptArg) => void; arg: InitScriptArg }> = [];
  setCookiesCalls: Array<{ name: string; value: string; url: string }[]> = [];

  async addInitScript(script: (arg: InitScriptArg) => void, arg: InitScriptArg): Promise<void> {
    this.addInitScriptCalls.push({ script, arg });
  }

  async setCookies(cookies: { name: string; value: string; url: string }[]): Promise<void> {
    this.setCookiesCalls.push(cookies);
  }
}

/**
 * Runs a captured init script against a stubbed `window` and returns the
 * `setItem` spies of both storages, so a test can assert which one was written.
 */
const runInitScript = (
  { script, arg }: { script: (arg: InitScriptArg) => void; arg: InitScriptArg },
  pageOrigin: string,
) => {
  const sessionSetItem = vi.fn();
  const localSetItem = vi.fn();
  const globalWithWindow = globalThis as unknown as { window?: unknown };
  const previousWindow = globalWithWindow.window;

  globalWithWindow.window = {
    sessionStorage: { setItem: sessionSetItem },
    localStorage: { setItem: localSetItem },
    location: { origin: pageOrigin },
  };

  try {
    script(arg);
  } finally {
    globalWithWindow.window = previousWindow;
  }

  return { sessionSetItem, localSetItem };
};

describe('applyScenario', () => {
  it('seeds storage via addInitScript and skips the cookie by default', async () => {
    const context = new FakeContext();

    await applyScenario(context, scenario, { origin: ORIGIN });

    expect(context.addInitScriptCalls).toHaveLength(1);
    expect(context.addInitScriptCalls[0].arg).toEqual({
      ...serializeScenario(scenario),
      origin: ORIGIN,
    });
    expect(context.addCookiesCalls).toHaveLength(0);
  });

  it('also sets the sync cookie when ssr is requested, scoped to the origin', async () => {
    const context = new FakeContext();

    await applyScenario(context, scenario, { origin: ORIGIN, ssr: true });

    expect(context.addInitScriptCalls).toHaveLength(1);
    expect(context.addCookiesCalls).toEqual([
      [{ ...serializeScenarioCookie(scenario), url: ORIGIN }],
    ]);
  });

  // AC19: the store is per tab now, so the seed goes to sessionStorage only.
  it('writes to sessionStorage, not localStorage, when the page origin matches (AC19)', async () => {
    const context = new FakeContext();
    await applyScenario(context, scenario, { origin: ORIGIN });

    const call = context.addInitScriptCalls[0];
    const { sessionSetItem, localSetItem } = runInitScript(call, ORIGIN);

    expect(sessionSetItem).toHaveBeenCalledTimes(1);
    expect(sessionSetItem).toHaveBeenCalledWith(call.arg.key, call.arg.value);
    expect(localSetItem).not.toHaveBeenCalled();
  });

  it('writes nothing when the page origin differs (e.g. an auth redirect) (AC19)', async () => {
    const context = new FakeContext();
    await applyScenario(context, scenario, { origin: ORIGIN });

    const { sessionSetItem, localSetItem } = runInitScript(
      context.addInitScriptCalls[0],
      'https://idp.example.org',
    );

    expect(sessionSetItem).not.toHaveBeenCalled();
    expect(localSetItem).not.toHaveBeenCalled();
  });

  it('uses setCookies when the driver exposes that instead of addCookies (WebdriverIO shape)', async () => {
    const browser = new FakeWdioBrowser();
    await applyScenario(browser, scenario, { origin: ORIGIN, ssr: true });

    expect(browser.addInitScriptCalls).toHaveLength(1);
    expect(browser.setCookiesCalls).toHaveLength(1);
    expect(browser.setCookiesCalls[0][0]).toMatchObject({ url: ORIGIN });
  });
});
