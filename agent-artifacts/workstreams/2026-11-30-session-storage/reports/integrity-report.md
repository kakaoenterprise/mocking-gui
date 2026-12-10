---
version: 1.0.0
name: 'Phase 3 무결성 검증 보고 — 탭 단위 handler 상태(sessionStorage)와 세션 ID'
type: report
run_id: 2026-11-30-session-storage
phase: 3
status: awaiting_approval
verdict: pass_with_conditions
description: 'Lint·Vitest·Build가 Node 26.13.0·22.23.4에서 모두 통과(34 파일·270 테스트)하였고 AC1–AC22를 충족한다. Chromium headless shell을 CDP로 직접 구동하여 M1·M3·M5, legacy 이관, applyScenario, 저장소 실패 경로를 실측하였다(31 통과·0 실패). 차단 결함은 없으며 Firefox·Safari 수동 확인과 Chromium에서 자동화할 수 없는 항목이 잔여 조건이다.'
---

# Phase 3 무결성 검증 보고 — 탭 단위 handler 상태와 세션 ID

- 기준: `feat/session-storage` 작업 트리(미커밋), `spec.md` AC1–AC22·M1–M6, ADR-0014·0015
- 담당: testing-specialist
- 검증일: 2026-11-30
- 실행 절차·환경: `executions/phase3-verification.md`

## 1. 판정

**PASS (조건부)**

| 구분             | 결과                                                                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 품질 게이트      | Lint·Vitest·Build 모두 exit 0 (Node 26.13.0, 22.23.4)                                                                                                                            |
| 수용 기준        | AC1–AC22 충족. U 항목은 테스트로 입증, M 항목은 Chromium에서 실측                                                                                                                |
| 결함             | High·Medium 없음. Low 1건(showcase 예제), Info 4건                                                                                                                               |
| 코드·테스트 변경 | 단위 테스트 2건 추가. 라이브러리·예제 소스 변경 없음                                                                                                                             |
| 잔여 조건        | Firefox·Safari 수동 확인(M1–M6). Chromium에서도 자동화하지 못한 항목: 실제 「탭 복제」 명령, 닫은 탭 다시 열기, bfcache 복귀, LAN http(비보안 컨텍스트), M6(next-app-router SSR) |

잔여 조건은 브라우저 구현 차이를 확인하는 절차이며, 단위 테스트와 Chromium 실측에서 반례는 없었다. Phase 4에서 릴리스 노트를 확정하기 전에 수행할 것을 권고한다.

## 2. 품질 게이트

`packages/mocking-gui`에서 실행하였다.

| 명령                                                                             | Node 26.13.0 (로컬 기본)        | Node 22.23.4 (`.nvmrc`, CI 기준) |
| -------------------------------------------------------------------------------- | ------------------------------- | -------------------------------- |
| `pnpm lint` (`tsc --noEmit` → `tsc --noEmit -p tsconfig.test.json` → `eslint .`) | exit 0                          | exit 0                           |
| `pnpm test` (`vitest run`)                                                       | exit 0, 34 파일·270 테스트 통과 | exit 0, 34 파일·270 테스트 통과  |
| `pnpm build` (`tsc && vite build`)                                               | exit 0                          | exit 0                           |
| `pnpm test:coverage`                                                             | exit 0, 270 테스트 통과         | 미실행                           |

Phase 2 보고의 268 테스트 대비 증가분 2건은 이번 단계에서 추가한 테스트이다(§5). 테스트 추가 전 상태에서도 두 Node 버전 모두 34 파일·268 테스트가 통과하였다.

### 2.1 보조 게이트

| 검사                                                         | 결과                                                                                                                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| showcase `pnpm exec tsc --noEmit -p tsconfig.json`           | exit 0                                                                                                                                                                                               |
| showcase `pnpm exec eslint .` (`lint` script의 `--fix` 제외) | exit 0, 출력 없음                                                                                                                                                                                    |
| showcase `pnpm --filter showcase build`                      | exit 0                                                                                                                                                                                               |
| `pnpm docs:build` (루트, VitePress)                          | exit 0                                                                                                                                                                                               |
| `prettier --check` (변경·신규 파일 전체, 추가 테스트 포함)   | 통과                                                                                                                                                                                                 |
| 신규·수정 테스트 파일 타입 검사                              | exit 0. `tsconfig.test.json`이 `src/api`·`src/__tests__`만 포함하므로 scratchpad의 임시 설정으로 12 파일을 검사하였다(`--listFilesOnly`로 포함 확인)                                                 |
| 신규 코드 `any`                                              | 없음                                                                                                                                                                                                 |
| 라이브러리 소스의 맨 전역 Web Storage 참조                   | 없음. 모든 접근이 `resolveWebStorage`를 경유한다. 유일한 직접 참조는 브라우저 안에서 실행되는 `applyScenario` init script의 `window.sessionStorage`이다                                              |
| 빌드 산출물                                                  | `experimental.js`·`.cjs`의 init script가 `window.sessionStorage.setItem`을 호출한다. `new BroadcastChannel`은 `browser.js`의 함수 내부 1곳에만 있다. 어떤 entry도 `getSessionId`를 export하지 않는다 |
| 기존 entry surface 테스트                                    | `experimental.surface.test.ts`는 주석 1줄만 변경되었고, 다른 entry surface 테스트와 `state.roundtrip.test.ts`·`cookie.test.ts`는 변경 없이 통과                                                      |

