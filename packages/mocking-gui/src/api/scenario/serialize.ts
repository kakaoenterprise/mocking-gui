import { PERSIST_VERSION, SESSION_STORAGE_KEY } from '../../constants/key';
import { COOKIE_KEY, encodeSyncState } from '../../utils/browser/cookie';

import type { Scenario } from '../../types/handler';

/**
 * The serialized payload shape is owned entirely by this library.
 *
 * Consumers reach it only through {@link serializeScenario} and
 * `applyScenario`, and describe what they
 * want with a typed `Scenario` — so no consumer code encodes the envelope, and
 * there is nothing for them to pin a version against.
 *
 * **If the envelope shape ever changes**, the coupling to handle is the stored
 * data, not consumer code:
 *
 * 1. Bump {@link PERSIST_VERSION} and add a `migrate` handler to the store, so
 *    state persisted by an older build is upgraded rather than discarded.
 * 2. Release it as a major version and describe it under a scenario-injection
 *    heading in the changelog.
 * 3. Consumers re-run their suite; nothing in their code needs editing, because
 *    the payload is rebuilt from their `Scenario` objects on every run.
 *
 * Point 3 is what makes a version handshake unnecessary: `defineScenario()` is
 * deterministic (fixed `createdAt`, slug-derived `id`), so a harness never has
 * to persist a serialized payload as a fixture — it can always re-serialize.
 * Do not snapshot the envelope into a file; snapshot the `Scenario` instead.
 */

/** A single Web Storage key/value pair produced for test injection. */
export interface ScenarioStateEntry {
  key: string;
  value: string;
}

/**
 * Serializes a `Scenario` into the same envelope shape zustand's `persist`
 * middleware writes to `sessionStorage` (`SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS`),
 * so it can be injected before app boot (e.g. Playwright `addInitScript`,
 * Cypress `onBeforeLoad` → `win.sessionStorage.setItem`) to deterministically
 * activate a scenario.
 *
 * The output is unchanged from 1.0.x, when the store lived in localStorage.
 * A pair still written to localStorage is taken over by the first boot of a new
 * session (the legacy migration, ADR-0014), but a second localStorage write in
 * the same tab is ignored because the session value wins — write it to
 * sessionStorage.
 */
export const serializeScenario = (scenario: Scenario): ScenarioStateEntry => {
  const value = JSON.stringify({
    state: {
      handlerConfigs: scenario.configs,
      scenarios: [scenario],
      activeScenarioId: scenario.id,
    },
    version: PERSIST_VERSION,
  });

  return {
    key: SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS,
    value,
  };
};

/**
 * Serializes a `Scenario` into the same cookie name/value shape
 * `syncStateToCookie` writes at runtime, reusing the pure v2 encoder
 * (`encodeSyncState`, ADR-0008) so client and SSR/test-injection paths cannot
 * drift (Risk 4). No handler list is passed, so every entry is written with
 * its type and variant explicitly rather than relying on registered defaults.
 */
/**
 * Internal: used by `applyScenario({ ssr: true })`. Not part of the public
 * entry point — a consumer needing the cookie needs the sessionStorage seed too,
 * and `applyScenario` is what keeps the two in step.
 */
export const serializeScenarioCookie = (scenario: Scenario): { name: string; value: string } => ({
  name: COOKIE_KEY,
  value: encodeSyncState(scenario.configs),
});
