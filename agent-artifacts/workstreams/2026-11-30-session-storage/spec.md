---
version: 1.0.0
name: 'Spec — 탭 단위 handler 상태(sessionStorage)와 세션 ID'
description: 'handler store persist를 sessionStorage로 옮기고(1.0.x localStorage 값 1회 이관), 탭마다 중복 없는 세션 ID를 발급한다. SSR 동기화 쿠키는 변경하지 않는다.'
type: spec
task: 'handler store 영속 매체를 sessionStorage로 전환하고 탭별 세션 ID 발급'
date: 2026-11-30
tier: full
status: draft
run_id: 2026-11-30-session-storage
release_target: '1.x minor 권고 (Phase 4 확정)'
related_adr:
  - ADR-0014
  - ADR-0015
related_run:
  - 2026-11-16-openapi-codegen
  - 2026-11-16-v2-architecture-redesign
---

# 탭 단위 handler 상태와 세션 ID — Spec (draft)

> 사용자 확정 D1–D3(`executions/phase1-analysis.md` §1.1)을 따른다. 결정 요청 사항 O1–O5(같은 문서 §7)는 권고안 기준으로 기술하였고, 대안이 채택되면 해당 절을 수정한다.

## 1. 목표

1. 탭마다 handler 선택(활성·variant·delay)과 시나리오를 따로 보관한다. 한 탭의 조작이 다른 탭의 상태를 바꾸지 않는다.
2. 탭마다 세션 ID를 발급하고, 탭 복제로 복사된 ID는 중복 없이 재발급한다. ID는 식별 전용이며 서버로 보내지 않는다.
3. 1.0.x 사용자는 업그레이드 후 첫 탭에서 직전 상태를 그대로 이어받는다.

## 2. 범위

| 포함                                                                       | 제외 (후속 또는 결정에 따라 범위 밖)                                        |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| handler store persist 매체를 sessionStorage로 전환(D1)                     | panel store 매체 변경(localStorage 유지, D1)                                |
| 1.0.x localStorage 값 1회 이관(D2)                                         | 탭 간 handler 상태 동기화                                                   |
| 저장소 가드(서버·차단·용량 초과)                                           | 세션 ID 서버 전송, 탭별 SSR 상태(v2 D-6)                                    |
| 세션 ID 발급·중복 감지(D3)                                                 | `mocking_gui_sync` 쿠키 동작 변경(D3). visibility 재기록은 후속 후보(§7 L1) |
| `applyScenario` 기록 매체 전환, 문서 예시 갱신                             | 세션 ID 공개 API·패널 표시                                                  |
| showcase 전환, docs·JSDoc 갱신                                             | 시나리오를 탭 밖에 영구 보관하는 별도 저장소                                |
| `createId()` 공용화(O2), panel store 저장소 가드(O3), Scenario 탭 안내(O4) |                                                                             |

## 3. 동작

| 상황                                            | handler 상태                                       | 세션 ID                        | panel 설정 |
| ----------------------------------------------- | -------------------------------------------------- | ------------------------------ | ---------- |
| 같은 탭 새로고침, 같은 탭 안 이동, bfcache 복귀 | 유지                                               | 유지                           | 유지       |
| 새 탭(주소 입력, 북마크, `target=_blank` 링크)  | 기본값, `config.scenarios` 재시드                  | 새로 발급                      | 공유       |
| 탭 복제, opener를 유지한 `window.open`          | 복사된 뒤 독립                                     | 복사됨 → 나중에 뜬 탭이 재발급 | 공유       |
| 탭 닫기                                         | 삭제(패널에서 저장한 시나리오 포함)                | 삭제                           | 유지       |
| 닫은 탭 다시 열기, 브라우저 세션 복원           | 브라우저가 sessionStorage를 복원하면 유지          | 유지                           | 유지       |
| 1.0.x에서 업그레이드 후 첫 부팅 탭              | localStorage 값을 이어받고 localStorage에서 삭제   | 새로 발급                      | 유지       |
| 업그레이드 후 그다음 새 탭                      | 기본값                                             | 새로 발급                      | 유지       |
| SSR 요청                                        | 쿠키 기준(변경 없음) — 마지막으로 상태를 기록한 탭 | 전송하지 않음                  | —          |