### 2.2 커버리지 (Node 26.13.0)

| 파일                                         | Stmts | Branch | 미포함 줄                                   |
| -------------------------------------------- | ----- | ------ | ------------------------------------------- |
| `src/store/persistStorage.ts`                | 97.67 | 94.73  | 125-127 (panel 어댑터 `removeItem`)         |
| `src/utils/browser/session.ts`               | 98.9  | 92.98  | 144-145 (닫힌 채널 `postMessage` 예외 흡수) |
| `src/utils/browser/webStorage.ts`            | 96.72 | 88.88  | 59-60 (`removeItem` 예외 흡수)              |
| `src/utils/common/id.ts`                     | 100   | 100    | —                                           |
| `src/api/scenario/adapter.ts`·`serialize.ts` | 100   | 100    | —                                           |

Node 26.13.0의 테스트 로그에는 `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided`가 8회(워커 프로세스별) 출력되고 Node 22.23.4에서는 출력되지 않는다. 1.0.9와 같은 zustand 기본값 평가에서 발생하며(§4.2 I-4) 테스트 결과에는 영향이 없다.

## 3. 수용 기준 추적

테스트가 기준의 대상·조건·부정 조건을 실제로 검증하는지 판단하였다. 핵심 테스트는 구현에 결함을 일시 주입하는 변이 검사로 검출력을 확인하였다(§3.1). 「실측」 열은 §6의 Chromium 확인 결과이다.

