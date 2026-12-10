---
version: 1.0.0
name: 'ADR-0014: Handler store persists to sessionStorage with a one-time legacy migration'
type: adr
status: proposed
run_id: 2026-11-30-session-storage
description: 'handler store persist(`MOCKING_GUI_HANDLERS`)를 가드된 sessionStorage 어댑터로 옮기고, sessionStorage가 빈 세션에서 1.0.x localStorage 값을 변환 없이 1회 이관한다. panel store·`PERSIST_VERSION`·`serializeScenario` 출력·SSR 쿠키는 유지한다.'
---

# ADR-0014: Handler store persists to sessionStorage with a one-time legacy migration

**Status**: Proposed
**Date**: 2026-11-30
**Deciders**: System Architect (범위·이관 정책은 사용자 결정 D1·D2, 2026-11-30)
**Affected Stakeholders**: 패널 사용자, SSR(`setupMockingServer`) 사용자, `./experimental` 주입 API 사용자, Frontend Engineer, Testing Specialist
**Links**: `workstreams/2026-11-30-session-storage/spec.md` F1–F3·F5, `executions/phase1-analysis.md` §2 S1–S9·S13, §3.2–3.3, §3.5

---

## Context

### Background (Why?)

handler store(`src/store/useHandlerStore.ts:33-34,238-246`)는 zustand `persist`의 기본 storage를 쓴다. zustand 4.5.7의 기본값은 `createJSONStorage(() => localStorage)`(`esm/middleware.mjs:440`)이므로 origin당 상태 1벌을 모든 탭이 공유하고, 탭 간 구독이 없어 서로의 저장값을 덮어쓴다(v2 진단 D9).

사용자 결정(2026-11-30):

- **D1**: handler store persist 전체(`handlerConfigs`·`scenarios`·`activeScenarioId`)를 sessionStorage로 옮긴다. panel store(`MOCKING_GUI_PANEL`)는 localStorage에 둔다.
- **D2**: 빈 세션은 기본값으로 시작한다. localStorage의 기존 값은 업그레이드 후 첫 세션으로 1회 이관하고 삭제한다. openapi-codegen AC8(`type: 'Swagger'` 1.x fixture 기동)을 깨지 않는다.

설계에 영향을 주는 zustand 4.5.7 동작(`esm/middleware.mjs`, 이하 `mw`):

1. `createJSONStorage`는 getter가 던질 때만 잡는다(247-253). 이 경우 storage 없음 모드가 되어 `set`마다 경고한다(453-464).
2. persist의 `setItem`은 예외를 잡지 않는다(465-470). QuotaExceededError가 store action 밖으로 전파된다.
3. storage가 동기면 hydrate도 동기로, `create()` 시점에 끝난다(278-301, 565-567). hydrate는 version migrate가 있을 때만 다시 쓴다(523-526).
4. 저장 version과 옵션 version이 다르고 `migrate`가 없으면 `console.error` 후 저장값을 버린다(498-510).

환경 조건:

- Node 25+는 `globalThis.sessionStorage`(프로세스 단위 메모리)를 기본 제공한다. 로컬 v26.13.0에서 `typeof sessionStorage === 'object'`, `localStorage`는 `--localstorage-file` 없이 `undefined`와 ExperimentalWarning을 낸다. CI는 Node 22(`.nvmrc`)라 둘 다 없다. 맨 전역 `sessionStorage`를 쓰면 SSR 요청 간, 같은 worker의 테스트 간 상태가 섞인다.
- store 모듈은 client component로 SSR 중에 평가될 수 있다(예시는 `ssr: false`지만 강제가 아님, `examples/next-app-router/app/Provider.tsx:9-16`).
- vitest 기본 환경은 node다(`vitest.config.ts`).

### Technical Evaluation Criteria

- D1·D2 충족: Critical
- hydrate 동기성 유지(`config.scenarios`·showcase 시드 순서): High
- SSR·Node 안전(Node 25+ 전역 포함): High
- 저장소 예외가 store action으로 전파되지 않음: High
- 주입 API(`serializeScenario`) 출력 호환: Medium
- 변경 범위 최소: Medium

---

## Decision

### Final Choice (What?)

**handler store는 가드된 sessionStorage 어댑터(`createHandlerStateStorage`)를 `createJSONStorage`로 감싸 사용하고, 어댑터의 `getItem`이 sessionStorage가 빈 경우에만 1.0.x localStorage 값을 변환 없이 옮긴다.**

