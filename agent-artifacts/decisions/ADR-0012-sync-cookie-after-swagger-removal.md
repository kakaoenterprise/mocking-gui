---
version: 1.0.0
name: 'ADR-0012: SSR sync cookie after Swagger removal (amends ADR-0008)'
type: adr
status: proposed
run_id: 2026-11-16-openapi-codegen
amends: ADR-0008
description: 'SWAGGER 타입 삭제에 맞춰 쿠키의 `S` type 문자 기록을 중단하고, 예산 초과 시 절삭 우선순위를 "Swagger 항목"에서 "`source`가 있는 생성 handler 항목"으로 바꾼다. v2~ 형식과 예산은 유지한다.'
---

# ADR-0012: SSR sync cookie after Swagger removal (amends ADR-0008)

**Status**: Proposed (amends ADR-0008, Accepted)
**Date**: 2026-11-16
**Deciders**: System Architect
**Affected Stakeholders**: SSR(`setupMockingServer`) 사용자, Frontend Engineer, Testing Specialist
**Links**: `workstreams/2026-11-16-openapi-codegen/executions/phase1-analysis.md` §2 S7, §3.7

---

## Context

### Background (Why?)

ADR-0008(Accepted)은 쿠키 항목 `<hash>[.<type>[.<variant>]]`의 type을 `M/A/S`로 정하고, 예산(3,800 B) 초과 시 **Swagger 항목부터** 절삭하도록 정했다(`utils/browser/cookie.ts:90-124`). 근거는 "대량 자동 생성 handler가 사용자가 직접 만든 override를 밀어내지 않게 한다"였다.

ADR-0009로 `HandlerType.SWAGGER`가 삭제되면:

1. 브라우저는 `S`를 더는 기록하지 않는다. 그러나 업그레이드 직후 첫 SSR 요청에는 1.x가 기록한 `S` 항목이 남아 있을 수 있다. 현재 `charToType`은 모르는 문자를 SWAGGER로 매핑한다(`utils/common/syncFormat.ts:51-56`).
2. 생성 handler가 모두 MANUAL 타입이 되어 "Swagger 우선 절삭" 규칙의 대상이 사라진다. 대량 생성 handler 문제는 그대로 남는다.

ADR-0008의 결정 문구를 바꾸는 변경이므로 pipeline 규칙에 따라 개정 ADR로 기록한다.

### Technical Evaluation Criteria

- 잔존 1.x 쿠키에서 오류 없음: High
- 수작업 override 보존(ADR-0008 의도 유지): High
- 형식·예산 변경 없음: High

---

## Decision

### Final Choice (What?)

1. **형식 유지**: `v2~` 접두, 항목 구조, `COOKIE_BUDGET = 3800`, 해시 방식, 기록 전 정리 규칙은 ADR-0008 그대로다.
2. **type 문자**: 브라우저는 `M`·`A`만 기록한다. 서버는 모르는 type 문자(`S` 포함)를 만나면 해당 handler의 기본 type(`initialStoredHandlerVariants`)을 쓴다. 항목 자체는 버리지 않는다.
3. **절삭 우선순위**: ADR-0008의 "Swagger entries are dropped first"를 "**`source`가 있는 handler(ADR-0011)의 항목을 먼저 절삭한다**"로 바꾼다. 나머지 절삭 절차(원래 순서 유지, 수작업만으로 초과 시 뒤쪽부터 절삭하고 생성 항목 전부 제외)와 경고 형식은 같다. 경고 문구의 "Swagger"는 "generated"로 바꾼다.
4. 브라우저 기록 시점에 등록된 handler를 찾지 못한 키(`handlerConfigs`에만 남은 키)는 생성 여부를 알 수 없으므로 수작업과 같은 등급으로 취급한다.

### Rationale (Why this?)

1. **ADR-0008 의도 유지**: 보호 대상은 "사용자가 직접 만든 override"였고, 생성 여부 판단 근거가 type에서 `source`로 옮겨졌을 뿐이다.
2. **잔존 데이터 견고성**: 모르는 문자를 기본값으로 처리하면 1.x 쿠키가 남아도 서버가 실패하지 않는다. 브라우저는 첫 기록 때 쿠키를 다시 쓴다.
3. **변경 최소화**: 형식이 같아 기존 round-trip 테스트를 그대로 재사용한다.

---

## Consequences

✅ 대량 생성 handler 환경에서도 수작업 override가 SSR로 전달된다.
✅ 1.x 쿠키가 남은 첫 요청에서도 오류가 없다.
❌ `S` 항목은 해당 handler의 기본 type으로 해석되어 1.x에서 고른 Swagger variant가 반영되지 않을 수 있다(K5에 따라 허용).

| Risk                                   | Severity | Mitigation                                  |
| -------------------------------------- | -------- | ------------------------------------------- |
| `source` 판정이 브라우저·서버에서 다름 | Low      | 같은 `dedupeHandlers` 결과로 색인(ADR-0011) |

---

## Alternatives Considered

### A: 우선순위 없이 뒤쪽부터 절삭

❌ 단순하지만 생성 handler 수백 개를 켠 사용자의 수작업 override가 배열 위치에 따라 사라진다. ADR-0008의 보호 의도를 잃는다.

### B: `S` 문자를 "생성 handler"의 의미로 재사용

❌ type 필드는 응답 모드를 뜻한다. 생성 handler도 MANUAL 모드이므로 의미가 섞이고, 서버는 이미 handler 정의에서 `source`를 알 수 있다.

### C: ADR-0008 전체 대체 ADR 작성

❌ 형식·예산·정리 규칙은 그대로이므로 전체 대체는 과하다. 바뀌는 문구만 개정한다.

---

## Related ADRs

- ADR-0008: Single-Cookie Budget and Hashed v2 Sync Format (개정 대상, Accepted). 이 ADR이 승인되면 INDEX의 ADR-0008 상태를 "Accepted (amended by ADR-0012)"로 갱신한다.
- ADR-0009: SWAGGER 타입 삭제 (원인)
- ADR-0011: `source` 표식 (판정 근거)

## Implementation Notes

- `utils/common/syncFormat.ts`: `SyncTypeChar = 'M' | 'A'`, `charToType`이 모르는 문자에 `null` 반환.
- `utils/server/state.ts:94`: `charToType(typeChar) ?? defaults.type`.
- `utils/browser/cookie.ts`: `SyncEntry.isSwagger` → `isGenerated`(handler `source` 유무).
- 테스트: `S` 포함 쿠키 fixture, 생성 우선 절삭 표(`cookie.test.ts`), round-trip.

## Decision Log

| Date       | Owner            | Action    | Result   |
| ---------- | ---------------- | --------- | -------- |
| 2026-11-16 | System Architect | 초안 작성 | Proposed |
