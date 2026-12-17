---
version: 1.0.0
name: 'Scenario Search'
type: run
description: 'Add a search input to the Scenario tab, matching the one on the API tab'
run_id: 2026-12-14-scenario-search
workflow: harness-dev-pipeline
size: light
status: completed
created_by: morri.k
---

# RUN: Scenario Search

Branch: `feat/scenario-search`

## 1. Background & Scope

- The API tab has a search input (`api-section/api-search/SearchInput.tsx`); the Scenario tab has none. With many saved scenarios, the only way to find one is scrolling.
- In scope: a search input above the saved scenario list that filters the cards on the client.
- Out of scope: method / Active Only filters for scenarios, sorting, changes to the API tab's behaviour, changes to `ScenarioDraftBar`.

## 2. Decisions

Confirmed with the user on 2026-12-14:

- **Match fields**: a scenario is shown when the keyword appears (case-insensitive, trimmed) in its `name` or the method or URL of any included handler (the handler keys in `scenario.configs`, parsed with `getHandlerInfoFromKey`). The included-handler match lets users find "the scenario that mocks `/users`".
  - _Revised during the manual check (2026-12-14):_ `description` was first included, then removed. The scenario card never shows the description, and the panel's save flow (`ScenarioDraftBar`) cannot set one, so a description-only match showed a card with no visible reason (e.g. `gateway` matched "Payment provider is down" in the showcase). The placeholder already says "by name or API".
- **State**: local `useState` in `SavedScenariosList`; not persisted. A keyword kept across reloads would hide saved scenarios with no obvious reason.
- **Shared component**: move `SearchInput` to `components/common/SearchInput.tsx` and add a `placeholder` prop. The API tab passes its current text, so it looks the same.
- **Clear button** _(added during the manual check, 2026-12-14)_: `SearchInput` shows an `X` button at the right end while the value is not empty. Clicking it calls `onChange('')` and moves focus back to the input. It is in the shared component, so the API tab gets it too — the user chose both tabs. The input already reserved the space (`pr-10`).

Proposed defaults (change at the approval gate if needed):

- The input value keeps what the user typed. Lower-casing happens only at comparison time. (The API tab stores the lower-cased value, so typing `Users` shows `users`. This run does not change that.)
- The input is shown only when at least one scenario is saved.
- The header keeps the total count (`N scenarios saved`). When the keyword hides every scenario, the list shows "No scenarios match "<keyword>"." instead of the "No saved scenarios" empty state.
- ~~The input is not sticky.~~ _Changed in PR #54 review (2026-12-15):_ the input is sticky, like the API tab's search bar, so it stays reachable over a long list (see §5).
- Matching logic is a pure function `filterScenariosByKeyword(scenarios, keyword)` in `utils/scenario.ts`, so it can be unit tested without React.
- Expand state, active scenario and Apply / Share / Delete are unaffected by filtering. A card hidden by the filter keeps its expanded state when it reappears.
- No ADR: no architecture-level decision.

## 3. Implementation Plan

| Step | File                                                                                                             | Change                                                                                                                                                                                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `packages/mocking-gui/src/utils/scenario.ts`                                                                     | Add `filterScenariosByKeyword(scenarios: Scenario[], keyword: string): Scenario[]`. Empty or whitespace keyword returns the input array unchanged.                                                                                                                                                      |
| 2    | `packages/mocking-gui/src/utils/scenario.test.ts`                                                                | Unit tests for step 1 (TDD: written first, run red, then step 1).                                                                                                                                                                                                                                       |
| 3    | `api-section/api-search/SearchInput.tsx` → `packages/mocking-gui/src/components/common/SearchInput.tsx`          | Move with `git mv`; add `placeholder?: string` and `aria-label` props.                                                                                                                                                                                                                                  |
| 4    | `packages/mocking-gui/src/components/features/api-section/api-search/index.tsx`                                  | Import from `@components/common/SearchInput`; pass `"Search APIs by method, name or url"`.                                                                                                                                                                                                              |
| 5    | `packages/mocking-gui/src/components/features/scenario-section/saved-scenarios-list/index.tsx`                   | `const [searchKeyword, setSearchKeyword] = useState('')`; render `SearchInput` (placeholder `"Search scenarios by name or API"`) between `ImportSection` and the card list when `scenarios.length > 0`; render `filterScenariosByKeyword(scenarios, searchKeyword)` (memoized); add the no-match state. |
| 6    | `packages/mocking-gui/src/components/features/scenario-section/saved-scenarios-list/SavedScenariosList.test.tsx` | New jsdom component test (same `act` + `createRoot` style as `APIGroupHeader.test.tsx`).                                                                                                                                                                                                                |
| 7    | Quality gate                                                                                                     | `pnpm --filter @kakaocloud/mocking-gui lint`, `test`, `build`.                                                                                                                                                                                                                                          |

