---
version: 1.0.0
name: 'Phase 2 구현 — 탭 단위 handler 상태(sessionStorage)와 세션 ID'
type: execution
run_id: 2026-11-30-session-storage
phase: 2
status: awaiting_approval
description: 'handler store를 가드된 sessionStorage 어댑터(1.0.x localStorage 1회 이관 포함)로 전환하고, 탭별 세션 ID(BroadcastChannel 중복 감지)를 boundary mount 시점에 발급하도록 구현한 결과. Lint·Vitest·Build는 Node 22·26에서 모두 통과하였다.'
---

# Phase 2 구현 — 탭 단위 handler 상태와 세션 ID

- 기준: `feat/session-storage` 작업 트리(미커밋), spec `spec.md` F1–F7, ADR-0014·0015
- 담당: frontend-engineer
- 결정 적용: Phase 1 게이트의 O2–O5 권고안. O1(릴리스 등급)은 Phase 4로 이관하며 버전·CHANGELOG는 변경하지 않았다.

## 1. 결과 요약

| 항목                    | 결과                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| handler store 영속 매체 | `window.sessionStorage`(탭 단위). 빈 세션은 1.0.x localStorage 값을 1회 이관한 뒤 localStorage에서 삭제                                                  |
| 저장소 가드             | `window`가 있을 때만 `window.*Storage`를 참조. 저장 실패는 예외 없이 문서당 경고 1회                                                                     |
| 세션 ID                 | UUID v4, sessionStorage `MOCKING_GUI_SESSION_ID`, BroadcastChannel `mocking-gui:session` probe/taken 교환으로 복제 탭 재발급. boundary mount 시 1회 시작 |
| 주입 API                | `serializeScenario` 출력은 1.0.9와 바이트 단위로 동일. `applyScenario` init script는 `window.sessionStorage`에 기록                                      |
| 품질 게이트             | Lint·Vitest(34 파일·268 테스트)·Build 모두 Node 22.23.4·26.13.0에서 통과                                                                                 |
| 부수 효과               | 변경 전 Node 26에서 실패하던 store 테스트 12건이 통과로 전환(Node 25+ 전역 `localStorage` 참조 제거)                                                     |

## 2. 변경 파일

경로는 `packages/mocking-gui/` 기준이다(예제·문서 제외).

### 2.1 패키지 소스

| 구분 | 파일                                                                       | 목적                                                                                                                                                                                                                                                                      |
| ---- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 수정 | `src/constants/key.ts`                                                     | `SESSION_STORAGE_KEY`(`MOCKING_GUI_HANDLERS`·`MOCKING_GUI_SESSION_ID`) 신설, `LOCAL_STORAGE_KEY`를 `MOCKING_GUI_PANEL`·`LEGACY_MOCKING_GUI_HANDLERS`로 재구성(`MOCKING_GUI_HANDLERS` 삭제), `BROADCAST_CHANNEL_NAME.SESSION` 추가, `PERSIST_VERSION` 주석 보강(값 0 유지) |
| 신규 | `src/utils/browser/webStorage.ts`                                          | `resolveWebStorage(kind)`와 예외를 흡수하는 `readStorageItem`·`writeStorageItem`·`removeStorageItem`                                                                                                                                                                      |
| 신규 | `src/store/persistStorage.ts`                                              | zustand `StateStorage` 어댑터. `createHandlerStateStorage`(legacy 이관·경고 1회), `createPanelStateStorage`(O3 가드)                                                                                                                                                      |
| 수정 | `src/store/useHandlerStore.ts`                                             | `name: SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS`, `storage: createJSONStorage(() => createHandlerStateStorage())`. `addScenario` id를 `createId()`로 교체(O2)                                                                                                             |
| 수정 | `src/store/usePanelStore.ts`                                               | `storage: createJSONStorage(() => createPanelStateStorage())`. 매체·키·envelope 동일(O3)                                                                                                                                                                                  |
| 신규 | `src/utils/common/id.ts`                                                   | `createId()`(`randomUUID` → `getRandomValues` v4 → `Math.random` v4), `isUuidV4()`                                                                                                                                                                                        |
| 신규 | `src/utils/browser/session.ts`                                             | `createSessionIdentity`(의존성 주입 팩토리), `ensureSessionIdentity`(idempotent 싱글턴), 내부 `getSessionId()`                                                                                                                                                            |
| 수정 | `src/hooks/useSetupMockingGUIWorker.ts`                                    | 전용 mount effect에서 `ensureSessionIdentity()` 호출                                                                                                                                                                                                                      |
| 수정 | `src/api/scenario/serialize.ts`                                            | 키 상수를 `SESSION_STORAGE_KEY`로 교체, JSDoc 매체·호환 경로 정정. 출력 불변                                                                                                                                                                                              |
| 수정 | `src/api/scenario/adapter.ts`                                              | init script를 `window.sessionStorage.setItem`으로 변경(origin 가드 유지), JSDoc 정정                                                                                                                                                                                      |
| 수정 | `src/components/features/scenario-section/ScenarioGuide.tsx`               | O4 안내 1줄 추가                                                                                                                                                                                                                                                          |
| 수정 | `src/types/config.ts`, `src/types/handler.ts`, `src/utils/handler/core.ts` | JSDoc의 localStorage 기술을 탭 단위 sessionStorage로 정정                                                                                                                                                                                                                 |

