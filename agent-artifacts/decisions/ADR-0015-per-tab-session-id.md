---
version: 1.0.0
name: 'ADR-0015: Per-tab session ID with BroadcastChannel duplicate detection (identification only)'
type: adr
status: proposed
run_id: 2026-11-30-session-storage
description: '탭(문서)마다 UUID v4 세션 ID를 sessionStorage에 두고, 탭 복제로 복사된 ID는 BroadcastChannel probe/taken 교환으로 감지해 나중에 뜬 문서가 재발급한다. ID는 서버로 보내지 않고 내부 getter로만 노출한다.'
---

# ADR-0015: Per-tab session ID with BroadcastChannel duplicate detection (identification only)

**Status**: Proposed
**Date**: 2026-11-30
**Deciders**: System Architect (식별 전용·미전송·쿠키 유지는 사용자 결정 D3, 2026-11-30)
**Superseded in part by**: ADR-0018. `experimental.session.endpoint`를 설정한 페이지에서는 이 ID가 탭 session의 이름으로 `mogu_tab` 쿠키, `x-mogu-tab` 헤더, `POST <endpoint>/__mogu/tabs/<ID>`에 실립니다. 그 밖의 페이지에서는 이 문서대로 식별 전용입니다.
**Affected Stakeholders**: Frontend Engineer, Testing Specialist, v2 설계(D-6)
**Links**: `workstreams/2026-11-30-session-storage/spec.md` F4·§7 L4·L6, `executions/phase1-analysis.md` §3.4

---

## Context

### Background (Why?)

ADR-0014로 handler 상태가 탭 단위가 된다. 사용자 결정 D3(2026-11-30)는 탭마다 세션 ID를 두되 다음 조건을 정했다.

- ID는 sessionStorage에 두고 UUID를 쓴다.
- 탭 복제·`window.open`은 sessionStorage를 복사하므로 ID도 복사된다. 이를 감지해 나중에 뜬 탭이 재발급한다.
- ID는 식별 전용이다. 서버로 보내지 않고 `mocking_gui_sync` 쿠키는 현행 유지한다.
- 노출은 최소로 하고, 패널 표시는 범위 밖이다.
- v2 초안 D-6(`mocking_sid` 쿠키)과 이름·형식을 싸게 맞출 수 있으면 맞추되 v2에 의존하지 않는다.

제약:

1. 새로고침, 같은 탭 안 이동, bfcache 복귀, 닫은 탭 다시 열기, 브라우저 세션 복원은 sessionStorage를 유지한다. 이 경우 ID도 유지되어야 한다.
2. sessionStorage만 보고는 "새로고침한 같은 탭"과 "복제된 탭"을 구별할 수 없다. 살아 있는 다른 문서에 물어봐야 한다.
3. `crypto.randomUUID`는 보안 컨텍스트 전용이다. `http://192.168.x.x` 같은 LAN 개발 주소에서는 없다. `crypto.getRandomValues`는 비보안 컨텍스트에서도 제공된다. 기존 시나리오 id 생성(`useHandlerStore.ts:132`)도 같은 제약을 받는다.
4. Node 18+는 전역 `BroadcastChannel`이 있고, 열린 채널은 이벤트 루프를 유지한다. store 모듈은 SSR 중 평가될 수 있다.
5. Web Locks(`navigator.locks`)는 보안 컨텍스트 전용이다.

### Technical Evaluation Criteria

- 복제 탭 ID 중복 해소: Critical
- 새로고침·복원 시 ID 유지: High
- 비보안 컨텍스트·채널 미지원에서 예외 없음: High
- SSR·Node·테스트에서 부수효과 없음: High
- 공개 API 증가 없음: Medium
- v2 D-6 값 호환: Low

---

## Decision

### Final Choice (What?)

**문서마다 UUID v4 세션 ID를 sessionStorage `MOCKING_GUI_SESSION_ID`에 두고, 상속한 ID로 부팅한 문서가 BroadcastChannel `mocking-gui:session`에 probe를 보내 같은 ID를 쓰는 문서가 답하면 재발급한다. 초기화는 boundary mount 시 1회이며, ID는 내부 getter로만 노출하고 서버로 보내지 않는다.**