| AC   | 근거 테스트                                                                                                                                               | 검증 적정성                                                                                                                 | 실측                                                                                    | 판정                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| AC1  | `persistStorage.test.ts` "writes to sessionStorage and never to localStorage", `useHandlerStore.storage.test.ts` "writes the envelope to sessionStorage…" | envelope 전체(`state` 3필드·`version: 0`)와 localStorage 부재를 함께 단언한다                                               | 패널 스위치 클릭 → sessionStorage 갱신, localStorage 키 없음                            | 충족                                 |
| AC2  | `useHandlerStore.storage.test.ts` "restores handler configs, scenarios and the active scenario on reload"                                                 | 모듈을 새로 평가하여 같은 저장소에서 3필드 복원을 확인한다                                                                  | 두 탭 새로고침 후 각자 설정 유지                                                        | 충족                                 |
| AC3  | `persistStorage.test.ts` "keeps two documents…apart", `useHandlerStore.storage.test.ts` "does not share state between tabs…"                              | 단위 테스트는 `window.sessionStorage` 교체로 문서를 모사한다. 실제 격리는 브라우저 보장이므로 실측이 주된 근거이다          | 탭 A·B 상호 무영향. 같은 요청 `/v1/search`가 A(off)에서 passthrough, B(on)에서 mock 200 | 충족 (Firefox·Safari 대기)           |
| AC4  | `useHandlerStore.storage.test.ts` "keeps using localStorage MOCKING_GUI_PANEL…", `persistStorage.test.ts` "reads and writes the same localStorage key"    | 키·envelope 동일성과 sessionStorage 미사용을 단언한다                                                                       | —                                                                                       | 충족                                 |
| AC5  | 두 파일의 legacy 이관 테스트                                                                                                                              | 부팅 상태, sessionStorage 동일 문자열, localStorage 삭제를 모두 단언한다. 변이 V4 검출                                      | 1.0.9 형식 값 주입 후 첫 탭이 이어받고 키 삭제                                          | 충족                                 |
| AC6  | 두 파일의 "starts the next new … from defaults"                                                                                                           | 이관 이후 빈 세션의 기본값 기동을 확인한다                                                                                  | 다음 새 탭이 데모 기본값                                                                | 충족                                 |
| AC7  | 두 파일의 "leaves/ignores the legacy value…"                                                                                                              | 세션 값 우선과 legacy 보존을 함께 단언한다                                                                                  | 세션 값이 있는 탭은 새 localStorage 값을 무시하고 보존                                  | 충족                                 |
| AC8  | 비 JSON 2건, version 불일치 2건                                                                                                                           | 삭제·무예외·기본값, version 불일치의 `console.error` 1회를 단언한다                                                         | 비 JSON 값 삭제, 예외 없음(showcase 측 영향은 F-1)                                      | 충족                                 |
| AC9  | `useHandlerStore.storage.test.ts` "boots a 1.x state holding type 'Swagger' entries…" (공용 fixture)                                                      | 이관 경로로 기동한 뒤 `setupInitialState`의 재분류 결과까지 비교한다                                                        | —                                                                                       | 충족                                 |
| AC10 | `persistStorage.test.ts` 4건, `webStorage.test.ts` SecurityError, `useHandlerStore.storage.test.ts` 2건                                                   | 무예외, 경고 1회, legacy 보존을 각각 단언한다. 변이 V4·V6 검출                                                              | sessionStorage 차단·용량 초과 모사에서 패널 동작, 경고 1회, 예외 0                      | 충족 (localStorage 차단은 I-1)       |
| AC11 | `serverEnvironment.test.ts` 3건(1건 추가)                                                                                                                 | 전역 대역 spy로 미호출과 무경고를 단언한다. 추가 테스트로 `resolveWebStorage` 자체의 `window` 전용 계약을 검증한다(변이 V5) | —                                                                                       | 충족                                 |
| AC12 | `session.test.ts` 3건(1건 추가)                                                                                                                           | 첫 발급 형식·저장, 새로고침 유지. 추가 테스트로 다른 ID 문서가 살아 있는 일반 조건을 검증한다(변이 V1)                      | 첫 부팅 UUID v4, 다른 탭이 열린 상태의 새로고침·같은 탭 이동에서 ID 유지                | 충족 (닫은 탭 다시 열기 대기)        |
| AC13 | `session.test.ts` "re-issues only in the duplicated tab…", "answers a probe…through the real channel adapter"                                             | 복제 측 재발급과 원본 불변을 함께 단언한다. 변이 V2 검출                                                                    | opener 유지 `window.open` 사본이 재발급, 원본 ID 불변                                   | 충족 (실제 「탭 복제」 대기)         |
| AC14 | `session.test.ts` 동시 부팅 2건                                                                                                                           | 원본 생존·원본 종료 두 경우를 모두 검증한다                                                                                 | `window.open` 2회 동시 → ID 3개 모두 상이, 원본 불변                                    | 충족                                 |
| AC15 | `session.test.ts` 채널 없음·`BroadcastChannel` 부재·생성자 예외·pagehide/pageshow 2건                                                                     | 무예외 발급과 채널 종료·재probe를 단언한다                                                                                  | headless shell이 bfcache를 비활성화하여 미확인                                          | 충족 (bfcache 실브라우저 대기)       |
| AC16 | `id.test.ts` 대체 경로 3건, `useHandlerStore.test.ts` "saves with a UUID v4 id when crypto.randomUUID is unavailable"                                     | 경로별 고정값으로 v4 비트 처리까지 검증한다                                                                                 | 비보안 컨텍스트 미실측                                                                  | 충족 (LAN http 대기)                 |
| AC17 | `state.roundtrip.test.ts`·`cookie.test.ts` 무수정 통과, entry surface 테스트, `session.test.ts` "never writes the ID into a cookie"                       | 쿠키 형식 불변과 export 목록 불변을 기존 테스트가 고정한다                                                                  | 8개 ID가 요청 866건의 URL·헤더·본문과 `document.cookie`에 없음                          | 충족                                 |
| AC18 | `useSetupMockingGUIWorker.test.tsx`, `session.test.ts` import·idempotent 2건, `serverEnvironment.test.ts`                                                 | import 후 0회, StrictMode·재mount 후 1회를 단언한다. 변이 V7 검출                                                           | —                                                                                       | 충족                                 |
| AC19 | `serialize.test.ts` "produces byte-for-byte the 1.0.9 key and value", `adapter.test.ts` origin 일치·불일치                                                | 1.0.9 출력 리터럴 비교, sessionStorage 기록·localStorage 미기록을 단언한다. 변이 V8 검출                                    | 빌드 산출물의 `applyScenario`로 두 탭 모두 시나리오 active, origin 불일치 시 미기록     | 충족                                 |
| AC20 | `useHandlerStore.storage.test.ts` "activates a scenario a test harness still seeds into localStorage"                                                     | 이관 경로로 시나리오가 active가 되고 legacy 키가 삭제됨을 단언한다                                                          | 세션 값이 있는 탭은 무시, 다음 빈 세션이 소비                                           | 충족                                 |
| AC21 | M5                                                                                                                                                        | —                                                                                                                           | 첫 방문 30개 중 13개 handler 활성, 스위치 조작이 mock 응답에 반영, 새 탭 데모 기본값    | 충족 (Chromium. Firefox·Safari 대기) |
| AC22 | CI 게이트                                                                                                                                                 | §2                                                                                                                          | —                                                                                       | 충족                                 |

AC21의 「preview 반영」은 화면 DOM이 아니라 같은 탭에서 보낸 요청의 응답 변화(passthrough → mock 200)로 확인하였다.

