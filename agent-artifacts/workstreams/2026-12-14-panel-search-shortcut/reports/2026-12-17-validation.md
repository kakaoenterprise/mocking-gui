# Validation: Panel Find (2026-12-17)

Branch `feat/panel-search-shortcut`, base `main` @ `4e3aa61`.

## Quality gates (packages/mocking-gui)

| Gate                                 | Result                                                                |
| ------------------------------------ | --------------------------------------------------------------------- |
| `pnpm lint` (tsc, tsc tests, eslint) | Pass, 0 errors, 0 warnings                                            |
| `pnpm test`                          | Pass, 35 files, 302 tests                                             |
| `pnpm build`                         | Pass. `::highlight(mocking-gui-find-*)` rules are in the bundled CSS. |

## New tests

| File                                       | Tests | Covers                                                                                                                                                                                                                                                  |
| ------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `utils/common/keyboard.test.ts`            | 15    | macOS/Windows modifiers, Korean IME (`ㄹ`), layouts, Shift/Alt, composition, Cmd/Ctrl+G, F3                                                                                                                                                             |
| `utils/common/textFinder.test.ts`          | 13    | case folding, overlap, limit, inline vs block joins, hidden/form/excluded nodes, ranges                                                                                                                                                                 |
| `utils/common/scrollRangeIntoView.test.ts` | 4     | centering, already visible, boundary, no layout API                                                                                                                                                                                                     |
| `components/common/PanelFindBar.test.tsx`  | 18    | open/focus, every tab, count, Enter/Shift+Enter wrap, IME Enter, Ctrl+G, self-exclusion, reselect, Escape + focus restore, query kept, live DOM refresh, no Highlight API, scrolling (first match, single match on Next/Previous, no scroll on refresh) |
| `components/MockingGUIPanel.test.tsx`      | 3     | panel `tabindex`, Ctrl+F inside opens the bar, Ctrl+F outside is left alone                                                                                                                                                                             |

jsdom has no CSS Custom Highlight API and no layout, so highlight painting and scrolling are stubbed in tests.

## Bug fix: single match did not scroll back into view

- Report: with one match ("tenant" in the showcase), scrolling the list away and clicking Previous/Next did not bring the match back.
- Root cause: scrolling ran in an effect keyed on `activeIndex`. With one match the index stays `0`, React bails out of the update, and the effect never runs.
- Fix: `usePanelFind` scrolls where the match is chosen (`step` and `search(true)`). The paint effect only paints. A refresh after a content change does not scroll.
- Reproduced and verified in headless Chrome 157 over CDP (script kept outside the repo): before the fix `scrollTop` stayed at 942 with the match at y=-400; after the fix Next and Previous both scroll it back into view (`inView: true`).
- The same run confirmed that `::highlight()` paints inside the Shadow DOM panel in Chrome and that the host page does not scroll.

## Manual checks (pending, user)

Dev server: `pnpm turbo watch dev --filter=showcase` at http://localhost:5173/.

- [x] Chrome (headless 157): highlights paint inside the Shadow DOM panel
- [ ] Safari, Firefox on macOS: highlights paint inside the Shadow DOM panel
- [ ] Chrome/Edge on Windows: Ctrl+F, Ctrl+G, F3
- [ ] Korean IME on: Cmd+F opens, Enter during composition does not jump
- [ ] Long API list: count updates while the list renders progressively, active match scrolls into view without moving the host page
- [ ] Dark mode: find bar and highlight contrast