### 2.2 테스트

| 구분 | 파일                                                     | 대상                                                                                    |
| ---- | -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 신규 | `src/store/persistStorage.test.ts` (jsdom, 14)           | 어댑터 단위: 매체, 문서 간 격리, legacy 이관, 저장 실패                                 |
| 신규 | `src/store/useHandlerStore.storage.test.ts` (jsdom, 13)  | store 통합: 기록 envelope, 새로고침 복원, 탭 격리, panel store, 이관, 실패 경로         |
| 신규 | `src/store/serverEnvironment.test.ts` (node, 2)          | `window` 없는 환경에서 전역 Web Storage 미호출, 채널 미생성                             |
| 신규 | `src/utils/browser/session.test.ts` (jsdom, 18)          | 세션 ID 프로토콜(메모리 bus), 싱글턴 배선, pagehide/pageshow                            |
| 신규 | `src/utils/browser/webStorage.test.ts` (jsdom, 3)        | `resolveWebStorage` 가드                                                                |
| 신규 | `src/utils/common/id.test.ts` (node, 5)                  | `createId` 3단계 대체 경로                                                              |
| 신규 | `src/hooks/useSetupMockingGUIWorker.test.tsx` (jsdom, 1) | import 시 채널 미생성, StrictMode·재mount 시 1회 시작                                   |
| 수정 | `src/store/useHandlerStore.test.ts` (+1)                 | `randomUUID` 없는 환경의 `addScenario`                                                  |
| 수정 | `src/api/scenario/__tests__/unit/serialize.test.ts` (+1) | 1.0.9 출력 고정값 비교                                                                  |
| 수정 | `src/api/scenario/__tests__/unit/adapter.test.ts`        | sessionStorage 기록·localStorage 미기록 검증으로 교체                                   |
| 수정 | `src/__tests__/entries/experimental.surface.test.ts`     | 주석 1줄. export 목록 불변                                                              |
| 신규 | `src/test/memoryStorage.ts`                              | 문서 단위 `Storage` 대역(`copy()`로 탭 복제 모사)                                       |
| 신규 | `src/test/fixtures/legacyHandlerState.ts`                | `type: 'Swagger'` 항목을 포함한 1.0.9 localStorage envelope. openapi-codegen AC8과 공용 |

### 2.3 예제 · 문서 (F7)

| 파일                                          | 변경                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `examples/showcase/src/mocks/seedDefaults.ts` | sessionStorage에 시드. 세션 값 또는 legacy localStorage 값이 있으면 시드하지 않음                                               |
| `examples/showcase/src/lib/mockState.ts`      | sessionStorage에서 읽음                                                                                                         |
| `examples/showcase/src/main.tsx`              | 주석의 매체 정정                                                                                                                |
| `docs/guide/usage/scenario-guide.md`          | 「How Long Scenarios Are Kept」 절 신설, `applyScenario` 설명·Cypress 예시를 sessionStorage로 변경, localStorage 호환 경로 안내 |
| `docs/guide/usage/gui-guide.md`               | Scenarios 탭 보존 범위, Settings 탭 설정의 탭 간 공유                                                                           |
| `docs/guide/usage/api-guide.md`               | `MockingConfig`에 `scenarios?: string[]` 기재, 쿠키 동기화 절에 다중 탭 제약(L1)                                                |
| `docs/guide/troubleshooting.md`               | 「새 탭에서 mock이 꺼짐·저장 시나리오 유실」, 「SSR이 다른 탭 상태를 표시」 2개 절 신설                                         |