`target=_blank`(현행 브라우저에서 `noopener`가 기본)와 `window.open`의 sessionStorage 복사 여부는 브라우저 구현을 따르며 Phase 3 수동 확인(M2·M3) 대상이다.

## 4. 기능 명세

### F1. handler store 저장소 (ADR-0014)

- `persist` 옵션: `name: SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS`, `storage: createJSONStorage(() => createHandlerStateStorage())`, `version: PERSIST_VERSION`(0 유지), `partialize` 변경 없음.
- 저장소 확인: `typeof window !== 'undefined'`일 때만 `window.sessionStorage`를 try/catch 안에서 참조한다. 맨 전역 `sessionStorage`·`localStorage`는 참조하지 않는다.
- `setItem` 실패는 잡아서 문서당 1회 경고하고 예외를 던지지 않는다. 서버에서는 경고 없이 no-op이다.
- hydrate는 동기로 유지한다(모듈 평가 시점).

### F2. legacy 이관 (ADR-0014, D2)

sessionStorage에 값이 없을 때만 실행한다.

1. localStorage `MOCKING_GUI_HANDLERS`를 읽는다. 없으면 기본값으로 시작한다.
2. JSON으로 읽히지 않으면 localStorage에서 삭제하고 기본값으로 시작한다.
3. 같은 문자열을 sessionStorage에 쓴다. 성공하면 localStorage에서 삭제한다. 실패하면 이 문서에서만 그 값을 쓰고 localStorage는 남긴다.
4. 값은 변환하지 않는다. version 검사와 `validateAndUpdateStoredConfig`가 현행대로 적용된다.

의미는 consume-on-read다. 업그레이드 직후 한 번 소비되는 것이 정상 경로이고, 이후 값이 다시 생기면(새로고침 전 구버전 탭, localStorage에 시드하는 테스트 도구) 다음 빈 세션이 소비한다. 업그레이드 직후 동시에 부팅한 탭들은 모두 같은 값을 이어받을 수 있다(L5). 경로는 1.x 동안 유지한다(O5).

### F3. 키 상수

| 상수                                            | 값                         | 매체           |
| ----------------------------------------------- | -------------------------- | -------------- |
| `SESSION_STORAGE_KEY.MOCKING_GUI_HANDLERS`      | `'MOCKING_GUI_HANDLERS'`   | sessionStorage |
| `SESSION_STORAGE_KEY.MOCKING_GUI_SESSION_ID`    | `'MOCKING_GUI_SESSION_ID'` | sessionStorage |
| `LOCAL_STORAGE_KEY.MOCKING_GUI_PANEL`           | `'MOCKING_GUI_PANEL'`      | localStorage   |
| `LOCAL_STORAGE_KEY.LEGACY_MOCKING_GUI_HANDLERS` | `'MOCKING_GUI_HANDLERS'`   | localStorage   |

`LOCAL_STORAGE_KEY.MOCKING_GUI_HANDLERS`는 삭제한다. 상수는 내부 전용이다.

### F4. 세션 ID (ADR-0015, D3)

| 항목      | 규칙                                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 형식      | UUID v4 소문자 36자. 저장값이 형식과 다르면 재발급                                                                                                  |
| 생성      | `createId()`: `crypto.randomUUID` → `crypto.getRandomValues` 기반 v4 → `Math.random` 기반 v4                                                        |
| 저장      | sessionStorage `MOCKING_GUI_SESSION_ID`. sessionStorage를 쓸 수 없으면 문서 메모리에만 둔다                                                         |
| 채널      | BroadcastChannel `mocking-gui:session`. 메시지 `probe { sid, from }`, `taken { sid, from, to }`. 형식이 맞지 않는 메시지는 무시                     |
| 부팅      | 저장된 ID가 없으면 발급·저장하고 probe하지 않는다. 저장된 ID가 있으면 그 ID로 probe한다                                                             |
| 응답      | 현재 sid와 같은 probe를 다른 문서에서 받으면 `taken`으로 답한다                                                                                     |
| 재발급    | 자신에게 온 `taken`의 sid가 현재 sid와 같으면 새 ID를 발급·저장한다. 먼저 뜬 문서는 스스로 재발급하지 않는다                                        |
| 수명      | 채널은 문서 수명 동안 연다. `pagehide`에서 닫고 `pageshow`(persisted)에서 다시 열어 probe한다                                                       |
| 초기화    | `ensureSessionIdentity()`를 `useSetupMockingGUIWorker` mount effect에서 호출(idempotent). import 시점 부수효과 없음. React unmount 시 해제하지 않음 |
| 채널 없음 | ID만 발급, 감지 생략, 예외 없음                                                                                                                     |
| 노출      | 내부 `getSessionId(): string \| null`. entry export 없음. DevTools Session Storage에서 확인                                                         |
| 미전송    | 쿠키·헤더·요청에 넣지 않는다                                                                                                                        |

