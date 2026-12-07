---
version: 1.0.0
name: 'Phase 1 분석 — 탭 단위 handler 상태(sessionStorage)와 세션 ID'
type: execution
run_id: 2026-11-30-session-storage
phase: 1
status: awaiting_approval
description: 'handler store persist를 localStorage에서 sessionStorage로 옮기고(1회 legacy 이관), 탭마다 중복 없는 세션 ID를 발급하는 설계 초안. SSR 동기화 쿠키는 변경하지 않는다.'
---

# Phase 1 분석 — 탭 단위 handler 상태(sessionStorage)와 세션 ID

- 기준: `feat/session-storage` = `main` 016da2f (v1.0.9)
- 담당: system-architect (product-planner 범위 결정은 사용자 확정 D1–D3로 대체)
- 릴리스 대상: 1.x minor 권고 (Phase 4 release-manager 확정, §7 O1)
- 관련 run: `2026-11-16-openapi-codegen`(AC8, R1), `2026-11-16-v2-architecture-redesign`(D-6 `mocking_sid`, 진단 D9)
- 상태: 결정 요청 사항(§7 O1–O5) 확정 대기. `spec.md`(draft)와 ADR-0014·0015(Proposed)를 함께 등재하였다.
- Archive sweep: 90일 이상 지난 완료 run 없음 (이동 대상 없음).

## 1. 요구사항

1. handler 상태(`handlerConfigs`·`scenarios`·`activeScenarioId`)를 탭(브라우저 세션)마다 따로 보관한다. 한 탭의 선택이 다른 탭에 영향을 주지 않는다.
2. 탭마다 세션 ID를 발급한다. 탭 복제로 ID가 복사되어도 중복되지 않게 한다.
3. 1.0.x 사용자가 업그레이드해도 직전 상태를 한 번은 이어받는다.

### 1.1 확정 사항 (사용자 결정, 재논의 대상 아님)

| ID  | 항목    | 내용                                                                                                                                                                                                                                                                                                                                                                                                                                     | 확정               |
| --- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| D1  | 범위    | handler store persist 전체(`MOCKING_GUI_HANDLERS`: `handlerConfigs`·`scenarios`·`activeScenarioId`)를 sessionStorage로 옮긴다. panel store(`MOCKING_GUI_PANEL`: 검색어·method 필터·active-only·위치·크기)는 localStorage에 둔다. 결과: 패널에서 저장한 시나리오는 탭을 닫으면 사라지고, `config.scenarios` 시나리오는 세션마다 다시 시드된다                                                                                             | 사용자, 2026-11-30 |
| D2  | 새 세션 | sessionStorage가 빈 세션은 기본값으로 시작한다. localStorage `MOCKING_GUI_HANDLERS`의 기존 값은 업그레이드 후 처음 부팅하는 세션으로 한 번 이관하고 localStorage에서 삭제한다(이후 탭은 기본값). openapi-codegen AC8(`type: 'Swagger'` 1.x fixture 기동)을 깨지 않아야 한다                                                                                                                                                              | 사용자, 2026-11-30 |
| D3  | 세션 ID | 탭마다 UUID를 sessionStorage에 두고, 탭 복제·`window.open`으로 복사된 ID는 감지하여 나중에 뜬 탭이 재발급한다. ID는 서버로 보내지 않는다. `mocking_gui_sync` 쿠키는 현행 유지(마지막으로 상태를 바꾼 탭 기준, 전 탭 공유). SSR + 다중 탭의 불일치는 알려진 제약으로 문서화한다. 노출은 최소(내부 getter·디버그 수준)로 하고, 패널 표시는 범위 밖이다. v2 D-6 `mocking_sid`와 이름·형식을 싸게 맞출 수 있으면 맞추되 v2에 의존하지 않는다 | 사용자, 2026-11-30 |

## 2. 현행 구조 진단

경로는 `packages/mocking-gui/` 기준이다. zustand는 `^4.4.7`, 설치본은 4.5.7(`node_modules/.pnpm/zustand@4.5.7…/esm/middleware.mjs`, 이하 `mw`)이다.

