---
version: 1.0.0
name: 'Panel Search Shortcut'
type: run
description: 'Cmd+F (macOS) / Ctrl+F (Windows, Linux) focuses the panel search input while focus is inside the panel'
run_id: 2026-12-14-panel-search-shortcut
workflow: harness-dev-pipeline
size: light
status: implemented
created_by: kep-morri-k
---

# RUN: Panel Search Shortcut

## 1. Background & Scope

- Request: while focus is inside the Mocking GUI panel, the platform find shortcut (macOS `Cmd+F`, Windows/Linux `Ctrl+F`) should search inside the panel instead of opening the browser find bar.
- Base: `main` @ `4e3aa61` (same as upstream `main`, re-checked 2026-12-17). Branch: `feat/panel-search-shortcut`.
- Scenario search (#54) is merged. The API tab and the Scenario tab now both use `components/common/SearchInput.tsx`.

## 2. Findings (current code on `main`)

| Topic          | Finding                                                                                                                                | Impact                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Rendering      | Panel renders inside an open Shadow DOM (`ShadowRootPortal`). `document.activeElement` is the shadow host when focus is inside.        | Do not use `document.activeElement` to detect panel focus.                                                 |
| Event delivery | React portals register listeners on the portal container (shadow mount). `ScenarioDraftBar` already uses `onKeyDown` inside the panel. | `onKeyDown` on the panel root works. Radix portaled content (Select) still bubbles through the React tree. |
| Focus          | `Card` (panel root) is not focusable. Clicking text or blank space moves focus to `body`.                                              | Need `tabIndex={-1}` on the panel root, or the shortcut only works after clicking an input or button.      |
| Tabs           | `TabsContent` has no `forceMount`, so inactive tabs are unmounted.                                                                     | Only the active tab's search input is in the DOM.                                                          |
| Search input   | `common/SearchInput.tsx` is shared by the API tab and the Scenario tab. It keeps an internal ref and does not forward one.             | One marker attribute on its `Input` covers both tabs.                                                      |
| Scenario tab   | The scenario `SearchInput` renders only when `scenarios.length > 0`.                                                                   | With no saved scenarios the shortcut falls back to the browser find bar.                                   |
| Editors        | No embedded code editor (CodeMirror, Monaco) owns `Cmd+F` inside the panel.                                                            | No conflict to resolve.                                                                                    |

## 3. Design Options

### Option A: Panel root `onKeyDown` + DOM marker (recommended)

- Add `tabIndex={-1}` and `onKeyDown` to the panel `Card`, plus `outline-none` so focus does not draw a ring.
- Mark the search input with `data-panel-search-input`.
- On the shortcut: `e.currentTarget.querySelector<HTMLInputElement>('[data-panel-search-input]')`. If found, `preventDefault()`, `stopPropagation()`, `focus()`, `select()`. If not found (Swagger, Setting tabs), do nothing so the browser find bar still opens.
- Pros: about 20 lines, no new context or store state, and any future search input opts in with one attribute.
- Cons: the panel and the input are linked by a string attribute (export it as a constant).

### Option B: Ref registry through context

- A `PanelSearchContext` with `registerSearchInput(tab, ref)`. `SearchInput` registers itself and the panel focuses `refs[activeTab]`.
- Pros: explicit React data flow. Cons: more code and a context provider for a single behavior.

### Option C: Store-driven focus request

- `usePanelStore` gets a `searchFocusNonce`, and `SearchInput` focuses in an effect when it changes.
- Cons: persisted store plus effect-driven focus for a UI-only event. Not recommended.

## 4. Shortcut Detection Details

- Platform: `navigator.userAgentData?.platform ?? navigator.platform`, matching `/mac|iphone|ipad/i`. Evaluate it inside the handler for SSR safety.
- macOS: `metaKey && !ctrlKey`. Others: `ctrlKey && !metaKey`. Do not take `Ctrl+F` on macOS, because it is the Emacs-style "forward one character" key in text inputs.
- Key: `e.code === 'KeyF' || e.key.toLowerCase() === 'f'`. `e.code` covers the Korean IME, where `e.key` can be `ㄹ`. `e.key` covers non-QWERTY layouts.
- Exclude `shiftKey`, `altKey`, and `e.nativeEvent.isComposing`.
- Put this in a pure function such as `utils/keyboard.ts` → `isFindShortcut(event, isMac)` so it is easy to unit test.

## 5. Behavior Spec (proposal)

1. When focus is in the panel and the active tab has a search input, the shortcut focuses that input and selects its text. The browser find bar does not open.
2. When focus is already in the search input, the shortcut selects the text again, like a browser find bar.
3. When the active tab has no search input, the event is not handled and the browser find bar opens.
4. When focus is outside the panel, the event is not handled.
5. `stopPropagation()` keeps host-app bubble-phase `Cmd+F` handlers from firing. Host capture-phase listeners on `window`/`document` still run first; this is accepted.

## 6. Open Decisions

- ~~Scope against `feat/scenario-search`~~: resolved. #54 is merged, so this branch covers the API and Scenario tabs.
- Behavior on Swagger/Setting tabs: fall back to the browser find bar (proposed), or switch to the API tab and focus its search.
- Whether to auto-focus the panel root when the panel opens. Without it, the shortcut only works after the user clicks inside the panel.

## 7. Planned Validation

- Unit: `isFindShortcut` for the macOS/Windows/IME/modifier matrix.
- Component (Vitest + Testing Library): firing `keydown` inside the panel focuses the input and calls `preventDefault`. On a tab without search the event is left alone. Outside the panel nothing happens.
- Manual: Chrome, Safari, Firefox on macOS, Chrome/Edge on Windows, with the Korean IME on.
- Gates: `pnpm lint`, `pnpm test`, `pnpm build`.

## 8. Revised Requirement (2026-12-17): find in panel, on every tab

The user wants the shortcut to work like the browser find bar (`Cmd+F` / `Ctrl+F`) on every tab, not only to focus the list filter. Sections 3 to 6 describe the older "focus the filter input" scope.

### Feasibility

- Web pages cannot open or scope the browser's own find bar. `window.find()` is non-standard and has no UI. A custom find bar inside the panel is needed.
- Highlighting: CSS Custom Highlight API (`CSS.highlights`, `new Highlight(...ranges)`, `::highlight(name)`). It does not change the DOM, so React-managed nodes are safe and a MutationObserver will not loop on our own changes. Support: Chrome 105+, Safari 17.2+, Firefox 140+. The `::highlight()` rules must be in the shadow-root stylesheet. Shadow DOM behavior, Safari in particular, needs a manual check.
- Matching: walk visible text nodes under the panel root with a `TreeWalker`, skip the find bar subtree and hidden elements (`checkVisibility()`), join text with an offset map so a match can span `<span>` boundaries, then build `Range`s. Case-insensitive.
- Live content: progressive API list rendering (`api-list/index.tsx`, +50 items every 50 ms), filters, toggles. A debounced `MutationObserver` on the panel root recomputes matches and keeps the active index close to its previous position.
- Scrolling: scroll the `CardContent` container manually using `range.getBoundingClientRect()`, so the host page does not scroll.

### Same as the browser

- Finds only rendered text: inactive tabs are unmounted, and collapsed Radix `Collapsible` content is unmounted. The browser find bar behaves the same.
- Keys: `Cmd/Ctrl+F` opens the bar or selects its text, `Enter` / `Shift+Enter` and `Cmd+G` / `Shift+Cmd+G` (`F3` / `Ctrl+G` on Windows) step through matches, `Esc` closes the bar, clears highlights, and returns focus.
- UI: query input, `n / total`, previous / next / close buttons.

### Different from the browser

- Works only while focus is inside the panel. Outside the panel the browser find bar opens as before.
- Text inside `<input>` / `<textarea>` values is not searched (the Highlight API cannot paint inside form controls).
- Browsers without the Highlight API get count and scrolling only, with no paint.

### Planned files

- `utils/common/keyboard.ts`: `isFindShortcut`, `isFindNextShortcut`.
- `utils/common/textFinder.ts`: pure text index and match functions (unit tested in jsdom).
- `hooks/usePanelFind.ts`: state, observer, highlight registry, scrolling.
- `components/common/PanelFindBar.tsx` plus `::highlight()` styles.
- `MockingGUIPanel.tsx`: `tabIndex={-1}`, `onKeyDown`, render the find bar.

## 9. Decisions and Implementation (2026-12-17)

- User decisions: keep the API and Scenario list filters as they are and add the find bar next to them. Browsers without the Highlight API get the match count and scrolling only.
- Not auto-focusing the panel when it opens (left out to avoid stealing focus from the host app). The shortcut works after the user clicks or tabs into the panel.
- Files:
  - `src/utils/common/keyboard.ts`: `getFindKeyAction`, `isMacPlatform`
  - `src/utils/common/textFinder.ts`: `buildTextIndex`, `findMatches`, `toRange`
  - `src/utils/common/scrollRangeIntoView.ts`: scrolls only containers inside the panel
  - `src/hooks/usePanelFind.ts`: state, MutationObserver refresh, highlight painting, focus restore
  - `src/components/common/PanelFindBar.tsx`, `src/constants/find.ts`
  - `src/components/MockingGUIPanel.tsx`: `ref`, `tabIndex={-1}`, `onKeyDown`, `outline-none`, find bar
  - `src/styles/index.css`: `::highlight(mocking-gui-find-match)`, `::highlight(mocking-gui-find-active)`
- `HighlightRegistry` has no `set`/`delete` types without `lib.dom.iterable`, so the hook narrows it to `Pick<Map<string, Highlight>, 'set' | 'delete'>` instead of changing the shared tsconfig.

Validation results: `reports/2026-12-17-validation.md`.