### F5. 주입 API (`./experimental`)

- `serializeScenario`: 출력 불변. JSDoc만 sessionStorage로 정정.
- `applyScenario`: init script가 origin 일치 시 `window.sessionStorage.setItem(key, value)`. `ssr: true` 쿠키 기록은 불변.
- 문서: Cypress 예시를 `win.sessionStorage.setItem(key, value)`로 바꾸고, localStorage 시드는 새 세션 첫 부팅에서만 반영되는 호환 경로임을 적는다.

### F6. 부수 변경 (O2–O4 권고)

- O2: `addScenario`의 id를 `createId()`로 생성한다.
- O3: panel store가 `resolveWebStorage('localStorage')`를 쓴다(매체·키 동일).
- O4: `ScenarioGuide.tsx`에 "Saved scenarios last for this tab. Export them or add them to `config.scenarios` to keep them." 1줄을 추가한다.

### F7. 예제 · 문서

- showcase: `seedDefaults.ts`·`lib/mockState.ts`를 sessionStorage로 전환, `main.tsx` 주석 수정.
- docs: `scenario-guide.md`(주입 예시, 시나리오 보존 범위), `gui-guide.md`(Scenarios 탭 보존 범위), `api-guide.md`(쿠키 동기화 절에 다중 탭 제약), `troubleshooting.md`(새 탭 기본값, SSR이 다른 탭 상태를 보임).

## 5. 비기능 요구

| 항목      | 기준                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 타입 안전 | 신규 코드 `any` 없음. BroadcastChannel 메시지는 type guard로 검증                                                                               |
| SSR·Node  | `window`가 없으면 Web Storage·BroadcastChannel을 사용하지 않는다(Node 25+ 전역 `sessionStorage` 포함)                                           |
| 견고성    | 저장소 예외가 store action·렌더로 전파되지 않는다. 경고는 문서당 1회                                                                            |
| 부팅 순서 | hydrate·이관이 동기로 끝나며, 기존 `config.scenarios` 시드·showcase 시드 순서가 유지된다                                                        |
| 호환      | `serializeScenario` 출력, `mocking_gui_sync` 쿠키 형식, entry별 export 목록, `PERSIST_VERSION` 불변                                             |
| 성능      | 부팅 시 Web Storage 접근은 handler store 최대 4회(세션 읽기·legacy 읽기·쓰기·삭제), 세션 ID 최대 2회. 메시지는 상속 ID일 때 1회. 주기 작업 없음 |

## 6. 수용 기준

검증 방법: U = 단위 테스트(vitest, 저장 동작은 jsdom), M = §6.1 수동 확인.