| ID  | 현행 구조                                                                                                                                                  | 결과                                                                                                                                                                      | 근거                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | handler store는 `persist`의 기본 storage(`createJSONStorage(() => localStorage)`)를 쓴다                                                                   | origin당 상태 1벌을 모든 탭이 공유                                                                                                                                        | `src/store/useHandlerStore.ts:33-34,238-246`, `mw:440`                                                                                                                                                               |
| S2  | 탭 간 구독(`storage` 이벤트 등)이 없다                                                                                                                     | 탭이 서로의 저장값을 덮어쓰고, 다음 새로고침에서 다른 탭 상태가 보인다(v2 진단 D9)                                                                                        | `src/store/useHandlerStore.ts` 전체                                                                                                                                                                                  |
| S3  | storage가 동기면 hydrate도 동기로, `create()` 시점(모듈 평가)에 끝난다. hydrate는 version migrate가 있을 때만 다시 쓴다                                    | 이관 로직을 storage 안에 두면 hydrate와 같은 시점에 동기로 실행된다. showcase·`config.scenarios` 시드 순서가 이 성질에 기대고 있다                                        | `mw:278-301`(toThenable), `mw:487-526`, `mw:565-567`; `src/hooks/useSetupMockingGUIWorker.ts:96-115`; `examples/showcase/src/main.tsx:24-34`                                                                         |
| S4  | `createJSONStorage`는 getter 예외만 잡는다. getter가 던지면 storage 없음 모드가 되어 `set`마다 경고한다. `setItem` 예외는 잡지 않는다                      | sessionStorage 차단(SecurityError) 시 경고가 반복되고, QuotaExceededError는 store action 밖으로 전파된다                                                                  | `mw:247-253`, `mw:453-464`, `mw:465-470`                                                                                                                                                                             |
| S5  | Node 25+는 `globalThis.sessionStorage`를 기본 제공한다(프로세스 단위 메모리). `localStorage`는 `--localstorage-file` 없이 `undefined`와 경고를 낸다        | 맨 전역 `sessionStorage`를 참조하면 SSR 요청 간·테스트 간 상태가 섞인다. 로컬 v26.13.0에서 `typeof sessionStorage === 'object'` 확인. CI는 Node 22(`.nvmrc`)라 둘 다 없다 | `node -e` 확인(2026-11-30), `.nvmrc`                                                                                                                                                                                 |
| S6  | vitest 기본 환경은 node이며 store 테스트에 `window`가 없다                                                                                                 | 새 storage가 `window` 가드를 따르면 기존 store 테스트는 영향이 없다. 저장 동작 테스트는 `// @vitest-environment jsdom`이 필요                                             | `vitest.config.ts`(environment 미지정), `src/store/useHandlerStore.test.ts`                                                                                                                                          |
| S7  | 쿠키 동기화는 `handlerConfigs`·`handlers` 변경마다 쓰며, 부팅 시 `setupInitialState`도 변경으로 친다                                                       | 탭을 열기만 해도 공유 쿠키가 그 탭 상태로 바뀐다. 지금은 모든 탭이 같은 상태라 결과가 같지만, 탭별 상태가 되면 새 탭이 기본값을 쿠키에 쓴다                               | `src/store/useHandlerStore.ts:256-263`, `src/hooks/useSetupMockingGUIWorker.ts:115`                                                                                                                                  |
| S8  | `PERSIST_VERSION = 0`을 store와 `serializeScenario`가 공유한다                                                                                             | 값을 올리면 migrate 없는 저장값은 버려지고(`console.error`) 주입 payload도 바뀐다                                                                                         | `src/constants/key.ts:6-16`, `src/api/scenario/serialize.ts:42-56`, `mw:498-510`                                                                                                                                     |
| S9  | `./experimental`의 `serializeScenario`는 `{ key: 'MOCKING_GUI_HANDLERS', value }`를 만들고, `applyScenario`는 init script에서 `window.localStorage`에 쓴다 | 매체가 바뀌면 init script·테스트 stub·Cypress 문서 예시가 함께 바뀌어야 한다                                                                                              | `src/api/scenario/serialize.ts:30-56`, `src/api/scenario/adapter.ts:70-76`, `src/api/scenario/__tests__/unit/adapter.test.ts:49-71,97-104`, `docs/guide/usage/scenario-guide.md:98-106`, `src/experimental.ts:12-18` |
| S10 | 시나리오 id를 `crypto.randomUUID()`로 만든다                                                                                                               | `randomUUID`는 보안 컨텍스트 전용이다. `http://192.168.x.x` 같은 LAN 개발 주소에서는 시나리오 저장이 TypeError로 실패한다(기존 결함). 세션 ID도 같은 제약을 받는다        | `src/store/useHandlerStore.ts:132`                                                                                                                                                                                   |
| S11 | `config.scenarios`는 부팅마다 `initScenarios`로 시드하며, 같은 id가 이미 있으면 건너뛴다                                                                   | 세션 저장소로 바뀌어도 동작은 같다(세션마다 재시드). JSDoc의 "a visitor's own edits survive a reload" 문구는 탭 범위로 고쳐야 한다                                        | `src/store/useHandlerStore.ts:77-83`, `src/hooks/useSetupMockingGUIWorker.ts:96-111`, `src/types/config.ts:72-75`                                                                                                    |
| S12 | showcase가 `MOCKING_GUI_HANDLERS`를 localStorage에서 직접 읽고 쓴다                                                                                        | 이관 후 localStorage가 비어 preview·진행 표시가 동작하지 않는다(시드는 legacy 경로로 우연히 동작)                                                                         | `examples/showcase/src/mocks/seedDefaults.ts:19-54`, `examples/showcase/src/lib/mockState.ts:8,26-35`, `examples/showcase/src/main.tsx:27`                                                                           |
| S13 | panel store도 기본 localStorage storage를 쓴다(D1로 매체 유지)                                                                                             | S4·S5와 같은 위험이 있다(Node 25+에서 `localStorage`가 `undefined`이면 `set` 시 TypeError). 기존 결함이며 서버에서는 `set`이 호출되지 않아 실제 영향은 확인되지 않았다    | `src/store/usePanelStore.ts:31-63`, `mw:247-276`                                                                                                                                                                     |
| S14 | Next 예시는 boundary를 `dynamic(…, { ssr: false })`로 불러오지만, 사용자는 client component에서 바로 import할 수 있다                                      | store 모듈이 서버에서 평가될 수 있다. import 시점 부수효과(BroadcastChannel 생성 등)는 Node 프로세스에 남는다                                                             | `examples/next-app-router/app/Provider.tsx:9-16`                                                                                                                                                                     |
| S15 | localStorage 영속을 전제로 쓴 지식 베이스·명세가 있다                                                                                                      | Phase 4에서 갱신 대상                                                                                                                                                     | §4.3                                                                                                                                                                                                                 |