ADR-0007·`agent-artifacts/specs/entry-point-policy.md`·`.agents` 지식 베이스(Phase 1 §4.3)는 지시에 따라 변경하지 않았다.

## 3. 구현 전략

### 3.1 handler store 저장소 (F1·F2, ADR-0014)

- **저장소 해석**: `resolveWebStorage`는 `typeof window === 'undefined'`이면 `null`, `window[kind]` getter가 던지면 `null`, 값이 없으면 `null`을 반환한다. 호출마다 해석하며 결과를 캐시하지 않는다. 맨 전역 `sessionStorage`·`localStorage`는 라이브러리 코드 어디에서도 참조하지 않는다.
- **어댑터 동작**: `getItem`은 세션 값을 반환하고, 없으면 legacy 이관 결과를 반환한다. `setItem`은 실패 시 문서당 1회 `[MockingGUI] sessionStorage is unavailable; panel state will not survive a reload.`를 경고한다. `window`가 없으면 모든 호출이 경고 없는 no-op이다.
- **legacy 이관**: localStorage 값이 없으면 `null`, JSON이 아니면 삭제 후 `null`, JSON이면 같은 문자열을 sessionStorage에 기록하고 성공한 경우에만 localStorage에서 삭제한다. 기록에 실패하면 이 문서에서만 값을 쓰고 localStorage는 유지하며 경고 1회에 합산한다. 값은 변환하지 않으므로 version 검사와 `validateAndUpdateStoredConfig`가 기존과 동일하게 적용된다.
- **동기 hydrate 유지**: 어댑터가 문자열을 동기로 반환하므로 zustand hydrate는 모듈 평가 시점에 끝난다. 이관도 같은 시점에 끝나며 별도 부트스트랩 호출이 없다. `config.scenarios` 시드 순서와 showcase 시드 순서는 변하지 않는다.
- **부팅 시 저장소 접근 횟수**: 세션 읽기, legacy 읽기·세션 기록·legacy 삭제로 최대 4회이다(`spec.md` §5).

### 3.2 panel store (O3)

`createJSONStorage(() => resolveWebStorage('localStorage'))`만으로는 `null`일 때 zustand의 `setItem`이 TypeError를 던진다. 따라서 같은 가드를 쓰는 `createPanelStateStorage` 어댑터를 두었다. 키·envelope·매체는 동일하며, 실패 시 별도 문구(`localStorage is unavailable; panel settings will not survive a reload.`)로 1회 경고한다.

### 3.3 세션 ID (F4, ADR-0015)

- **구조**: `createSessionIdentity({ storage, openChannel, createId })`가 `start`·`getId`·`suspend`·`resume`을 제공한다. `ensureSessionIdentity()`는 브라우저 의존성으로 팩토리를 한 번 생성·시작하고 `pagehide` → `suspend`, `pageshow`(`persisted`) → `resume`을 연결한다.
- **프로토콜**: 저장값이 UUID v4가 아니면 발급·저장하고 probe하지 않는다. 저장값이 있으면 그 ID로 `probe`를 보낸다. 같은 sid의 probe를 다른 instance에서 받으면 `taken`으로 응답하고, 자신에게 온 `taken`의 sid가 현재 sid와 같을 때만 재발급한다. 타이머는 없다. 메시지는 type guard로 검증한다.
- **resume**: 채널을 다시 열기 전에 저장된 ID를 다시 읽어 같은 탭의 다른 문서가 기록한 값을 따른다. 저장값이 유효하지 않으면 현재 ID를 다시 기록한다.
- **예외 격리**: `BroadcastChannel` 부재·생성자 예외는 `null` 채널로 처리하고, 닫힌 채널의 `postMessage` 예외는 흡수한다. sessionStorage가 없으면 ID는 문서 메모리에만 유지된다.
- **노출**: `getSessionId()`는 내부 모듈에만 있고 어떤 entry에서도 export하지 않는다. 빌드 산출물에서 `getSessionId` export가 없음을 확인하였다(`dist/*.js`).

### 3.4 주입 API (F5)

`serializeScenario`는 키 상수만 교체하였고 값 생성 코드는 변경하지 않았다. 1.0.9 출력 문자열을 테스트에 고정하여 바이트 단위 동일성을 검증한다. `applyScenario`의 init script는 컨텍스트의 모든 문서에서 실행되므로 sessionStorage가 탭 단위여도 테스트가 연 각 탭이 시나리오로 시작한다.

### 3.5 테스트 구성