### 3.1 변이 검사

구현 파일을 scratchpad에 백업하고 결함 1개를 주입한 뒤 관련 테스트를 실행하고 원복하였다. 원복은 `cmp`로 바이트 단위 일치를 확인하였다.

| ID  | 주입한 결함                                             | 결과                                                                                              |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| V1  | `handleMessage`의 sid 일치 검사 제거                    | 추가 전: 전부 통과(미검출). 추가 후: 신규 AC12 테스트 1건 실패                                    |
| V2  | 자신에게 오지 않은 `taken`에도 재발급                   | 2건 실패                                                                                          |
| V3  | 새로 발급한 ID도 probe                                  | 8건 실패                                                                                          |
| V4  | 세션 기록 실패 시에도 legacy 삭제                       | 3건 실패                                                                                          |
| V5  | `resolveWebStorage`가 `window` 대신 `globalThis`를 참조 | 추가 전: 전부 통과(어댑터·세션 모듈의 `window` 재검사가 가림). 추가 후: 신규 AC11 테스트 1건 실패 |
| V6  | 저장 실패 경고를 매번 출력                              | 4건 실패                                                                                          |
| V7  | hook 모듈 import 시 `ensureSessionIdentity()` 호출      | 1건 실패                                                                                          |
| V8  | init script가 localStorage에 기록                       | 1건 실패                                                                                          |

## 4. 코드 리뷰

대상: `src/utils/browser/webStorage.ts`, `src/store/persistStorage.ts`, `src/utils/browser/session.ts`, `src/utils/common/id.ts`, `store/useHandlerStore.ts`·`store/usePanelStore.ts`·`hooks/useSetupMockingGUIWorker.ts`·`api/scenario/*` 변경분.

### 4.1 확인 결과

| 항목                                   | 결과                                                                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| zustand 4.5.7 persist와 사용자 storage | `createJSONStorage`는 팩토리를 persist 생성 시 1회 호출한다(`node_modules/zustand/esm/middleware.mjs:248-256`). 어댑터가 저장소를 호출마다 해석하므로 테스트·호스트가 나중에 설치한 `window`도 반영된다                                                            |
| 동기 hydrate                           | 어댑터 `getItem`이 문자열을 동기로 반환하므로 `toThenable`(`:278`) 경로에서 hydrate가 모듈 평가 중에 끝난다(`:496`). 이관도 같은 시점에 끝나며 showcase 시드 → 동적 import 순서가 유효하다(실측으로 확인)                                                          |
| hydrate 후 기록                        | hydrate는 원래 `set`을 쓰므로 `setItem`을 부르지 않는다. 이관한 원문은 첫 store 갱신(`setupInitialState`)까지 sessionStorage에 그대로 있으며 문제없다                                                                                                              |
| 손상된 세션 값                         | `JSON.parse` 예외는 `toThenable`이 흡수하여 `onRehydrateStorage` 오류 경로로 가고 store는 기본값이다. 1.0.9와 동일                                                                                                                                                 |
| version 불일치                         | `migrate`가 없으므로 `console.error` 후 기본값이다(`:498-508`). AC8과 일치                                                                                                                                                                                         |
| legacy 이관 순서                       | 세션 기록 성공 후에만 legacy를 삭제한다(`persistStorage.ts:78-83`). 기록 실패 시 이 문서에서만 사용하고 경고는 어댑터당 1회이다. legacy 읽기 예외는 값 없음으로 처리된다                                                                                           |
| 세션 ID 프로토콜                       | 응답은 자기 sid와 같은 probe에만, 재발급은 `to`가 자신이고 sid가 같은 `taken`에만 일어난다(`session.ts:95-104`). 원본은 probe를 보내지 않으므로 재발급하지 않는다. 동시 복제(AC14), 원본 종료 후 동시 복제, 늦은 응답(원본 freeze)은 모두 결국 유일성으로 수렴한다 |
| 경합                                   | 원본이 bfcache에서 복귀하면서 사본이 같은 ID로 부팅하거나, 원본 새로고침과 사본 부팅이 겹치면 두 문서가 모두 재발급한다. 결과 ID는 서로 다르며 L4(결국 유일성) 범위 안이다                                                                                         |
| bfcache                                | `pagehide`에서 채널을 닫고 `persisted` `pageshow`에서 저장값을 다시 읽어 probe한다. 같은 탭의 다른 문서가 ID를 바꾼 경우 그 값을 따른다                                                                                                                            |
| SSR 안전                               | 신규 모듈에 import 시점 부수효과가 없다. 저장소 접근은 `typeof window` 가드 뒤에만 있고, 어댑터와 `ensureSessionIdentity`가 가드를 한 번 더 둔다. `BroadcastChannel`은 mount effect에서만 생성된다                                                                 |
| 타입                                   | `any` 없음. 메시지는 `isSessionMessage` type guard로 좁히며 단언은 `Record<string, unknown>` 1곳뿐이다                                                                                                                                                             |