1. **저장소 확인** (`src/utils/browser/webStorage.ts`, `resolveWebStorage(kind)`): `typeof window === 'undefined'`이면 `null`. `window[kind]` 접근을 try/catch로 감싸 SecurityError면 `null`. 맨 전역 `sessionStorage`·`localStorage`는 참조하지 않는다.
2. **어댑터 동작** (`src/store/persistStorage.ts`, `createHandlerStateStorage()`, zustand `StateStorage`):
   - `getItem(name)`: sessionStorage 값이 있으면 반환, 없으면 legacy 이관 결과를 반환.
   - `setItem(name, value)`: 실패를 잡고 문서당 1회 `console.warn('[MockingGUI] sessionStorage is unavailable; panel state will not survive a reload.')`. 예외를 던지지 않는다.
   - `removeItem(name)`: sessionStorage에서만 삭제.
   - `window`가 없으면 `getItem` → `null`, 나머지 no-op, 경고 없음.
   - getter가 던지지 않으므로 zustand의 storage 없음 모드(경고 반복)에 들어가지 않는다.
3. **legacy 이관 (consume-on-read)**: localStorage `MOCKING_GUI_HANDLERS`가 없으면 `null`. JSON이 아니면 삭제 후 `null`. JSON이면 같은 문자열을 sessionStorage에 쓰고, 성공 시에만 localStorage에서 삭제한 뒤 반환한다. sessionStorage 쓰기에 실패하면 이 문서에만 값을 쓰고 localStorage는 남긴다. 값은 변환하지 않는다.
4. **키 상수**: `SESSION_STORAGE_KEY { MOCKING_GUI_HANDLERS, MOCKING_GUI_SESSION_ID }`, `LOCAL_STORAGE_KEY { MOCKING_GUI_PANEL, LEGACY_MOCKING_GUI_HANDLERS }`. 문자열은 그대로(`'MOCKING_GUI_HANDLERS'`)이며 상수는 내부 전용이다.
5. **`PERSIST_VERSION`은 0을 유지한다.**
6. **주입 API**: `serializeScenario` 출력은 바뀌지 않는다. `applyScenario`의 init script는 `window.sessionStorage`에 쓴다(origin 가드 유지). 문서의 Cypress 예시는 `win.sessionStorage`로 바꾼다.
7. **panel store**: 매체·키·envelope 변경 없음(D1). 같은 `resolveWebStorage('localStorage')` 가드 적용 여부는 O3로 결정한다.
8. **SSR 쿠키**: 변경 없음. 다중 탭에서 쿠키가 마지막 기록 탭을 반영하는 것은 알려진 제약(spec §7 L1)으로 기록한다.

### Rationale (Why this?)

1. **D2를 hydrate와 같은 시점에 처리**: 이관이 storage 어댑터 안에 있으므로 zustand가 처음 `getItem`을 부르는 순간(모듈 평가 시점, 동기) 끝난다. 별도 부트스트랩 호출이 없어 import 순서에 의존하지 않는다.
   - 근거: hydrate 동기 경로(`mw:278-301,565-567`), showcase가 겪은 import 순서 문제(`examples/showcase/src/main.tsx:24-34`).
2. **값 불변 이관 → 기존 검증 경로 재사용**: 문자열을 그대로 옮기므로 version 검사(`mw:498-510`)와 `validateAndUpdateStoredConfig`가 그대로 적용된다. openapi-codegen AC8의 `type: 'Swagger'` 처리 경로가 이 run 전후로 같다.
3. **SSR·Node 안전**: `window` 가드 뒤에서 `window.sessionStorage`만 참조하므로 Node 25+ 전역 저장소를 건드리지 않는다. 서버에서는 경고 없이 no-op이다.
4. **저장소 예외 격리**: zustand가 잡지 않는 `setItem` 예외(`mw:465-470`)를 어댑터가 흡수한다. 현재는 용량 초과가 store action을 실패시킨다.
5. **`PERSIST_VERSION` 유지**: envelope 형태가 같고 매체는 version의 대상이 아니다. 올리면 migrate 없는 legacy 값이 버려져 D2가 무력화되고 `serializeScenario` 출력도 바뀐다.
6. **같은 키 문자열**: `serializeScenario().key`가 바뀌지 않아 주입 사용자의 코드 수정은 기록 매체 한 곳뿐이다. 아직 localStorage에 시드하는 사용자도 새 세션 첫 부팅에서는 legacy 경로로 동작한다.