Each step is a separate commit-sized unit; commits are made only when the user asks.

## 4. Test Plan

### 4.1 Automated — `filterScenariosByKeyword` (unit, `utils/scenario.test.ts`)

| #   | Case                                                                        | Expected                                       |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| U1  | Empty keyword `''`                                                          | Returns every scenario, same order             |
| U2  | Whitespace keyword `'   '`                                                  | Returns every scenario                         |
| U3  | Keyword matches part of `name`, different case (`LOGIN` vs `Login failure`) | Scenario included                              |
| U4  | Keyword matches only `description`                                          | Scenario excluded (description is not shown)   |
| U5  | Keyword matches only an included handler URL (`/users`)                     | Scenario included                              |
| U6  | Keyword matches only an included handler method (`post`)                    | Scenario included                              |
| U7  | Keyword with surrounding spaces (`'  login '`)                              | Same result as `'login'`                       |
| U8  | No field matches                                                            | Scenario excluded; empty array when none match |
| U9  | Scenario with empty `configs`                                               | Does not throw; matched by name only           |
| U10 | Several scenarios match                                                     | Original order preserved                       |

### 4.2 Automated — `SavedScenariosList` (jsdom component test)

| #   | Case                                      | Expected                                                                                |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------- |
| C1  | Store has 0 scenarios                     | No search input; "No saved scenarios." shown                                            |
| C2  | Store has 3 scenarios, keyword empty      | Search input shown; 3 cards rendered                                                    |
| C3  | Type a keyword matching one scenario name | Only that card rendered; header still says `3 scenarios saved`                          |
| C4  | Type a keyword matching nothing           | 0 cards; "No scenarios match" message with the keyword; "No saved scenarios." not shown |
| C5  | Clear the keyword                         | All 3 cards back                                                                        |
| C6  | Filter down to one card, click Apply      | `activeScenarioId` in the store becomes that scenario's id                              |
| C7  | Filter, then click the clear (`X`) button | Input empty; all 3 cards back                                                           |

### 4.2a Automated — `SearchInput` clear button (jsdom, `components/common/SearchInput.test.tsx`)

| #   | Case                   | Expected                                                    |
| --- | ---------------------- | ----------------------------------------------------------- |
| S1  | Value is empty         | No clear button                                             |
| S2  | Type something         | Clear button (`type="button"`, `aria-label="Clear search"`) |
| S3  | Click the clear button | Value empty; button gone; focus stays in the input          |

### 4.2b Automated — match hint (PR #54 review)

| #   | Case                                            | Expected                                |
| --- | ----------------------------------------------- | --------------------------------------- |
| H1  | Empty or whitespace keyword                     | `null`                                  |
| H2  | Name matches (an included API matches too)      | `null`                                  |
| H3  | Only an included URL matches                    | That handler; `displayUrl` is the path  |
| H4  | Only an included method matches                 | That handler; `displayUrl` is the path  |
| H5  | Several handlers match                          | First one; `moreCount` = the others     |
| H6  | Keyword with spaces, different case             | Same as the trimmed, lower-case keyword |
| H7  | Nothing matches / no handlers                   | `null`                                  |
| H8  | Keyword only in the origin                      | `displayUrl` is the full URL            |
| H9  | Relative URL                                    | `displayUrl` is the URL as it is        |
| C9  | Type `/users`                                   | Card shows `Matches get /users`         |
| C10 | Type a name keyword                             | No hint                                 |
| C11 | Two handlers match, then the keyword is cleared | `... +1 more`, then no hint             |