- 저장소 동작은 문서 단위 대역(`createMemoryStorage`)을 `window.sessionStorage`·`window.localStorage`에 직접 설치하여 검증한다. vitest 1.6의 jsdom 환경은 Node 25+에서 Node 자체의 Web Storage 전역을 유지하므로(§6.2) jsdom 저장소에 의존하면 Node 22와 26의 결과가 달라진다.
- "탭"은 `vi.resetModules()` 후 store 모듈을 다시 import하여 모사한다. 탭 복제는 `copy()`로 sessionStorage를 복사한다.
- 세션 ID 프로토콜은 메모리 bus로 검증한다. 전달은 `flush()` 시점에 열려 있는 모든 채널(송신자 제외)로 이루어지며, 동시 부팅(AC14)은 두 문서를 시작한 뒤 한 번에 flush하여 재현한다.

## 4. 수용 기준 대응

| AC   | 검증    | 테스트                                                                                                                                                         |
| ---- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1  | U       | `persistStorage.test.ts` "writes to sessionStorage and never to localStorage", `useHandlerStore.storage.test.ts` "writes the envelope to sessionStorage…"      |
| AC2  | U       | `useHandlerStore.storage.test.ts` "restores handler configs, scenarios and the active scenario on reload"                                                      |
| AC3  | U (+M1) | `persistStorage.test.ts` "keeps two documents … apart", `useHandlerStore.storage.test.ts` "does not share state between tabs…"                                 |
| AC4  | U       | `useHandlerStore.storage.test.ts` "keeps using localStorage MOCKING_GUI_PANEL…", `persistStorage.test.ts` "reads and writes the same localStorage key"         |
| AC5  | U       | 두 파일의 "takes the 1.0.x … over" / "boots from the 1.0.9 value…"                                                                                             |
| AC6  | U       | 두 파일의 "starts the next new … from defaults"                                                                                                                |
| AC7  | U       | 두 파일의 "leaves/ignores the legacy value…"                                                                                                                   |
| AC8  | U       | 비 JSON 2건, version 불일치 2건(어댑터는 변환 없이 복사, store는 기본값·`console.error` 1회)                                                                   |
| AC9  | U       | `useHandlerStore.storage.test.ts` "boots a 1.x state holding type 'Swagger' entries…"(공용 fixture)                                                            |
| AC10 | U       | `persistStorage.test.ts` 4건(차단·용량 초과·getItem 예외), `webStorage.test.ts` SecurityError, `useHandlerStore.storage.test.ts` 2건                           |
| AC11 | U       | `serverEnvironment.test.ts` "never calls the global Web Storage…"                                                                                              |
| AC12 | U (+M4) | `session.test.ts` 첫 부팅 발급·새로고침 유지 2건                                                                                                               |
| AC13 | U (+M2) | `session.test.ts` "re-issues only in the duplicated tab…", "answers a probe … through the real channel adapter"                                                |
| AC14 | U       | `session.test.ts` 동시 부팅 2건(원본 생존·원본 종료)                                                                                                           |
| AC15 | U       | `session.test.ts` 채널 없음, `BroadcastChannel` 부재·생성자 예외, pagehide/pageshow 2건                                                                        |
| AC16 | U       | `id.test.ts` 대체 경로 3건, `useHandlerStore.test.ts` "saves with a UUID v4 id when crypto.randomUUID is unavailable"                                          |
| AC17 | U       | `state.roundtrip.test.ts`·`cookie.test.ts` 무수정 통과, entry surface 테스트 export 목록 불변, `session.test.ts` "never writes the ID into a cookie"           |
| AC18 | U       | `useSetupMockingGUIWorker.test.tsx`(import 시 0회, StrictMode·재mount 후 1회), `session.test.ts` import·idempotent 2건, `serverEnvironment.test.ts` 서버 no-op |
| AC19 | U       | `serialize.test.ts` "produces byte-for-byte the 1.0.9 key and value", `adapter.test.ts` origin 일치·불일치 2건                                                 |
| AC20 | U       | `useHandlerStore.storage.test.ts` "activates a scenario a test harness still seeds into localStorage"                                                          |
| AC21 | M5      | showcase 코드 전환 완료. 브라우저 확인은 Phase 3                                                                                                               |
| AC22 | CI      | §5                                                                                                                                                             |

## 5. 품질 게이트 결과

`packages/mocking-gui`에서 실행하였다. Node 26.13.0(로컬 기본)과 22.23.4(`.nvmrc`, CI 기준)에서 각각 수행하였다.