## 3. 설계안

### 3.1 전체 구조

```text
                       ┌─────────────── 브라우저 탭 1개 (문서) ───────────────┐
 localStorage          │ sessionStorage                                       │
 ├ MOCKING_GUI_PANEL ◀─┼─ usePanelStore (변경 없음, D1)                        │
 └ MOCKING_GUI_HANDLERS│ ├ MOCKING_GUI_HANDLERS ◀─ useHandlerStore            │
   (1.0.x legacy) ─────┼─┤   (createHandlerStateStorage: 비어 있으면 legacy 1회 이관)
                       │ └ MOCKING_GUI_SESSION_ID ◀─ session identity          │
                       │        ▲  probe / taken                               │
                       └────────┼──────────────────────────────────────────────┘
                                ▼
                    BroadcastChannel 'mocking-gui:session' (같은 origin의 다른 탭)

 document.cookie: mocking_gui_sync ◀─ 상태를 바꾼 탭이 기록 (변경 없음, D3)
```

### 3.2 handler store 저장소 (ADR-0014)

`src/store/webStorage.ts`(신규)에 zustand `StateStorage`를 두고 `persist({ storage: createJSONStorage(() => handlerStateStorage) })`로 연결한다.

| 동작                | 규칙                                                                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 저장소 확인         | `typeof window === 'undefined'`이면 없음. `window.sessionStorage` 접근을 try/catch로 감싸 SecurityError면 없음. 맨 전역 `sessionStorage`·`localStorage`는 참조하지 않는다(S5)                                                           |
| `getItem(name)`     | sessionStorage 값이 있으면 반환. 없으면 legacy 이관(아래) 결과를 반환                                                                                                                                                                   |
| legacy 이관         | localStorage `MOCKING_GUI_HANDLERS`가 없으면 `null`(기본값). JSON이 아니면 삭제 후 `null`. 맞으면 같은 문자열을 sessionStorage에 쓰고, 성공했을 때만 localStorage에서 삭제한 뒤 반환. 쓰기 실패 시 이 문서에만 쓰고 localStorage는 둔다 |
| `setItem`           | 실패(QuotaExceededError·SecurityError)를 잡고 문서당 1회 `console.warn('[MockingGUI] sessionStorage is unavailable …')`. 예외를 던지지 않는다(S4)                                                                                       |
| `removeItem`        | sessionStorage에서만 삭제                                                                                                                                                                                                               |
| 서버(`window` 없음) | `getItem` → `null`, 나머지는 no-op, 경고 없음                                                                                                                                                                                           |