1. **형식·생성**: UUID v4 소문자 36자. `createId()`(`src/utils/common/id.ts`)는 `crypto.randomUUID` → `crypto.getRandomValues`로 v4 조립 → `Math.random`으로 v4 조립 순으로 시도한다. 저장값이 v4 형식이 아니면 재발급한다.
2. **저장**: `SESSION_STORAGE_KEY.MOCKING_GUI_SESSION_ID`. sessionStorage를 쓸 수 없으면(ADR-0014 `resolveWebStorage`가 `null`) 문서 메모리에만 둔다.
3. **중복 감지 프로토콜**:
   - 문서마다 메모리 전용 `instanceId`(`createId()`)를 둔다.
   - 부팅 시 저장된 ID가 없으면 발급·저장하고 probe하지 않는다(새 UUID는 충돌하지 않는다). 저장된 ID가 있으면 그 ID로 `probe { sid, from: instanceId }`를 보낸다.
   - 현재 sid와 같은 probe를 다른 `instanceId`에서 받은 문서는 `taken { sid, from, to }`로 답한다.
   - `to`가 자신이고 sid가 현재 sid와 같은 `taken`을 받은 문서는 새 ID를 발급·저장한다. probe를 보내지 않은 문서(먼저 있던 문서)는 재발급하지 않는다.
   - 같은 ID를 상속한 두 문서가 동시에 probe하면 서로 `taken`을 받아 둘 다 재발급한다. 타이머·대기 구간은 두지 않는다. 응답이 늦으면 그때 바꾼다.
   - 형식이 맞지 않는 메시지는 type guard로 걸러 무시한다.
4. **채널 수명**: 문서 수명 동안 연다. `pagehide`에서 닫고, `pageshow`(`persisted`)에서 다시 열어 저장된 ID로 probe한다. 새로고침 시 이전 문서는 새 문서 스크립트 실행 전에 `pagehide`를 거치므로 응답하지 않는다.
5. **채널 없음**: `BroadcastChannel`이 없거나 생성자가 던지면 ID만 발급하고 감지는 생략한다. 예외는 없다.
6. **초기화 시점**: `ensureSessionIdentity()`(idempotent 싱글턴)를 `useSetupMockingGUIWorker`의 mount effect에서 호출한다. import 시점 부수효과는 두지 않는다. React unmount 시 해제하지 않는다(ID는 문서 단위).
7. **노출**: 내부 `getSessionId(): string | null`(`src/utils/browser/session.ts`). 어떤 entry에서도 export하지 않는다. 디버그는 DevTools → Application → Session Storage의 `MOCKING_GUI_SESSION_ID`로 한다.
8. **미전송**: 쿠키·헤더·요청 어디에도 넣지 않는다. `mocking_gui_sync` 형식·기록 시점은 변경 없음.
9. **이름**: 저장 키는 v1 저장 키 체계(`MOCKING_GUI_*`)를 따른다. 값 형식(UUID v4, cookie-octet 범위)은 v2 `mocking_sid` 쿠키가 변환 없이 실을 수 있다.
10. **테스트 구조**: `createSessionIdentity({ storage, openChannel, createId })` 팩토리에 의존성을 주입하고, 싱글턴은 브라우저 의존성으로 이 팩토리를 한 번 호출한다.

### Rationale (Why this?)

1. **나중 문서만 재발급**: 먼저 있던 문서는 이미 그 ID로 동작 중이다. 재발급 책임을 probe를 보낸 쪽에만 두면 규칙이 대칭이 아니어서 흔들리지 않고, 동시 부팅도 "둘 다 재발급"으로 끝난다.
2. **새로고침에서 ID 유지**: 같은 탭의 이전 문서는 `pagehide`로 채널을 닫은 뒤라 응답하지 않는다. 별도의 "새로고침 판별"이 필요 없다.
3. **대기 구간 없음**: 응답을 기다리는 타이머를 두면 부팅이 늦어지거나, 시간 안에 못 온 응답(freeze된 원본 탭)을 놓친다. 식별 전용이라 늦은 전환이 해롭지 않다.
4. **mount 시 초기화**: Node 전역 BroadcastChannel이 SSR 프로세스에 남는 문제와 테스트 open handle 문제가 생기지 않는다. 채널이 필요한 런타임은 boundary가 mount된 브라우저뿐이다.
5. **공개 API 미증가**: 지금은 ID를 쓰는 기능이 없다. 쓰임새는 v2 D-6이 정한다. 필요해지면 ADR-0007 절차대로 `./experimental`에 먼저 둔다.
6. **v2 비의존 호환**: v2 D-6은 Proposed 초안이므로 v1 저장 키를 v2 쿠키 이름에 묶지 않는다. 값 형식만 맞추면 v2가 같은 탭의 ID를 그대로 이어 쓸 수 있다.