| ID   | 기준                                                                                                                                                                                                | 방법  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| AC1  | 상태 변경 후 `sessionStorage['MOCKING_GUI_HANDLERS']`에 `{ state: { handlerConfigs, scenarios, activeScenarioId }, version: 0 }`이 기록되고, `localStorage['MOCKING_GUI_HANDLERS']`는 생기지 않는다 | U     |
| AC2  | 같은 sessionStorage로 store를 다시 만들면(새로고침 모사) `handlerConfigs`·`scenarios`·`activeScenarioId`가 복원된다                                                                                 | U     |
| AC3  | sessionStorage가 다른 두 문서는 상태를 공유하지 않는다. A의 변경이 B의 저장값·store에 반영되지 않는다                                                                                               | U, M1 |
| AC4  | panel store는 `localStorage['MOCKING_GUI_PANEL']`을 키·envelope 변경 없이 사용한다                                                                                                                  | U     |
| AC5  | sessionStorage가 비고 localStorage에 1.0.9 envelope이 있으면 부팅 상태가 그 값과 같고, sessionStorage에 같은 문자열이 기록되며, localStorage 키는 삭제된다                                          | U     |
| AC6  | AC5 이후 빈 sessionStorage로 시작한 문서는 기본값으로 시작한다                                                                                                                                      | U     |
| AC7  | sessionStorage에 값이 있으면 localStorage legacy 값을 상태에 쓰지 않고 삭제하지도 않는다                                                                                                            | U     |
| AC8  | legacy 값이 JSON이 아니면 삭제 후 기본값으로 기동하고 예외가 없다. version이 0이 아닌 envelope은 현행과 같이 기본값으로 기동한다                                                                    | U     |
| AC9  | `type: 'Swagger'` 항목을 포함한 1.x localStorage fixture가 이관 경로로 오류 없이 기동한다(openapi-codegen AC8 fixture 공용)                                                                         | U     |
| AC10 | sessionStorage 접근이 SecurityError를 던지거나 `setItem`이 QuotaExceededError를 던져도 store action이 예외를 던지지 않고 경고는 1회다. 이때 legacy 값은 삭제되지 않는다                             | U     |
| AC11 | `window`가 없는 환경(`globalThis.sessionStorage`가 있는 Node 25+ 모사 포함)에서 store import·action이 `globalThis.sessionStorage`·`localStorage`를 호출하지 않고 경고도 없다                        | U     |
| AC12 | 첫 부팅에서 UUID v4 형식 ID가 `sessionStorage['MOCKING_GUI_SESSION_ID']`에 기록되고, 다른 보유 문서가 없으면 재부팅 후에도 같다                                                                     | U, M4 |
| AC13 | 같은 ID를 가진 문서가 살아 있을 때 나중에 부팅한 문서만 새 ID를 발급·저장하고, 먼저 있던 문서의 ID는 바뀌지 않는다                                                                                  | U, M2 |
| AC14 | 같은 ID를 상속한 두 문서가 동시에 부팅하면 세 문서의 ID가 모두 다르다                                                                                                                               | U     |
| AC15 | BroadcastChannel이 없거나 생성자가 던져도 ID가 발급되고 예외가 없다. `pagehide`에서 채널이 닫히고 `pageshow`(persisted)에서 다시 probe한다                                                          | U     |
| AC16 | `crypto.randomUUID`가 없는 환경에서 `createId()`가 UUID v4 형식을 반환하고, `addScenario`가 성공한다(O2)                                                                                            | U     |
| AC17 | ID가 서버로 가지 않는다. `mocking_gui_sync` round-trip 테스트가 변경 없이 통과하고 새 쿠키가 없으며, entry surface 테스트의 export 목록이 그대로다                                                  | U     |
| AC18 | store 모듈 import만으로 BroadcastChannel이 생성되지 않는다. 초기화는 boundary mount 후 1회다(StrictMode 이중 effect 포함)                                                                           | U     |
| AC19 | `serializeScenario` 출력(key·value)이 1.0.9와 바이트 단위로 같다. `applyScenario` init script는 origin 일치 시 `window.sessionStorage.setItem`만 호출하고 불일치 시 쓰지 않는다                     | U     |
| AC20 | localStorage에 `serializeScenario` 값을 심고 새 세션으로 부팅하면 그 시나리오가 active다(호환 경로)                                                                                                 | U     |
| AC21 | showcase: 첫 방문 시 데모 handler가 활성이고, 패널 변경이 preview에 반영되며, 새 탭은 데모 기본값으로 시작한다                                                                                      | M5    |
| AC22 | Lint·Vitest·Build 통과, 신규 코드 `any` 없음                                                                                                                                                        | CI    |

### 6.1 수동 확인 (Chrome · Firefox · Safari 최신)