### 4.3 Automated — regression

- Existing suites pass unchanged (`vitest run`), including `APIGroupHeader.test.tsx`.
- `lint` (both `tsc` projects and `eslint`) and `build` pass. No `any`.

### 4.4 Manual check in the browser (for you, before opening the PR)

Run the example app (e.g. `pnpm --filter <example> dev`) with the panel open.

| #   | Step                                                                                 | Expected                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Scenario tab with no saved scenarios                                                 | No search input; empty state as before                                                                                                                     |
| M2  | Save 3+ scenarios with different names and APIs, open Scenario tab                   | Search input appears above the cards, same look as the API tab's input                                                                                     |
| M3  | Type part of a scenario name in mixed case                                           | Matching cards only; the typed text stays as typed (not lower-cased)                                                                                       |
| M4  | Type part of a URL that only one scenario includes (e.g. `/users`)                   | That scenario is shown                                                                                                                                     |
| M5  | Type `post` / `delete`                                                               | Scenarios that include handlers with that method are shown                                                                                                 |
| M6  | Type `zzzz`                                                                          | "No scenarios match "zzzz"." message; header count unchanged                                                                                               |
| M7  | While filtered: Apply, Deactivate, Share, Delete, expand "Included Handlers Details" | Each action works on the right scenario                                                                                                                    |
| M8  | Expand a card, type a keyword that hides it, clear the keyword                       | Card comes back still expanded                                                                                                                             |
| M9  | Import a scenario while a keyword is set                                             | The imported scenario shows if it matches, is hidden if not                                                                                                |
| M10 | Reload the page                                                                      | Scenario keyword is empty; API tab keyword is still restored as before                                                                                     |
| M11 | API tab                                                                              | Same as before (placeholder, filtering, Reset clears it), plus the new clear button (M13)                                                                  |
| M12 | Small panel size                                                                     | Input fits the panel width; no horizontal scroll                                                                                                           |
| M13 | Type in either tab's search input, then click the `X` at the right end               | `X` appears only while there is text; one click empties the input and the list comes back; cursor stays in the input; long text does not run under the `X` |

Plan approved by morri.k on 2026-12-14 with the defaults above unchanged.

## 5. Execution Log

- First implemented in a clone of upstream `kakaoenterprise/mocking-gui` by mistake; moved to the user's fork as a patch (`scenario-search.patch`). Code is identical.
- `packages/mocking-gui/src/utils/scenario.ts` — new `filterScenariosByKeyword` (trimmed, case-insensitive match on name, description, and method / URL of each `configs` key via `getHandlerInfoFromKey`; empty keyword returns the input array; order preserved).
- `packages/mocking-gui/src/utils/scenario.test.ts` — U1–U10 (written first; 10 failed before the function existed).
- `packages/mocking-gui/src/components/common/SearchInput.tsx` — moved from `api-section/api-search/`; new optional `placeholder` and `aria-label` props, markup unchanged.
- `packages/mocking-gui/src/components/features/api-section/api-search/index.tsx` — imports the common `SearchInput`, passes the old placeholder. No `aria-label`, so the API tab's markup is unchanged.
- `packages/mocking-gui/src/components/features/scenario-section/saved-scenarios-list/index.tsx` — local `searchKeyword` state, memoized filter, input shown when `scenarios.length > 0` (placeholder "Search scenarios by name or API", `aria-label="Search saved scenarios"`), no-match message as a centred muted `<p>`.
- `packages/mocking-gui/src/components/features/scenario-section/saved-scenarios-list/SavedScenariosList.test.tsx` — new jsdom test, C1–C6. With the filter temporarily bypassed, 4 of 6 fail.
- Fork, during the manual check (user feedback on the showcase app):
  - Dropped `description` from `filterScenariosByKeyword` (§2). U4 flipped to "excluded" first and failed red, then the function changed.
  - `components/common/SearchInput.tsx` — clear button (`lucide-react` `X`, `type="button"`, `aria-label`/`title` "Clear search"), shown when `value !== ''`; refocuses the input via a ref.
  - `components/common/SearchInput.test.tsx` — new, S1–S3. `SavedScenariosList.test.tsx` — C7. S2, S3, C7 failed red before the button existed.