### 4.2 지적 사항

| ID  | 심각도      | 위치                                                                | 시나리오                                                                                                                                                                                                                                                                        | 조치                                                                                                                                                                              |
| --- | ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-1 | Low         | `examples/showcase/src/mocks/seedDefaults.ts:34`                    | localStorage에 `MOCKING_GUI_HANDLERS`가 있으면 내용과 무관하게 데모 시드를 생략한다. 값이 JSON이 아니거나 version이 0이 아니면 라이브러리가 그 값을 버리므로 첫 탭의 handler가 모두 off로 기동한다(실측: 활성 0개, 정상 시드 13개). 라이브러리 AC8은 충족                       | 미수정(예제 코드, Phase 2 구현 선택 §6.1). JSON이면서 `version === 0`일 때만 생략하도록 바꿀지 Phase 4에서 결정                                                                   |
| I-1 | Info (외부) | MSW 2.12.10 `lib/core/utils/cookieStore.mjs`의 `CookieStore` 생성자 | MSW가 import 시 `localStorage`를 try/catch 없이 참조한다. localStorage가 차단된 문서(사이트 데이터 차단, sandbox iframe)에서는 앱 import가 SecurityError로 실패하며 mocking-gui 코드까지 도달하지 않는다(실측). 1.0.9도 동일                                                    | `executions/phase2-implementation.md` §7.2의 「저장소 차단 시 패널 동작 유지」 기대는 sessionStorage 단독 차단·용량 초과에서만 성립한다. troubleshooting 기재 여부는 Phase 4 판단 |
| I-2 | Info        | `src/utils/browser/session.ts:154`, `:165`                          | 한 문서에 라이브러리 사본이 2개 번들되면(dual package, micro-frontend) 각 싱글턴이 상대의 probe에 응답하여 매 부팅마다 두 ID가 모두 재발급된다. 그 구성에서는 새로고침 후 ID 유지(AC12)가 성립하지 않는다. 분석 결과이며 실측하지 않음                                          | L6의 지원 범위 문구를 「탭당 boundary·라이브러리 인스턴스 1개」로 확장할 것을 권고                                                                                                |
| I-3 | Info        | `docs/guide/usage/gui-guide.md:71`                                  | 「shared by every tab」은 실시간 동기화로 읽힐 수 있다. panel store는 `storage` 이벤트를 구독하지 않으므로 다른 탭의 변경은 새로고침 후에 반영된다                                                                                                                              | Phase 4 문구 검토                                                                                                                                                                 |
| I-4 | Info (기존) | `node_modules/zustand/esm/middleware.mjs:440`                       | 사용자 `storage`를 지정해도 zustand가 기본값 `createJSONStorage(() => localStorage)`를 평가한다. Node 25+ SSR에서 프로세스당 1회 ExperimentalWarning이 출력되고, 브라우저에서 localStorage가 차단되면 getter 예외를 zustand가 흡수한다. Phase 2 K1과 같은 내용이며 1.0.9와 동일 | 조치 없음                                                                                                                                                                         |

ADR-0014가 경고 문구 「panel state will not survive a reload」를 그대로 규정하므로 handler store 경고 문구는 지적하지 않았다.

## 5. 테스트 변경

라이브러리·예제 소스는 변경하지 않았다.