| ID  | 절차                                                                                 | 기대                                                            |
| --- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| M1  | react-csr 예시에서 탭 A·B를 각각 열고 같은 handler를 다르게 설정한 뒤 두 탭 새로고침 | 각 탭이 자기 설정 유지                                          |
| M2  | 탭 A를 "탭 복제"                                                                     | 복제 탭은 A의 handler 상태를 복사해 시작하고 세션 ID는 A와 다름 |
| M3  | 앱 안에서 `target=_blank` 링크와 `window.open()`으로 새 창 열기                      | 결과(기본값 또는 복사)를 브라우저별로 기록하고 문서와 대조      |
| M4  | 새로고침, 닫은 탭 다시 열기                                                          | 세션 ID·상태 유지                                               |
| M5  | showcase 첫 방문 → 패널 조작 → 새 탭                                                 | AC21                                                            |
| M6  | next-app-router 예시로 §7 L1 순서 재현                                               | 문서에 적은 불일치가 재현되고 우회 절차로 해소                  |

## 7. 알려진 제약

| ID  | 제약                                                                                                                                                                                                                              | 대응                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | **SSR + 다중 탭**: `mocking_gui_sync`는 모든 탭이 공유하며 마지막으로 상태를 기록한 탭(부팅 포함)을 반영한다. 서버 렌더가 다른 탭 상태를 보일 수 있다. 예: 탭 A 설정 → 새 탭 B가 기본값 기록 → A 새로고침 시 SSR 첫 렌더는 기본값 | 해당 탭을 한 번 더 새로고침하거나 handler를 한 번 조작. CSR 전용이면 `ssrSync: false`. 근본 해결은 v2 D-6. 후속 후보: 보이는 탭이 쿠키 재기록(`visibilitychange`) |
| L2  | 패널에서 저장한 시나리오는 탭을 닫으면 사라진다. `config.scenarios`는 세션마다 다시 시드된다                                                                                                                                      | Export·Share 코드 → `config.scenarios`. Scenario 탭 안내(O4)                                                                                                      |
| L3  | `noopener` 새 탭은 기본값으로 시작한다. 탭 복제와 opener를 유지한 `window.open`은 상태를 복사한 뒤 독립적으로 바뀐다                                                                                                              | 문서화, M3로 브라우저별 확인                                                                                                                                      |
| L4  | 세션 ID 유일성은 즉시가 아니라 결국 보장된다. 복제 탭은 원본 응답(메시지 1회 왕복, 원본 freeze 시 더 늦음)까지 같은 ID를 가진다. BroadcastChannel이 없으면 감지하지 않는다                                                        | 식별 전용이라 의존 기능 없음. 값은 필요할 때 `getSessionId()`로 읽고 부팅 시 캐시하지 않는다                                                                      |
| L5  | 업그레이드 직후 동시에 부팅한 탭들은 모두 legacy 값을 이어받을 수 있다                                                                                                                                                            | 업그레이드 전 공유 상태와 같은 결과라 허용                                                                                                                        |
| L6  | 한 탭에서 같은 origin 문서 여러 개가 각각 mocking-gui를 띄우는 구성(같은 origin iframe)은 세션 ID가 문서마다 달라질 수 있다                                                                                                       | 탭당 boundary 1개를 지원 범위로 문서화                                                                                                                            |

## 8. 릴리스

- 권고(O1): 1.x minor. `feat(store): …` 커밋, `BREAKING CHANGE` footer 없음. 릴리스 노트에 "동작 변경" 절을 두고 L1–L3, 이관 동작, `applyScenario` 매체 변경(`./experimental`)을 적는다.
- 근거: 공개 entry export·타입 변경 없음, 1.0.x 상태 이관, 바뀐 주입 API는 semver 밖(ADR-0007), 저장 envelope은 라이브러리 내부 형식(`serialize.ts:6-28`).
- 반대 근거: "브라우저를 닫아도 유지되던 저장 시나리오"가 탭 범위로 줄어든다. 이를 계약 변경으로 보면 2.0.0이다.
- 브랜치: openapi-codegen R1에 따라 main이 2.0.0 BREAKING 커밋을 먼저 받으면 1.x 릴리스는 `release/1.x`에서 발행한다. Phase 4 release-manager가 확정한다.

## 9. 미결 사항

`executions/phase1-analysis.md` §7 O1–O5.