| 명령                                                                    | Node 26.13.0                           | Node 22.23.4            |
| ----------------------------------------------------------------------- | -------------------------------------- | ----------------------- |
| `pnpm install --frozen-lockfile` (루트)                                 | 성공, `pnpm-lock.yaml` 변경 없음       | —                       |
| `pnpm lint` (`tsc --noEmit` → `tsc -p tsconfig.test.json` → `eslint .`) | exit 0. ESLint 137 파일, 오류 0·경고 0 | exit 0                  |
| `pnpm test` (`vitest run`)                                              | 34 파일·268 테스트 통과                | 34 파일·268 테스트 통과 |
| `pnpm build` (`tsc && vite build`)                                      | exit 0                                 | exit 0                  |

변경 전 기준선(Node 26.13.0)은 27 파일·210 테스트 중 12건 실패였다(`useHandlerStore.test.ts` 9건, `useHandlerStore.cookie.test.ts` 3건, 모두 zustand 기본 저장소가 Node 25+ 전역 `localStorage`(`undefined`)를 참조한 결과). 변경 전 Node 22 기준선은 측정하지 않았다. 증가분 58건은 신규 테스트이다.

보조 검사:

| 검사                                                                               | 결과                                                                                                                                                             |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 신규·수정 테스트 파일 타입 검사(`tsconfig.test.json` 확장 임시 설정, 실행 후 삭제) | exit 0. `tsconfig.test.json`은 `src/api`·`src/__tests__`만 포함하므로 별도 수행                                                                                  |
| showcase `tsc --noEmit -p tsconfig.json`, 변경 파일 `eslint`                       | exit 0 / exit 0 (`lint` script는 `--fix`를 포함하므로 사용하지 않음)                                                                                             |
| `pnpm docs:build` (루트)                                                           | exit 0, dead link 없음                                                                                                                                           |
| `prettier --check` (변경 파일 전체)                                                | 통과                                                                                                                                                             |
| 빌드 산출물                                                                        | `experimental.js` init script가 `window.sessionStorage.setItem` 호출, `new BroadcastChannel`은 함수 내부에만 존재, 어떤 entry도 `getSessionId`를 export하지 않음 |
| 신규 코드 `any`                                                                    | 없음                                                                                                                                                             |

## 6. spec 대비 차이와 관찰 사항

### 6.1 spec·ADR 대비 차이

ADR 수준의 설계 결정은 없으므로 신규 ADR은 작성하지 않았다.

| 항목                 | spec·ADR                                                                                        | 구현                                                                                            | 근거                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 파일 배치            | ADR-0014 구현 노트: `src/store/webStorage.ts`에 `resolveWebStorage`·`createHandlerStateStorage` | `resolveWebStorage`는 `src/utils/browser/webStorage.ts`, 어댑터는 `src/store/persistStorage.ts` | `session.ts`(utils)가 해석 함수를 쓰므로 utils → store 의존을 만들지 않기 위함. 동작 차이 없음                                               |
| panel store 가드(O3) | `resolveWebStorage('localStorage')` 사용                                                        | 같은 가드를 쓰는 `createPanelStateStorage` 어댑터                                               | `null` 저장소를 그대로 넘기면 zustand `setItem`이 TypeError를 던짐(§3.2). 저장소가 모두 차단되면 handler·panel 경고가 각 1회씩 총 2회 출력됨 |
| 채널 이름 상수       | F3 표에 없음                                                                                    | `BROADCAST_CHANNEL_NAME.SESSION`을 `constants/key.ts`에 추가                                    | 이후 채널과의 이름 충돌 확인 위치를 일원화. 내부 전용                                                                                        |
| showcase 시드        | sessionStorage 전환                                                                             | 세션 값 또는 legacy localStorage 값이 있으면 시드 생략                                          | legacy 값이 있으면 라이브러리가 이관하도록 하여 D2를 showcase에도 적용. 첫 방문(AC21)은 영향 없음                                            |
| api-guide            | 쿠키 동기화 절의 다중 탭 제약                                                                   | 추가로 `MockingConfig`에 `scenarios?: string[]` 기재                                            | 공개 필드이나 문서에 누락되어 있었고, O4 안내와 L2 대응이 이 필드를 지시함                                                                   |

### 6.2 관찰 사항