- 값은 변환하지 않는다. version 검사와 `setupInitialState` → `validateAndUpdateStoredConfig` 경로가 그대로 적용되므로 openapi-codegen AC8의 `type: 'Swagger'` 처리 방식이 바뀌지 않는다.
- hydrate는 지금처럼 동기다(S3). 이관도 모듈 평가 시점에 끝나므로 `config.scenarios` 시드 순서(`useSetupMockingGUIWorker.ts:97-101` 주석)와 showcase 시드 순서가 유지된다.
- **consume-on-read**: 빈 세션이 시작될 때 legacy 값이 있으면 소비한다. 업그레이드 직후 한 번이 정상 경로다. 값이 다시 생기는 경우는 (a) 아직 새로고침하지 않은 구버전 탭이 계속 localStorage에 쓰는 경우, (b) 테스트 도구가 localStorage에 시드하는 경우뿐이며, 둘 다 다음 빈 세션이 그 값을 이어받는 것이 기대 동작이다(§3.5).
- **동시 부팅**: 업그레이드 직후 두 탭이 거의 같은 순간 부팅하면 둘 다 legacy 값을 읽을 수 있다. localStorage에는 원자적 take가 없고, Web Locks는 비동기·보안 컨텍스트 전용이라 hydrate를 비동기로 바꿔야 한다. 두 탭이 업그레이드 전 공유 상태에서 출발하는 결과이므로 허용한다.

### 3.3 키 상수와 `PERSIST_VERSION`

```ts
/** Keys in `window.sessionStorage` — one browser tab (session). */
export const SESSION_STORAGE_KEY = {
  MOCKING_GUI_HANDLERS: 'MOCKING_GUI_HANDLERS',
  MOCKING_GUI_SESSION_ID: 'MOCKING_GUI_SESSION_ID',
} as const;

/** Keys in `window.localStorage` — shared by every tab of the origin. */
export const LOCAL_STORAGE_KEY = {
  MOCKING_GUI_PANEL: 'MOCKING_GUI_PANEL',
  /** Where 1.0.x kept the handler store. Consumed by an empty session, then removed. */
  LEGACY_MOCKING_GUI_HANDLERS: 'MOCKING_GUI_HANDLERS',
} as const;
```

- 매체별로 상수를 나눠 `LOCAL_STORAGE_KEY`가 매체를 잘못 가리키는 문제를 없앤다. `LOCAL_STORAGE_KEY.MOCKING_GUI_HANDLERS`가 사라지므로 기존 사용처 3곳(`useHandlerStore.ts:239`, `serialize.ts:53`, `serialize.test.ts:30`)이 컴파일 오류로 드러나 각자 매체를 고르게 된다. 상수는 어떤 entry에서도 export하지 않는다(내부).
- 키 문자열은 그대로 둔다. `serializeScenario().key`가 바뀌지 않고, legacy 조회는 "같은 키, 다른 매체"가 된다.
- `PERSIST_VERSION`은 0을 유지한다. envelope 형태(`{ state: { handlerConfigs, scenarios, activeScenarioId }, version }`)가 같고, 매체는 version의 대상이 아니다. 올리면 migrate 없는 legacy 값이 버려져(`mw:498-510`) D2 이관이 무력화되고, `serializeScenario` 출력도 바뀐다. 형태가 바뀔 때의 절차(`serialize.ts:14-22`)는 그대로 유효하다.

### 3.4 세션 ID (ADR-0015)