---

## Consequences

### Positive Impact (Pros)

✅ 탭마다 handler 선택·시나리오가 독립적으로 유지되고 새로고침에도 남는다.
✅ 1.0.x 상태를 첫 세션이 그대로 이어받는다(type 재설정 등은 기존 검증 경로).
✅ 서버·Node 25+·저장소 차단·용량 초과 환경에서 store가 예외 없이 동작한다.
✅ `serializeScenario` 출력·`PERSIST_VERSION`·쿠키 형식이 그대로다.

### Negative Impact (Cons)

❌ 패널에서 저장한 시나리오가 탭을 닫으면 사라진다(D1 결과, spec L2).
❌ 새 탭이 기본값으로 부팅하며 공유 쿠키를 다시 써서 SSR 불일치가 지금보다 자주 생긴다(spec L1).
❌ 업그레이드 직후 동시에 부팅한 탭들이 모두 legacy 값을 이어받을 수 있다(spec L5).
❌ localStorage에 시드하는 테스트 도구는 같은 세션의 두 번째 시드가 무시된다.

### Mitigations

| Risk                        | Severity | Mitigation Strategy                                                    |
| --------------------------- | -------- | ---------------------------------------------------------------------- |
| 저장 시나리오 유실          | Medium   | 문서, Scenario 탭 안내 1줄(O4), Export·Share 코드 → `config.scenarios` |
| SSR 다중 탭 불일치          | Medium   | 알려진 제약·우회 문서화, v2 D-6, visibility 재기록 후속 후보           |
| 동시 부팅 중복 이관         | Low      | 업그레이드 전 공유 상태와 같은 결과라 허용                             |
| localStorage 시드 사용자    | Low      | 첫 부팅 호환 경로 유지, 문서 예시를 sessionStorage로 전환              |
| Node 25+ 전역 저장소 오참조 | Medium   | 가드된 `resolveWebStorage`만 사용, AC11                                |

---

## Alternatives Considered

### Alternative A: `createJSONStorage(() => sessionStorage)` + 별도 이관 스크립트

**Description**: 기본 어댑터의 getter만 sessionStorage로 바꾸고, store 생성 전에 이관 함수를 호출한다.

**Pros**: 코드가 가장 짧다.

**Cons**: 맨 전역 `sessionStorage`를 참조해 Node 25+에서 프로세스 공유 저장소를 쓴다. getter 예외 시 경고가 반복되고 `setItem` 예외는 그대로 전파된다. 이관 함수를 store 모듈보다 먼저 실행해야 해 import 순서에 의존한다.

**Verdict**: ❌ Not chosen — SSR 안전성과 순서 독립성을 잃는다.

### Alternative B: `PERSIST_VERSION`을 올리고 `migrate`로 처리

**Description**: version 1로 올리고 migrate 함수를 둔다.

**Cons**: `migrate`는 상태 형태를 바꾸는 장치이고 매체를 바꾸지 못한다. 형태는 그대로라 변환할 내용이 없고, `serializeScenario` 출력만 바뀐다.

**Verdict**: ❌ Not chosen — 해결하는 문제가 없다.

### Alternative C: 시나리오 목록은 localStorage, 선택 상태만 sessionStorage

**Description**: persist를 둘로 나눠 사용자 저장 시나리오를 탭 밖에 남긴다.

**Pros**: L2(시나리오 유실)가 없다.

**Cons**: D1(handler store persist 전체 이동, 2026-11-30 확정)과 다르다. 시나리오 삭제·수정이 탭 간에 엇갈리는 문제가 다시 생긴다.

**Verdict**: ❌ Not chosen — 사용자 결정과 충돌. 사용자 요청이 있으면 후속 후보로 다룬다.

### Alternative D: 비동기 storage + Web Locks로 정확히 1회 이관

**Description**: `navigator.locks`로 이관을 직렬화한다.

**Cons**: hydrate가 비동기가 되어 첫 렌더가 기본값으로 시작하고 `config.scenarios` 시드·`setupInitialState` 순서(`useSetupMockingGUIWorker.ts:96-115`)가 깨진다. Web Locks는 보안 컨텍스트 전용이라 LAN http 개발 주소에서 쓸 수 없다.

**Verdict**: ❌ Not chosen — L5를 없애는 이득보다 부팅 순서 위험이 크다.

### Alternative E: localStorage 유지 + BroadcastChannel로 탭 간 상태 동기화