| 파일                                  | 추가 테스트                                                                 | 보완한 공백                                                                                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/utils/browser/session.test.ts`   | "keeps the ID across a reload while tabs holding other IDs are open (AC12)" | 기존 새로고침 테스트에는 다른 문서가 없었다. 실제 조건(다른 ID의 탭이 열려 있음)에서 응답·재발급이 없음을 검증하며, 기존 테스트로 검출되지 않던 변이 V1을 검출한다                 |
| `src/store/serverEnvironment.test.ts` | "resolves no storage even though Node defines the globals (AC11)"           | `resolveWebStorage`의 `window` 전용 계약을 node 환경에서 직접 검증한다. vitest jsdom 환경은 `window === globalThis`라 jsdom 테스트로는 구분되지 않고, 상위 가드가 변이 V5를 가렸다 |

## 6. 실브라우저 확인

Chrome for Testing 153.0.8010.12 headless shell(Playwright 캐시 build 1243)을 Node 26 스크립트에서 CDP로 직접 구동하였다. 대상은 현재 `dist`를 쓰는 showcase dev server(Vite 5.4.21, `127.0.0.1:5199`)이다. Playwright 패키지는 설치하지 않았다(sandbox에서 npm registry 응답 없음, 매니페스트 변경 금지). 결과는 31 통과·0 실패·관찰 8건이다.

### 6.1 실측 결과

| 범주                           | 절차                                                                                                                                                                  | 결과                                                                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 첫 방문 (AC1·AC12·AC21)        | 새 탭으로 showcase 접속                                                                                                                                               | UUID v4 ID 발급, envelope `version: 0`이 sessionStorage에 기록, localStorage 키 없음, 30개 중 13개 handler 활성                                                        |
| UI 조작 기록 (AC1)             | shadow root 안의 handler 스위치 클릭                                                                                                                                  | 11개 키 변경이 sessionStorage에 기록                                                                                                                                   |
| 탭 격리 (AC3·M1)               | 두 번째 새 탭 부팅 → 각 탭에서 다른 스위치 조작                                                                                                                       | B는 데모 기본값으로 시작, A 저장값 무변경, B 변경은 B에만 기록. `/v1/search` 응답이 A에서 passthrough(`Failed to fetch`), B에서 `200 application/json`                 |
| 새로고침 (AC2·AC12·M4)         | 두 탭 새로고침                                                                                                                                                        | 각 탭의 설정과 세션 ID 유지                                                                                                                                            |
| 같은 탭 이동 (spec §3)         | `?nav=1`로 새 문서 이동                                                                                                                                               | 세션 ID·상태 유지                                                                                                                                                      |
| 복사 탭 (AC13·M2·M3)           | opener를 유지한 `window.open(location.href)`                                                                                                                          | 사본이 A의 변경 상태를 복사해 시작, 사본 ID 재발급, A ID 불변                                                                                                          |
| noopener (M3)                  | `window.open(url, '_blank', 'noopener')`, `<a target=_blank>` 클릭                                                                                                    | 둘 다 데모 기본값으로 시작, 다른 ID. spec §3·L3과 문서 기술에 일치                                                                                                     |
| 동시 복사 (AC14)               | `window.open` 2회 연속                                                                                                                                                | 원본·사본 2개의 ID 3개가 모두 다르고 원본 불변                                                                                                                         |
| 뒤로 가기                      | 같은 탭 a → b → 뒤로                                                                                                                                                  | ID 유지. 단 bfcache 미사용(`BackForwardCacheDisabledForDelegate`)이라 `pageshow(persisted)` 경로는 미실행                                                              |
| ID 미전송 (AC17)               | 모든 탭의 요청 기록 검사                                                                                                                                              | 8개 ID 중 어느 것도 요청 866건의 URL·헤더·본문, `document.cookie`에 없음                                                                                               |
| 콘솔 (정상 프로필)             | 전 탭 수집                                                                                                                                                            | 라이브러리 경고·오류 0, uncaught exception 0                                                                                                                           |
| 업그레이드 이관 (AC5·AC6)      | origin 문서에서 1.0.9 형식 envelope을 localStorage에 기록 → 새 탭 → 또 새 탭                                                                                          | 첫 탭이 legacy 값(변경된 handler·저장 시나리오)으로 기동하고 localStorage 키 삭제. 다음 탭은 데모 기본값                                                               |
| 재기록 무시·소비 (AC7·AC20·F2) | 상태가 있는 탭에서 localStorage에 다시 기록 → 새로고침 → 새 탭                                                                                                        | 기존 탭은 무시하고 값 보존. 다음 빈 세션이 소비하고 삭제                                                                                                               |
| 손상 legacy (AC8)              | localStorage에 `{corrupted` 기록 → 새 탭                                                                                                                              | 삭제, 예외 없음. 활성 0개(F-1)                                                                                                                                         |
| `applyScenario` (AC19)         | 빌드 산출물 `dist/experimental.js`의 `applyScenario`를 context shim에 적용. shim은 Playwright와 같은 방식(함수 문자열 + JSON 인자)으로 모든 문서에 init script를 등록 | origin 일치: 두 탭 모두 `activeScenarioId = e2e-scn`, 활성 handler 1개, localStorage 미기록. origin 불일치(`localhost` vs `127.0.0.1`): 두 탭 모두 미기록, 데모 기본값 |
| sessionStorage 차단 (AC10)     | init script로 `window.sessionStorage` getter가 SecurityError를 던지도록 모사                                                                                          | 패널 렌더, 스위치 조작으로 `/v1/search`가 passthrough → 200 전환, 경고 1회, 예외 0                                                                                     |
| 용량 초과 (AC10)               | init script로 handler 키 `setItem`이 QuotaExceededError를 던지도록 모사                                                                                               | 위와 동일 결과                                                                                                                                                         |
| localStorage 차단              | 같은 방식으로 localStorage getter 차단                                                                                                                                | 앱 미렌더, SecurityError 1건. 호출 위치는 MSW `CookieStore` 생성자(I-1)                                                                                                |
| SSR 쿠키 (L1)                  | A 변경 → 새 탭 B 부팅 → A 새로고침                                                                                                                                    | B 부팅이 공유 `mocking_gui_sync`를 B 상태로 덮어씀. A 새로고침 후 A 값으로 복원. troubleshooting 기술과 일치                                                           |

저장소 차단은 브라우저 설정이 아니라 init script로 모사하였다. headless shell이 프로필의 콘텐츠 설정(`cookies: 2`)을 적용하지 않았기 때문이다.

### 6.2 수동 확인 상태

| ID                          | 상태                                             | 내용                                                                                                                                      |
| --------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| M1                          | Chromium 완료, Firefox·Safari 대기               | react-csr 대신 showcase로 수행(같은 라이브러리 경로)                                                                                      |
| M2                          | 대기                                             | 실제 「탭 복제」 명령은 CDP로 실행할 수 없다. opener 유지 `window.open`으로 같은 동작(세션 복사 → 재발급)을 확인하였다                    |
| M3                          | Chromium 완료, Firefox·Safari 대기               | §6.1의 결과 3종                                                                                                                           |
| M4                          | 새로고침은 Chromium 완료, 닫은 탭 다시 열기 대기 | headless shell에서 재열기 불가                                                                                                            |
| M5                          | Chromium 완료, Firefox·Safari 대기               | AC21                                                                                                                                      |
| M6                          | Chromium 완료(2026-12-10, §8.3)                  | next-app-router에서 탭 A Error → 새 탭 B → 탭 A 새로고침을 실행하였다. 탭 복귀는 합성 `visibilitychange`로 대체(headless 한계)            |
| 1.0.9 실제 업그레이드       | 대기                                             | 1.0.9 형식 envelope 주입으로 대체 확인. 실제 1.0.9 빌드로 만든 상태에서의 업그레이드는 미실행                                             |
| LAN http (비보안 컨텍스트)  | 대기                                             | Vite 5.4.21의 host 검사가 호스트명 매핑 접근을 차단한다. LAN 인터페이스 바인딩은 하지 않았다. `createId` 대체 경로는 단위 테스트로 검증됨 |
| 실제 저장소 차단 설정       | 대기                                             | Safari 개인정보 보호 설정 등. sessionStorage 단독 실패는 모사로 확인, localStorage 차단은 I-1                                             |
| bfcache 복귀                | 대기                                             | headless shell에서 비활성. 복귀 후 재probe·응답은 단위 테스트로 검증됨                                                                    |
| Playwright `BrowserContext` | 대기                                             | CDP shim으로 init script 직렬화·실행을 확인하였다. Playwright 자체 API는 미사용                                                           |

## 7. Phase 4 전달 사항

- F-1 처리 여부 결정(showcase 시드 생략 조건).
- I-1 troubleshooting 기재 여부, I-2 L6 문구 확장, I-3 gui-guide 문구 검토.
- 릴리스 전 수동 확인: §6.2의 「대기」 항목.
- 테스트 수는 PR #52 리뷰 대응 후 281(36 파일)이다(§8.4). 릴리스 노트·CHANGELOG에 수치를 기재하는 경우 이 값을 사용한다.

## 8. PR #52 리뷰 대응 (2026-12-10)

리뷰 6235577538(kep-ria-ang, 2026-12-08)의 8건을 반영하였다. 분석과 계획은 `executions/phase4-pr52-review-analysis.md`에 있다.

### 8.1 변경 요약

| #   | 지적                                      | 조치                                                                                                                                                                                                |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | BroadcastChannel이 Node 프로세스를 붙잡음 | `session.ts`의 `openBroadcastChannel`이 채널 생성 직후 `unref`가 있으면 호출한다. 단위 테스트 1건 추가                                                                                              |
| 2   | 공유 쿠키로 SSR과 브라우저 상태가 어긋남  | `useSetupMockingGUIWorker`의 `visibilitychange` 핸들러가 탭이 다시 보일 때 그 탭 상태로 `mocking_gui_sync`를 다시 쓴다. `useSetupMockingGUIWorker.cookie.test.tsx` 4건 추가                         |
| 3   | troubleshooting "corrects itself" 문구    | 스스로 맞춰지는 범위를 브라우저가 가져오는 데이터로 한정하고, 서버가 그린 내용은 다시 가져오지 않는다고 명시. #2 반영 후의 남는 경우(창 2개를 나란히 둔 경우)로 예시 교체                           |
| 4   | "shared by every tab" 문구                | `gui-guide.md`, `scenario-guide.md`: 불러올 때 적용되며 이미 열린 탭에는 새로고침 후 반영된다고 수정. `api-guide.md` 156행도 #2에 맞춰 갱신                                                         |
| 5   | ADR-0014 파일 위치                        | `src/utils/browser/webStorage.ts`, `src/store/persistStorage.ts`와 실제 테스트 파일 이름으로 수정                                                                                                   |
| 6   | 본문에 들어간 `EOD`                       | `integrity-report.md`, `phase2-implementation.md`, `phase3-verification.md` 마지막 줄 삭제                                                                                                          |
| 7   | 에이전트 참조 문서                        | `critical-checkpoints.md` 22행을 탭 단위 보존 기준으로, `ADR-0007` 33행을 "pure storage-entry encoder"로 갱신                                                                                       |
| 8   | 폴더 이동으로 끊긴 경로                   | `ADR-0001` 16·143행, `agent-artifacts/README.md` 45행을 `archive/2026-07/2026-07-01-ssr-state-sync/`로 수정. `docs/guide/agentic-usage.md` 23행은 run 폴더 구조의 예시이므로 `{date}-{slug}`로 교체 |

### 8.2 #1 재현 (Node 26.13.0, Jest 29.7.0 + jest-environment-jsdom)

`session.ts`의 `openBroadcastChannel`과 같은 순서(채널 생성 → `onmessage` 등록 → 닫지 않음)를 스크래치 디렉터리에서 실행하였다. 라이브러리 빌드 산출물을 Jest에서 직접 마운트한 것은 아니다.

| 실행                                                              | 결과                                                                                          |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Node 단독, `unref` 없음                                           | 3초 뒤에도 프로세스가 살아 있음                                                               |
| Node 단독, `unref` 호출                                           | 즉시 종료                                                                                     |
| Jest + jsdom 기본 환경                                            | `typeof BroadcastChannel === 'undefined'`. 채널이 열리지 않아 정상 종료                       |
| Jest + jsdom, Node `BroadcastChannel`을 전역에 넣음, `unref` 없음 | 테스트 통과 후 종료하지 않음("Jest did not exit one second after the test run has completed") |
| 같은 조건, `unref` 호출                                           | 정상 종료                                                                                     |

기본 Jest + jsdom 환경에는 `BroadcastChannel`이 없어 문제가 나타나지 않는다. Node의 `BroadcastChannel`을 전역에 넣은 설정(MSW 2를 Jest에서 쓰기 위한 polyfill 등)과 Vitest jsdom처럼 Node 전역이 노출되는 환경에서 나타나며, `unref`로 해소된다.

### 8.3 #2 실측 (next-app-router, Chrome for Testing 153.0.8010.12 headless shell)

`next dev`(Next.js 16.3.5)로 예제를 띄우고 CDP 스크립트로 같은 브라우저 컨텍스트의 탭 2개를 구동하였다. 서버 렌더 결과는 문서 응답 본문에서, 브라우저 상태는 `sessionStorage`에서 읽었다. 탭 A의 Error 설정은 패널 조작 대신 패널이 저장하는 형식 그대로 `sessionStorage`에 써서 만들었다.

| 순서                                              | 탭 A 서버 렌더      | 탭 A 브라우저 상태  | 쿠키                                 |
| ------------------------------------------------- | ------------------- | ------------------- | ------------------------------------ |
| 1. 탭 A에서 Error 설정                            | mock Error(400)     | on / Manual / Error | `v2~4cffuv.M.Error`                  |
| 2. 새 탭 B 로드(기본값)                           | —                   | —                   | 없음                                 |
| 3a. 탭 A가 다시 보이는 일 없이 새로고침           | mock 없음(실제 API) | on / Manual / Error | **불일치**                           |
| 3b. 탭 A로 돌아온 뒤(`visibilitychange`) 새로고침 | mock Error(400)     | on / Manual / Error | `v2~4cffuv.M.Error`로 복원, **일치** |

- 3a는 리뷰에서 지적한 어긋남의 재현이며, 탭이 계속 보이는 상태에서 다른 탭이 쿠키를 쓴 경우(창 2개를 나란히 둔 경우 등)에는 수정 후에도 남는다. troubleshooting에 기재하였다.
- headless shell은 탭 전환으로 `visibilitychange`를 발생시키지 않아(`Target.activateTarget` 후 이벤트 0건) 3b는 `document.dispatchEvent(new Event('visibilitychange'))`로 대체하였다. 실제 브라우저의 탭 전환으로는 확인하지 않았다(확인 필요).

### 8.4 품질 게이트 (Node 26.13.0)

저장소 루트에서 `pnpm lint` → `pnpm test` → `pnpm build`를 실행하였다. 모두 exit 0.

- lint: 오류 0건, 경고 1건(`packages/mocking-gui/coverage/block-navigation.js`의 unused eslint-disable. 커버리지 산출물이며 이번 변경과 무관).
- test: 36 파일, 281 테스트 통과.
- build: turbo 5개 태스크 성공.
- 추가한 테스트 5건은 수정 전 코드에서 3건이 실패하는 것을 확인하였다(`unref` 1건, 쿠키 재기록 2건). 나머지 2건은 "쓰지 않는다"를 확인하는 테스트다.
- Node 22.23.4(CI 버전) 재실행은 하지 않았다(확인 필요).