---

## Consequences

### Positive Impact (Pros)

✅ 살아 있는 탭들의 세션 ID가 결국 서로 다르다(복제·동시 부팅 포함).
✅ 새로고침·bfcache·탭 복원에서 ID가 유지된다.
✅ LAN http 주소, BroadcastChannel 미지원 환경, 서버에서 예외가 없다.
✅ 공개 API·쿠키·요청이 바뀌지 않는다.

### Negative Impact (Cons)

❌ 유일성이 즉시가 아니다. 복제 탭은 원본 응답까지(메시지 1회 왕복, 원본이 freeze면 unfreeze까지) 같은 ID를 가진다. 원본이 discard된 경우 복제 탭이 ID를 유지하고 원본이 다시 로드될 때 재발급한다(spec L4).
❌ BroadcastChannel이 없으면 복제를 감지하지 않는다.
❌ 한 탭에서 같은 origin 문서 여러 개가 각각 boundary를 띄우면 sessionStorage를 공유하면서 서로 다른 ID를 가질 수 있다(spec L6).
❌ 지금은 ID를 쓰는 기능이 없어 검증은 단위 테스트와 수동 확인에 의존한다.

### Mitigations

| Risk                  | Severity | Mitigation Strategy                                                                 |
| --------------------- | -------- | ----------------------------------------------------------------------------------- |
| 즉시 유일성 없음      | Low      | 식별 전용. 값은 필요할 때 `getSessionId()`로 읽고 부팅 시 캐시하지 않도록 주석 명시 |
| 채널 미지원           | Low      | evergreen 브라우저는 모두 지원. 미지원 시 동작 문서화                               |
| 같은 탭 다중 boundary | Low      | 탭당 boundary 1개를 지원 범위로 문서화                                              |

---

## Alternatives Considered

### Alternative A: 중복 감지 없음

**Description**: sessionStorage에 ID만 둔다.

**Pros**: 코드가 가장 적다.

**Cons**: 복제 탭이 같은 ID를 갖는다. D3와 다르다.

**Verdict**: ❌ Not chosen.

### Alternative B: Web Locks (`navigator.locks.request(sid, { ifAvailable: true })`)

**Description**: 각 문서가 자기 ID 이름의 lock을 잡고, 잡지 못하면 재발급한다.

**Pros**: lock 관리자가 원자적으로 판정하므로 동시 부팅에서도 정확히 하나가 ID를 갖는다.

**Cons**: 보안 컨텍스트 전용이라 LAN http 개발 주소에서 쓸 수 없다. 새로고침 시 이전 문서의 lock 해제가 새 문서 요청보다 늦으면 새로고침만으로 ID가 바뀔 수 있다. lock을 쥔 페이지는 브라우저에 따라 bfcache 대상에서 빠질 수 있다.

**Verdict**: ❌ Not chosen — 사용 가능 환경이 좁다.

### Alternative C: localStorage 레지스트리 + `storage` 이벤트

**Description**: 살아 있는 ID 목록을 localStorage에 heartbeat로 기록한다.

**Cons**: 공유 저장소에 주기적으로 써야 하고, 비정상 종료 후 남는 항목을 TTL로 지워야 한다. BroadcastChannel은 evergreen 브라우저가 모두 지원한다(Safari 15.4+).

**Verdict**: ❌ Not chosen — 구성 요소가 많고 이득이 없다.

### Alternative D: 문서마다 새 ID

**Description**: 부팅마다 ID를 새로 만든다.

**Cons**: 새로고침마다 ID가 바뀌어 세션 식별자가 아니다.

**Verdict**: ❌ Not chosen.

### Alternative E: 저장 키를 `mocking_sid`로 명명

**Description**: v2 D-6 쿠키 이름을 sessionStorage 키에 그대로 쓴다.

**Pros**: v2와 이름이 같다.

**Cons**: v1 저장 키 체계(`MOCKING_GUI_*`)와 어긋나고, 아직 확정되지 않은 v2 쿠키 이름에 v1 저장 키를 묶는다. v2가 필요로 하는 것은 값이며, 값 형식은 이미 맞췄다.

