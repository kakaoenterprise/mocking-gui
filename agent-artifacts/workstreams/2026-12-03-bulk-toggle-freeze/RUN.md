---
version: 1.0.0
name: 'Bulk Active Toggle Freeze'
type: run
description: 'Group-level active toggle froze the browser for seconds with hundreds of APIs'
run_id: 2026-12-03-bulk-toggle-freeze
workflow: harness-dev-pipeline
size: light
status: completed
created_by: robin.bro
---

# RUN: Bulk Active Toggle Freeze

## 1. Background & Scope

- Report: with ~640 APIs in one group, flipping the group-level active switch blocks the browser for roughly 5–10 seconds.
- Cause: `APIGroupHeader` called `updateHandlerConfigs` once per handler, so one click became 640 store `set` calls. Every `set` re-ran the persist middleware (full `localStorage` serialization), the cookie sync subscriber and every row's store selectors. On the 1.0.5 base the cookie truncation path made this cost seconds; on upstream `main` the cookie rewrite (#47) had already removed most of it, leaving roughly 0.4s in the click handler.
- Scope: collapse the group toggle into a single store update. Cookie truncation logic is untouched.
- Second cause, found while profiling the fixed build: `APIList` subscribed to the whole `handlerConfigs` map even with the Active Only filter off, so its grouping memo re-ran on every config change and pushed `{ ...handler }` clones. Through `useDeferredValue` that produced a deferred second render in which every memoized row received a new prop object — all 640 rows rendered twice.

## 2. Decisions

- Add a dedicated `updateHandlersActive(handlerKeys, active)` action instead of batching inside the component, so draft mirroring and `activeScenarioId` recomputation stay in the store next to the single-handler action.
- Cookie sync logic is left untouched; the user chose the bulk action only. (Upstream has since replaced the truncation path this note originally referred to.)
- `APIList` subscribes to `handlerConfigs` only while Active Only is on, and passes the store's handler objects through without cloning. Added to this run after the browser measurement; chosen by the user over also virtualizing the list.
- No ADR: no architecture-level decision.

## 3. Execution Log

- `packages/mocking-gui/src/store/useHandlerStore.ts` — new `updateHandlersActive` action (one `set`; mirrors into existing draft entries; recomputes `activeScenarioId`).
- `packages/mocking-gui/src/store/types.ts` — action signature.
- `packages/mocking-gui/src/components/features/api-section/api-group/APIGroupHeader.tsx` — group switch calls the new action.
- `packages/mocking-gui/src/components/features/api-section/api-list/index.tsx` — conditional `handlerConfigs` subscription; no handler cloning.
- `packages/mocking-gui/src/components/features/api-section/api-group/APIGroupHeader.test.tsx` — new jsdom test: one click on the group switch is one store update.
- `packages/mocking-gui/src/store/useHandlerStore.test.ts` — added to the upstream file: single notification for 640 handlers, field preservation, draft mirroring, active scenario reset and retention.

## 4. Validation

The run started on a fork whose `main` was at 1.0.5. The pull request was then rebased onto upstream `main` (1.0.9), where the sync cookie had been rewritten (#47), and everything was measured again. The figures below are for upstream `main`; the 1.0.5 figures are kept at the end for the record.

Store-only benchmark, 640 Swagger handlers, Node with stubbed `window` / `localStorage` / `document.cookie` (no React, no real storage). The benchmark file was temporary and is not committed.

| Path                           | Toggle on / off | localStorage writes | Cookie writes |
| ------------------------------ | --------------- | ------------------- | ------------- |
| Before (640 per-handler set)   | 181–191ms       | 640                 | 639–640       |
| After (`updateHandlersActive`) | 0.3–0.7ms       | 1                   | 0–1           |

Browser measurement, 640 Swagger handlers, Vite dev server (React development build), headless Chrome CPU profile, group toggle clicked 4 times per build.

| Build         | Click → next paint | Main-thread task time | Script time   | Click handler | Deferred second render |
| ------------- | ------------------ | --------------------- | ------------- | ------------- | ---------------------- |
| Upstream main | 1,281–1,428ms      | 2,436–2,804ms         | 1,787–1,991ms | 405–452ms     | 227–249ms              |
| This change   | 859–936ms          | 1,236–1,369ms         | 675–763ms     | 2–3ms         | 0ms                    |

- Test: `vitest run` — 28 files, 216 tests passed. New: five store tests for `updateHandlersActive`, and a jsdom component test that clicks the group switch and expects a single store update (it fails against the previous header with 3 updates for 3 handlers).
- Lint: `tsc --noEmit && tsc --noEmit -p tsconfig.test.json && eslint .` — no errors or warnings.
- Build: `tsc && vite build` — succeeded.
- Review: independent code-reviewer passes on both changes — approve, low findings only.
- Active Only filter, scripted in headless Chrome against the 1.0.5 base and the fixed build: identical results (640 rows → one row deactivated → filter on shows 639 → another deactivated shows 638 → filter off shows 640 with "638 / 640 Active"). Not re-run after the rebase.
- Not covered by automated tests: the `APIList` change (the removed second render is only shown by the profile).

Earlier figures on the 1.0.5 base, where the old cookie truncation path dominated: store-only 3,789ms → 15.6ms per toggle; browser click → next paint 3,954–4,086ms → 670–695ms. The user's own Chrome showed 3,544–3,624ms before and 584–728ms after the store fix on that base.

## 4.1 Follow-up (out of scope)

- Click → next paint stays around 0.9s. It is the single unavoidable render of all 640 rows (each with Select, Switch and Collapsible) plus style recalculation and paint, followed by roughly 0.4s of post-paint effects. Rendering only the visible rows (list virtualization) is the remaining lever; its effect has not been measured.

## 5. Approval

| Item      | Value                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| Decision  | approved                                                                                                       |
| Approver  | robin.bro                                                                                                      |
| Time      | 2026-12-03                                                                                                     |
| Rationale | Before/after confirmed by the user in a browser. Kept the two store actions separate; virtualization deferred. |