| 항목        | 결정                                                                                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 형식        | UUID v4 소문자 36자. RFC 6265 cookie-octet 범위라 v2 `mocking_sid` 쿠키가 변환 없이 실을 수 있다                                                                                                                                                                                         |
| 생성        | `src/utils/common/id.ts` `createId()`: `crypto.randomUUID` → `crypto.getRandomValues`(비보안 컨텍스트에서도 제공)로 v4 조립 → `Math.random` v4. 식별 전용이라 마지막 대체가 허용된다                                                                                                     |
| 저장        | sessionStorage `MOCKING_GUI_SESSION_ID`. 형식이 맞지 않는 값은 재발급                                                                                                                                                                                                                    |
| 중복 감지   | BroadcastChannel `mocking-gui:session`. 문서마다 메모리 전용 `instanceId`를 둔다. 상속한 ID(부팅 시 이미 저장돼 있던 ID)로 부팅하면 `probe { sid, from }`를 보낸다. 같은 sid를 쓰는 다른 문서는 `taken { sid, from, to }`로 답한다. probe를 보낸 쪽(나중 문서)만 새 ID를 발급·저장한다   |
| 동시 부팅   | 같은 ID를 상속한 두 문서가 동시에 probe하면 서로 `taken`을 받아 둘 다 재발급한다(UUID라 서로 다름). 타이머·대기 구간을 두지 않는다                                                                                                                                                       |
| 늦은 응답   | 원본 탭이 freeze 상태면 응답이 늦게 오고, 복제 탭은 그때 ID를 바꾼다. 원본 탭이 discard된 경우 복제 탭이 ID를 유지하고, 원본 탭이 다시 로드될 때 그쪽이 재발급한다. 살아 있는 문서 사이의 유일성은 결국 보장되지만 즉시 보장은 아니다(L4)                                                |
| bfcache     | `pagehide`에서 채널을 닫고 `pageshow`(persisted)에서 다시 열어 probe한다. 새로고침 때 이전 문서는 새 문서 스크립트 실행 전에 `pagehide`로 닫히므로 새로고침에서 ID가 바뀌지 않는다                                                                                                       |
| 채널 없음   | `BroadcastChannel`이 없거나 생성자가 던지면 ID만 발급하고 감지는 생략한다(L4)                                                                                                                                                                                                            |
| 초기화 시점 | `ensureSessionIdentity()`(idempotent 싱글턴)를 `useSetupMockingGUIWorker`의 mount effect에서 호출한다. import 시점 부수효과를 두지 않는다 — Node 18+는 전역 BroadcastChannel이 있어 열면 이벤트 루프가 유지된다(S14). React unmount 시 해제하지 않는다(ID는 컴포넌트가 아니라 문서 단위) |
| 노출        | 내부 `getSessionId(): string \| null`(`src/utils/browser/session.ts`). 어떤 entry에서도 export하지 않는다. 디버그는 DevTools → Application → Session Storage의 `MOCKING_GUI_SESSION_ID`로 확인한다                                                                                       |
| 미전송      | 쿠키·헤더·요청 어디에도 넣지 않는다. `mocking_gui_sync` 쿠키 형식·기록 시점은 변경 없음                                                                                                                                                                                                  |
| 테스트 구조 | `createSessionIdentity({ storage, openChannel, createId })` 팩토리에 의존성을 주입한다. 단위 테스트는 메모리 bus fake로 "같은 저장소를 공유하는 두 문서"를 만든다                                                                                                                        |

이름: 저장 키는 v1 저장 키 체계(`MOCKING_GUI_*`)를 따른다. v2 D-6은 Proposed 초안이므로 v1 저장 키를 v2 쿠키 이름(`mocking_sid`)에 묶지 않고, 값 형식만 맞춘다(ADR-0015 대안 E).

### 3.5 주입 API · 테스트 도구 (`./experimental`)