**Verdict**: ❌ Not chosen.

### Alternative F: 공개 노출 (`./experimental`의 `getMockingSessionId`, `window.__MOCKING_GUI__`, 패널 Settings 표시)

**Cons**: 사용처가 없다. 전역 bridge는 v2 M2(window bridge) 설계를 앞질러 정하게 된다. 패널 표시는 D3에서 범위 밖으로 정했다.

**Verdict**: ❌ Deferred — 사용처가 생기면 ADR-0007 절차로 추가한다.

### Alternative G: navigation type·`window.opener`로 복제 판별

**Description**: `performance.getEntriesByType('navigation')[0].type`이나 `opener` 유무로 복제를 추정한다.

**Cons**: 탭 복제 시 navigation type은 표준으로 정해져 있지 않고 브라우저마다 다르다. `noopener`·탭 복제에는 `opener`가 없다.

**Verdict**: ❌ Not chosen — 판별 근거가 불안정하다.

---

## Related ADRs

- **ADR-0014**: 탭 단위 저장소와 `resolveWebStorage`를 공유한다(부모 결정).
- **ADR-0001·0002·0008** (Accepted): 쿠키 변경 없음. ID는 쿠키에 들어가지 않는다.
- **ADR-0007** (Proposed): 공개가 필요해지면 `./experimental`을 거친다.
- **v2 D-6** (`workstreams/2026-11-16-v2-architecture-redesign/executions/phase1-analysis.md:33`, 초안): 같은 값을 `mocking_sid`로 서버에 전달하는 후속 설계의 기반. 이 ADR은 v2에 의존하지 않는다.

---

## Implementation Notes

### Design Considerations

- 신규: `src/utils/common/id.ts`, `src/utils/browser/session.ts`. 수정: `src/hooks/useSetupMockingGUIWorker.ts`(mount effect에서 `ensureSessionIdentity()`).
- 메시지 타입:
  ```ts
  type SessionMessage =
    | { kind: 'probe'; sid: string; from: string }
    | { kind: 'taken'; sid: string; from: string; to: string };
  ```
- `getSessionId()`는 초기화 전·서버에서 `null`을 반환한다.
- O2 승인 시 `addScenario`도 `createId()`를 사용한다.

### Testing Approach

- `id.test.ts`: `randomUUID` 없음·`crypto` 없음에서 v4 형식(spec AC16).
- `session.test.ts`: 메모리 bus fake와 공유 storage fake로 새로고침 유지(AC12), 복제 재발급(AC13), 동시 부팅(AC14), 채널 없음·`pagehide`/`pageshow`(AC15).
- hook 테스트: import만으로 채널 미생성, StrictMode에서도 초기화 1회(AC18).
- entry surface 테스트 불변(AC17).
- 수동: Chrome·Firefox·Safari 탭 복제, `window.open`, 새로고침, 닫은 탭 다시 열기(spec M2–M4).

### Monitoring

- 사용처가 없으므로 별도 지표는 두지 않는다. v2 D-6 설계 시 이 ID의 유일성 수준(L4)이 충분한지 다시 판단한다.

---

## Decision Log

| Date       | Owner            | Action                                                                                                         | Result             |
| ---------- | ---------------- | -------------------------------------------------------------------------------------------------------------- | ------------------ |
| 2026-11-30 | 사용자           | D3(식별 전용·미전송·쿠키 유지·최소 노출) 확정                                                                  | Decided            |
| 2026-12-22 | 사용자           | ADR-0017 OQ1: 탭 ID를 session ID로 쓰기로 결정. `endpoint`를 설정한 페이지에서는 ID를 서버로 보낸다 (ADR-0018) | Superseded in part |
| 2026-11-30 | System Architect | 초안 작성                                                                                                      | Proposed           |

---

## References

- `agent-artifacts/workstreams/2026-11-30-session-storage/spec.md`
- `agent-artifacts/workstreams/2026-11-30-session-storage/executions/phase1-analysis.md`
- `agent-artifacts/workstreams/2026-11-16-v2-architecture-redesign/executions/phase1-analysis.md` §2 D-6
- `.agents/skills/browser-sw-specialist/reference/communication-sync.md` §1 (BroadcastChannel 패턴)