**Cons**: 탭 독립이라는 목표의 반대다.

**Verdict**: ❌ Not chosen.

---

## Related ADRs

- **ADR-0001** (Accepted, 쿠키 기반 SSR 저장소): SSR 전달 수단은 쿠키 그대로이며 대체하지 않는다. ADR-0001 대안 B(Web Storage 기각)는 SSR 전달 수단에 대한 판단이고, 이 ADR은 클라이언트 영속 매체만 바꾼다. ADR-0001이 암묵 전제로 한 "브라우저당 상태 1벌"이 탭별로 바뀌는 영향은 spec §7 L1에 제약으로 기록한다.
- **ADR-0002** (Accepted, 즉시 동기화): 변경 없음. 다중 탭에서는 마지막 기록이 이긴다.
- **ADR-0004** (Accepted, 환경별 오류 처리): 개발 모드 fail-fast는 동기화(쿠키) 경로에 적용된다. Web Storage 가용성은 환경 조건이라 throw하면 패널이 멈추므로 경고 1회로 처리한다. silent failure 금지 원칙은 경고로 충족한다.
- **ADR-0007** (Proposed, entry 정책): `applyScenario` 매체 변경은 `./experimental` 정책 범위 안이다. ADR-0007:33의 "pure localStorage encoder" 문구는 PR #52 리뷰 대응(2026-12-10)에서 "pure storage-entry encoder"로 갱신했다.
- **ADR-0008** (Accepted)·**ADR-0012** (Proposed): 쿠키 형식 변경 없음.
- **ADR-0015**: 세션 ID가 같은 `resolveWebStorage('sessionStorage')`를 사용한다.

---

## Implementation Notes

### Design Considerations

- 신규: `src/utils/browser/webStorage.ts`(`resolveWebStorage`와 가드된 읽기·쓰기·삭제 함수), `src/store/persistStorage.ts`(`createHandlerStateStorage`, `createPanelStateStorage`). 수정: `src/constants/key.ts`, `src/store/useHandlerStore.ts`(`name`·`storage`), `src/store/usePanelStore.ts`(상수 import), `src/api/scenario/serialize.ts`·`adapter.ts`.
- 경고 플래그는 어댑터 인스턴스(문서) 단위다.
- legacy 키 삭제는 sessionStorage 쓰기 성공 뒤에만 한다(데이터 유실 방지).
- 1.x 동안 consume-on-read 경로를 유지하고, 2.0.0 유지 여부는 openapi-codegen run(AC8)·v2와 함께 정한다(O5).

### Testing Approach

- `src/utils/browser/webStorage.test.ts`, `src/store/persistStorage.test.ts`(`// @vitest-environment jsdom`): spec AC1·AC2·AC5–AC8·AC10.
- store hydrate 테스트(`src/store/useHandlerStore.storage.test.ts`): legacy fixture(`type: 'Swagger'` 포함) 이관·기동(AC9), 시나리오 시드 호환(AC20).
- node 환경 테스트(`src/store/serverEnvironment.test.ts`): `globalThis.sessionStorage` spy를 두고 store import·action에서 호출 0회(AC11).
- `src/api/scenario/__tests__/unit/adapter.test.ts`: sessionStorage stub, origin 일치·불일치(AC19). `serialize.test.ts`: 1.0.9 출력 고정값 비교(AC19).

### Monitoring

- 이슈 트래커에서 "새 탭에서 mock이 꺼짐", "저장한 시나리오가 사라짐", "SSR이 다른 상태" 문의를 릴리스 후 2주간 확인하고 troubleshooting 문서에 반영한다.

---

## Decision Log

| Date       | Owner            | Action                                    | Result   |
| ---------- | ---------------- | ----------------------------------------- | -------- |
| 2026-11-30 | 사용자           | D1(범위)·D2(새 세션·legacy 1회 이관) 확정 | Decided  |
| 2026-11-30 | System Architect | 초안 작성                                 | Proposed |

---

## References

- `agent-artifacts/workstreams/2026-11-30-session-storage/spec.md`
- `agent-artifacts/workstreams/2026-11-30-session-storage/executions/phase1-analysis.md`
- `agent-artifacts/workstreams/2026-11-16-openapi-codegen/spec.md` AC8, `executions/phase1-analysis.md` §3.7
- zustand 4.5.7 `esm/middleware.mjs` (`createJSONStorage`, `persist` newImpl)