| 대상                                | 변경                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serializeScenario`                 | 출력(key·value) 변경 없음. JSDoc의 대상 매체를 sessionStorage로 정정. `ScenarioStateEntry` 타입 변경 없음                                                                                                                                                                                                                              |
| `applyScenario`                     | init script가 `window.sessionStorage.setItem`을 호출한다. origin 가드 유지. Playwright `addInitScript`는 모든 문서(이동·새 page·같은 origin frame)마다 실행되므로 페이지마다 시드되고, 이동 시 다시 덮어쓰는 현행 의미가 유지된다. sessionStorage는 page마다 따로라 page마다 시드가 필요한데, context 단위 init script가 이를 충족한다 |
| WebdriverIO                         | `addInitScript`(BiDi preload script)도 문서마다 실행되므로 같다                                                                                                                                                                                                                                                                        |
| Cypress 문서 예시                   | `win.localStorage.setItem` → `win.sessionStorage.setItem`                                                                                                                                                                                                                                                                              |
| 아직 localStorage에 시드하는 사용자 | 새 세션(테스트마다 새 context)의 첫 부팅에서 legacy 경로로 소비되어 그대로 동작한다. 같은 세션에서 두 번째로 localStorage에 시드하면 sessionStorage 값이 우선하여 무시된다. 문서에 호환 경로와 전환 방법을 적는다                                                                                                                      |

`./experimental`은 semver 보장 밖(ADR-0007)이므로 `applyScenario`의 기록 매체 변경은 정책 범위 안이다.

### 3.6 예제 · 문서

- showcase: `seedDefaults.ts`·`lib/mockState.ts`를 sessionStorage로 전환하고, `main.tsx:27` 주석을 고친다. "Returning visitors are left alone" 문구는 "같은 탭의 새로고침은 방문자 설정 유지, 새 탭은 데모 기본값"으로 바꾼다.
- docs: `scenario-guide.md`(Cypress·WebdriverIO 문구, 시나리오 보존 범위), `gui-guide.md`(Scenarios 탭 보존 범위), `api-guide.md`(쿠키 동기화 절에 다중 탭 제약), `troubleshooting.md`(새 탭 기본값, SSR이 다른 탭 상태를 보이는 경우).
- JSDoc: `types/config.ts:72-75`(`scenarios`), `utils/handler/core.ts:46-49`, `api/scenario/serialize.ts`·`adapter.ts`, `__tests__/entries/experimental.surface.test.ts:21` 주석.

### 3.7 SSR 다중 탭 — 알려진 제약 (D3)

쿠키는 origin 단위라 모든 탭이 하나를 공유한다. 쿠키는 상태를 바꾼 탭이 쓰며, 부팅(`setupInitialState`)도 변경에 포함된다(S7).

| 순서 | 동작                                       | 쿠키               | 결과                                                       |
| ---- | ------------------------------------------ | ------------------ | ---------------------------------------------------------- |
| 1    | 탭 A에서 handler X를 variant Error로 설정  | A 상태(X=Error)    | —                                                          |
| 2    | 탭 B를 새로 연다(sessionStorage 비어 있음) | B 상태(기본값)     | B의 첫 SSR 요청은 A 상태로 렌더되고, B 클라이언트는 기본값 |
| 3    | 탭 A를 새로고침                            | 요청 시점은 B 상태 | A의 SSR 첫 렌더는 기본값, A 클라이언트는 X=Error           |
| 4    | 탭 A 부팅 완료                             | A 상태             | A의 다음 SSR 요청부터 일치                                 |

- 우회: 해당 탭을 한 번 더 새로고침하거나 handler를 한 번 조작해 쿠키를 그 탭 상태로 맞춘다. CSR 전용이면 `ssrSync: false`.
- 근본 해결: 탭별 서버 상태(v2 D-6 `mocking_sid` + SessionStore). 이 run의 ID는 그때 그대로 쓸 수 있는 형식이다.
- 후속 후보(이번 범위 밖, D3): 보이는 탭이 쿠키를 다시 쓰게 하는 방식(`visibilitychange` → visible 시 재기록, `useSetupMockingGUIWorker.ts:80-94`에 이미 visibility 처리 있음). 탭 전환 후 새로고침하는 흔한 경우의 불일치를 줄이지만 새 탭 첫 렌더는 해결하지 못한다.

## 4. 영향 범위

### 4.1 패키지 소스 (`packages/mocking-gui/`)

| 구분 | 파일                                                                                                     | 변경                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 수정 | `src/constants/key.ts`                                                                                   | `SESSION_STORAGE_KEY` 신설, `LOCAL_STORAGE_KEY`를 panel·legacy로 재구성, `PERSIST_VERSION` 주석 보강 |
| 신규 | `src/store/webStorage.ts` (+ `webStorage.test.ts`, jsdom)                                                | `resolveWebStorage(kind)`, `createHandlerStateStorage()`(legacy 이관·경고 1회)                       |
| 수정 | `src/store/useHandlerStore.ts`                                                                           | `name`·`storage` 옵션 교체. O2 승인 시 `crypto.randomUUID()` → `createId()`                          |
| 수정 | `src/store/usePanelStore.ts`                                                                             | 키 상수 import 변경. O3 승인 시 `resolveWebStorage('localStorage')` 사용(매체 동일)                  |
| 신규 | `src/utils/common/id.ts` (+ test)                                                                        | `createId()`                                                                                         |
| 신규 | `src/utils/browser/session.ts` (+ test)                                                                  | `createSessionIdentity`, `ensureSessionIdentity`, `getSessionId`                                     |
| 수정 | `src/hooks/useSetupMockingGUIWorker.ts`                                                                  | mount effect에서 `ensureSessionIdentity()` 호출                                                      |
| 수정 | `src/api/scenario/serialize.ts`, `adapter.ts`                                                            | 상수 import, init script 매체, JSDoc                                                                 |
| 수정 | `src/api/scenario/__tests__/unit/adapter.test.ts`, `serialize.test.ts`                                   | sessionStorage stub, 상수 이름                                                                       |
| 수정 | `src/types/config.ts`, `src/utils/handler/core.ts`, `src/__tests__/entries/experimental.surface.test.ts` | 주석·JSDoc                                                                                           |
| 수정 | `src/components/features/scenario-section/ScenarioGuide.tsx`                                             | O4 승인 시 안내 1줄                                                                                  |
| 신규 | store hydrate 테스트(jsdom)                                                                              | legacy fixture(`type: 'Swagger'` 포함) 이관·기동                                                     |

### 4.2 예제 · 문서

| 영역     | 파일                                                                                                  | 변경                      |
| -------- | ----------------------------------------------------------------------------------------------------- | ------------------------- |
| examples | `examples/showcase/src/mocks/seedDefaults.ts`, `src/lib/mockState.ts`, `src/main.tsx`                 | sessionStorage 전환, 주석 |
| docs     | `docs/guide/usage/scenario-guide.md`, `gui-guide.md`, `api-guide.md`, `docs/guide/troubleshooting.md` | §3.6                      |

### 4.3 지식 베이스 · 명세 (Phase 4)

| 파일                                                                             | 내용                                                     |
| -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `.agents/skills/quality-standard/reference/critical-checkpoints.md:22`           | "브라우저 종료 후 localStorage 복원" 점검 항목 → 탭 범위 |
| `.agents/skills/harness-core/reference/mocking-gui-system-architecture.md:13,41` | "브라우저를 닫아도 유지" 기술                            |
| `.agents/skills/harness-core/reference/library-structure.md:58,122-124`          | `constants/key.ts` 설명, "LocalStorage (Browser)" 절     |
| `.agents/skills/browser-msw-expert/reference/mocking-gui-integration.md:36`      | "LocalStorage → Worker"                                  |
| `.agents/skills/scenario-orchestration/reference/scenario-schema.md:3`           | 시나리오 저장 위치                                       |
| `agent-artifacts/specs/entry-point-policy.md:39`, ADR-0007:33                    | "`serializeScenario`는 localStorage 키/값" 문구          |

## 5. 리스크

| ID  | 내용                                                                                       | 심각도 | 대응(안)                                                                    |
| --- | ------------------------------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------- |
| R1  | 패널에서 저장한 시나리오가 탭을 닫으면 사라짐(D1 결과)                                     | 중간   | 문서, Scenario 탭 안내 1줄(O4), Export·Share 코드 → `config.scenarios` 안내 |
| R2  | 새 탭이 기본값을 공유 쿠키에 써서 SSR 불일치가 지금보다 자주 발생(§3.7)                    | 중간   | 알려진 제약 L1·우회 문서화, v2 D-6, visibility 재기록 후속 후보             |
| R3  | Node 25+ 전역 `sessionStorage`(프로세스 공유)를 잘못 참조하면 SSR 요청·테스트 간 상태 혼입 | 중간   | `window.sessionStorage`만 가드 뒤에서 참조(ADR-0014), AC11                  |
| R4  | SSR 중 BroadcastChannel 생성 시 Node 이벤트 루프 유지                                      | 낮음   | mount effect에서만 초기화(ADR-0015), AC18                                   |
| R5  | localStorage에 시드하던 테스트 도구가 같은 세션 두 번째 시드에서 다르게 동작               | 낮음   | consume-on-read 호환 경로, 문서 예시 전환                                   |
| R6  | main에 2.0.0 BREAKING 커밋이 먼저 들어간 뒤 이 변경이 병합됨(openapi-codegen R1)           | 중간   | Phase 4에서 브랜치·버전 확정. 1.x 릴리스면 `release/1.x`로 cherry-pick      |
| R7  | 중복 ID 감지 공백(채널 없음, 원본 탭 freeze·discard)                                       | 낮음   | 식별 전용이라 의존 기능 없음, eventual 유일성 문서화(L4)                    |

## 6. ADR

| ID       | 제목                                                                               | 상태     | 기존 ADR 관계                                                                                      |
| -------- | ---------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| ADR-0014 | Handler store persists to sessionStorage with a one-time legacy migration          | Proposed | ADR-0001·0002·0008(Accepted) 변경 없음, ADR-0004 적용 범위 명시, ADR-0007(Proposed) 문구 갱신 대상 |
| ADR-0015 | Per-tab session ID with BroadcastChannel duplicate detection (identification only) | Proposed | v2 D-6(초안)과 값 형식 호환, 의존 없음                                                             |

Accepted ADR 점검 결과는 다음과 같다. 대체(supersede) 대상은 없다.

- **ADR-0001** (쿠키 기반 SSR 저장소): SSR 전달 수단은 쿠키 그대로다. 대안 B(Web Storage 기각)는 SSR 전달 수단에 대한 판단이며, 이번 변경은 클라이언트 영속 매체만 바꾼다. 다만 ADR-0001은 "브라우저당 클라이언트 상태 1벌"을 암묵 전제로 했고, 탭별 상태에서는 쿠키가 마지막 기록 탭을 반영한다. 결정을 바꾸지 않으므로 대체 ADR 대신 ADR-0014와 spec §7(L1)에 제약으로 기록한다.
- **ADR-0002** (즉시 동기화): 변경 없음. 다중 탭에서는 마지막 기록이 이긴다.
- **ADR-0004** (환경별 오류 처리): 동기화 로직의 개발 모드 fail-fast는 쿠키 경로에 그대로 적용된다. Web Storage 가용성은 코드 결함이 아닌 환경 조건이라 throw하면 패널 전체가 멈추므로, 경고 1회 + 메모리 동작으로 처리한다. "silent failure 금지" 원칙은 경고로 충족한다(ADR-0014에 범위 명시).
- **ADR-0008** (쿠키 형식·예산): 변경 없음.

Proposed·타 run 점검:

- **ADR-0007** (entry 정책, Proposed): `applyScenario` 매체 변경은 `./experimental` 정책 범위 안이다. "`serializeScenario` is a pure localStorage encoder"(ADR-0007:33)와 active spec `entry-point-policy.md:39` 문구는 Phase 4 freshness 점검에서 갱신한다.
- **openapi-codegen AC8 · K5**: legacy 값은 변환 없이 이관되므로 `type: 'Swagger'` 재설정 경로가 같다. 다만 이 run 이후 1.x 사용자 상태는 sessionStorage에 있으므로, AC8 fixture를 "localStorage(1.0.x legacy)와 sessionStorage(1.1.x) 양쪽"으로 넓히고 legacy 경로를 2.0.0에서도 유지할지 그 run에서 정해야 한다(O5). K5(1.x 호환 처리 없음)는 Swagger 데이터 변환에 관한 것이라 충돌하지 않는다.
- **v2 redesign**: D9(탭 간 덮어쓰기)는 동기화가 아니라 격리로 해소된다. D-5 세션 override·D-6 `mocking_sid`와 방향이 같다. v2 M2의 BroadcastChannel 사용과 채널 이름(`mocking-gui:session`)이 겹치지 않도록 이름에 용도를 넣었다.

## 7. 결정 요청 사항

| ID  | 항목                    | 권고                                                                                                                                                                                                | 대안                                                                                                       |
| --- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| O1  | 릴리스 등급             | 1.x minor(1.1.0), `BREAKING CHANGE` footer 없음, 릴리스 노트에 "동작 변경" 절. 공개 API·타입 변경이 없고 기존 상태를 이관하며, 바뀐 주입 API는 `./experimental`(semver 밖)이다. 최종 결정은 Phase 4 | 2.0.0(영속 범위 변화를 계약 변경으로 간주) — openapi-codegen의 2.0.0과 함께 발행                           |
| O2  | 시나리오 id 생성        | `addScenario`(`useHandlerStore.ts:132`)도 `createId()`로 교체. 보안 컨텍스트 동작은 같고, LAN http 주소에서 시나리오 저장 실패(S10)가 사라진다                                                      | 이번 범위에서 제외, 별도 fix                                                                               |
| O3  | panel store 저장소 가드 | panel store도 `resolveWebStorage('localStorage')`를 쓴다. 매체·키·동작은 같고 Node 25+ 위험(S13)만 없앤다                                                                                           | 변경 없음(D1 문자 그대로)                                                                                  |
| O4  | Scenario 탭 안내        | `ScenarioGuide.tsx`에 1줄 추가: "Saved scenarios last for this tab. Export them or add them to `config.scenarios` to keep them."                                                                    | 문서에만 기술                                                                                              |
| O5  | legacy 읽기 경로        | consume-on-read를 1.x 동안 유지. 2.0.0에서 유지 여부는 openapi-codegen run(AC8)·v2와 함께 결정                                                                                                      | 최초 이관 후 localStorage 표식을 남겨 영구 비활성 — localStorage 시드 호환(§3.5)과 구버전 탭 인계가 사라짐 |

## 8. 후속 절차 (승인 시)

1. O1–O5 결정을 `approvals/phase1-gate.md`에 기록하고, 대안이 채택된 항목은 ADR-0014·0015와 `spec.md`를 고친다.
2. openapi-codegen run에 AC8 fixture 범위(§6)를 전달한다.
3. Phase 2(frontend-engineer) 작업 순서: ① `createId` ② 키 상수 + `webStorage.ts`(이관·가드) + jsdom 테스트 ③ `useHandlerStore`·`usePanelStore` 연결 ④ `session.ts` + fake bus 테스트 + hook 연결 ⑤ `api/scenario` 매체 전환·테스트 ⑥ showcase 전환 ⑦ JSDoc.
4. Phase 3 검증: spec §6 AC1–AC22와 §6.1 수동 확인 M1–M6(Chrome·Firefox·Safari 탭 복제, `target=_blank`, `window.open`, 닫은 탭 다시 열기, Next 예시에서 L1 재현).
5. Phase 4: docs·지식 베이스(§4.3) 갱신, ADR-0007·`entry-point-policy.md` 문구, CHANGELOG "동작 변경" 문구, 릴리스 등급·브랜치 확정.