| ID  | 내용                                                                                                                                                                                                                                             | 영향                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | zustand 4.5.7 `persist`는 사용자 옵션을 펼치기 전에 기본값 `createJSONStorage(() => localStorage)`를 평가한다(`esm/middleware.mjs:440`). 사용자 `storage`를 지정해도 persisted store마다 모듈 평가 시 맨 전역 `localStorage` getter를 1회 읽는다 | 메서드 호출은 없으므로 AC11("호출하지 않는다")은 충족한다(`serverEnvironment.test.ts`의 spy로 확인). Node 25+에서 `--localstorage-file` 없이 SSR이 store 모듈을 평가하면 Node가 프로세스당 1회 ExperimentalWarning을 출력한다. 1.0.9와 동일하며 zustand 변경 없이는 제거할 수 없다 |
| K2  | vitest 1.6의 jsdom 환경은 Node 25+에서 `window.localStorage`가 `undefined`, `window.sessionStorage`가 Node 프로세스 저장소이다. Node 22에서는 jsdom 저장소이다                                                                                   | 신규 테스트는 대역을 직접 설치하므로 두 버전에서 결과가 같다. 이후 jsdom 저장소에 의존하는 테스트를 추가할 때 같은 방식이 필요하다                                                                                                                                                 |
| K3  | MSW 2.12.10은 import 시 `BroadcastChannel('msw:websocket-client-manager')`를 생성하고 Node에서 `unref()`한다                                                                                                                                     | 이 run의 범위 밖이며 기존 동작이다. AC18 테스트는 `mocking-gui:session` 채널만 집계한다                                                                                                                                                                                            |
| K4  | `useHandlerStore.cookie.test.ts`는 `window = {}`를 설치하므로 sessionStorage 미가용 경고가 1회 출력된다                                                                                                                                          | 설계상 동작(브라우저 문서에 저장소가 없는 경우)이며 테스트는 수정하지 않았다                                                                                                                                                                                                       |

## 7. Phase 3 확인 항목

### 7.1 수동 확인 (`spec.md` §6.1, Chrome·Firefox·Safari 최신)

| ID  | 절차                                                                       | 기대                                                                                                 |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| M1  | react-csr 예시에서 탭 A·B에 같은 handler를 다르게 설정한 뒤 두 탭 새로고침 | 각 탭이 자기 설정 유지                                                                               |
| M2  | 탭 A 「탭 복제」                                                           | 복제 탭은 A 상태를 복사해 시작, DevTools의 `MOCKING_GUI_SESSION_ID`가 A와 다름(응답 1회 왕복 후)     |
| M3  | `target=_blank` 링크, `window.open()`                                      | 기본값 시작 또는 복사 여부를 브라우저별로 기록하고 문서와 대조                                       |
| M4  | 새로고침, 닫은 탭 다시 열기                                                | 세션 ID·상태 유지                                                                                    |
| M5  | showcase 첫 방문 → 패널 조작 → 새 탭                                       | AC21                                                                                                 |
| M6  | next-app-router 예시로 `spec.md` §7 L1 순서 재현                           | troubleshooting 「Server render shows another tab's handler state」 기술과 일치하고 우회 절차로 해소 |

### 7.2 추가 권고 확인

- 1.0.9로 상태를 만든 뒤 업그레이드 빌드로 첫 탭 부팅: 상태 이관, localStorage `MOCKING_GUI_HANDLERS` 삭제, 다음 새 탭 기본값.
- LAN http 주소(비보안 컨텍스트)에서 시나리오 저장 성공(O2)과 세션 ID 발급.
- 저장소 차단(Safari 개인 정보 보호 설정, 사이트 데이터 차단): 패널 동작 유지, 콘솔 경고 1회.
- bfcache 뒤로·앞으로 이동 후 세션 ID 유지, 같은 탭의 다른 페이지와 ID 충돌 없음.
- Playwright `applyScenario` 실제 브라우저 확인: 리포지토리에 e2e가 없으므로(`serialize.test.ts` 주석의 `examples/react-csr/e2e`는 존재하지 않음) 임시 스크립트로 각 page의 sessionStorage 시드를 확인.

### 7.3 Phase 4 이관

- O1 릴리스 등급·브랜치(`spec.md` §8), CHANGELOG 「동작 변경」 문구(L1–L3, 이관 동작, `applyScenario` 매체 변경).
- ADR-0007:33, `agent-artifacts/specs/entry-point-policy.md:39`, `.agents` 지식 베이스(Phase 1 §4.3) 갱신.
- ADR-0014·0015 상태(Proposed) 확정.
- openapi-codegen run에 공용 fixture(`src/test/fixtures/legacyHandlerState.ts`)와 AC8 범위(localStorage legacy·sessionStorage 양쪽) 전달.

EOD