- PR #54 review (2026-12-15):
  - kep-mei-yo, placeholder: "by name or API" read as name-only. Changed to "Search scenarios by method, name or url", the same wording as the API tab's "Search APIs by method, name or url". No test asserts the placeholder text.
  - kep-ria-ang, sticky search input: the input scrolled away with the list while the API tab's search stays on top. Wrapped it in `sticky top-0 z-50 bg-panel py-1`, the same classes as the API tab's search bar; this reverses the "not sticky" default in §2. New test C8 (failed red first). Checked in headless Chrome on the showcase: scrolled to the bottom the bar sits at the top of the scroll area with cards passing under it; with Import open the bar stays below the Import box at the top and stays on top of it when scrolled (the element painted at the bar is the bar). Gate: lint exit 0; 30 files / 237 tests passed; build succeeded.
  - kep-ria-ang, API-only matches not visible on a collapsed card: the user chose the one-line hint over auto-expanding (auto-expanding makes the list long, and only one card can be expanded at a time). New `getScenarioMatchHint(scenario, keyword)` in `utils/scenario.ts` shares the matching helper with `filterScenariosByKeyword`; it returns `null` when the keyword is empty, the name matches, or no handler matches, and otherwise the first matching handler, a `displayUrl` and the count of other matches. `ScenarioCard` shows it under the date as `Matches POST /v1/checkout +N more` (`data-slot="scenario-match-hint"`, full method + URL in `title`).
    - `displayUrl` drops the origin when the keyword matched the method or the rest of the URL. In the first browser check the full URL was truncated in a 560px-wide viewport and hid the matched `checkout`; with the path only it fits. A keyword found only in the origin keeps the full URL; relative URLs are shown as they are.
    - Tests H1–H9 (unit) and C9–C11 (component), each run red first. Gate: lint exit 0 (0 warnings); 30 files / 249 tests passed; build succeeded.
    - Browser check in headless Chrome on the showcase: `/checkout` → `Matches POST /v1/checkout` on the two checkout scenarios, also untruncated at 560px; `mocking-gui.demo` → full URL with `+1 more` / `+2 more`; `brand` (name match) → no hint; no console errors.

## 6. Validation

Run in the upstream clone before the move; re-run in the fork after applying the patch.

| Gate  | Upstream clone                                                   | Fork (`kep-morri-k/mocking-gui`, branch `feat/scenario-search` on `c4d1441`) |
| ----- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Lint  | `pnpm lint` (both `tsc` projects + eslint) — exit 0              | exit 0                                                                       |
| Test  | `pnpm test` — 29 files, 232 tests passed (was 28 / 216; +16 new) | 29 files, 232 tests passed                                                   |
| Build | `pnpm build` — succeeded                                         | succeeded                                                                    |

- Fork run: patch applied with `git apply --index` (no conflicts; upstream `main` was still `c4d1441`), `pnpm install --frozen-lockfile`, then the three gates from `packages/mocking-gui`.
- After the description removal and the clear button: lint exit 0; test 30 files, 236 tests passed (+4: S1–S3, C7); build succeeded.
- Manual browser checks (§4.4): M1–M13 done by morri.k on the showcase app (`pnpm demo:dev`) on 2026-12-14 — passed.

## 7. Approval

| Item      | Value                                                                     |
| --------- | ------------------------------------------------------------------------- |
| Decision  | Approved — commit, push and open the PR                                   |
| Approver  | morri.k                                                                   |
| Time      | 2026-12-14                                                                |
| Rationale | Quality gate passed (lint, 236 tests, build); manual checks M1–M13 passed |
