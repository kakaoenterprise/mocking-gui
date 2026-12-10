---
version: 1.0.0
name: 'ADR-0011: Handler provenance fields and duplicate precedence in `mocks`'
type: adr
status: proposed
run_id: 2026-11-16-openapi-codegen
description: '`HandlerConfigOption`에 `source`·`docsUrl`을 추가하고, 브라우저·서버가 공용 `dedupeHandlers`로 중복을 제거한다. 수작업(`source` 없음)이 생성 handler보다 우선하고, 동급은 뒤 항목이 우선한다.'
---

# ADR-0011: Handler provenance fields and duplicate precedence in `mocks`

**Status**: Proposed
**Date**: 2026-11-16
**Deciders**: System Architect
**Affected Stakeholders**: 생성 handler와 수작업 handler를 함께 쓰는 사용자, Frontend Engineer, Testing Specialist
**Links**: `workstreams/2026-11-16-openapi-codegen/executions/phase1-analysis.md` §3.6, §7 C4·C5

---

## Context

### Background (Why?)

- v1은 `mergeHandlersWithSwagger`가 같은 `getHandlerUniqueKey`의 수작업 handler에 Swagger variant를 주입한다(`utils/swagger/merge.ts:19-29`). ADR-0009로 SWAGGER 모드가 사라지면 이 주입도 사라진다.
- 같은 함수가 `mocks` 자체의 **유일한** 중복 제거 지점이기도 하다. `new Map(baseHandlers.map(...))`이 같은 키에서 뒤 항목 값을 앞 항목 위치에 남긴다(`merge.ts:15-17`). 대체 없이 삭제하면 중복 handler가 MSW에 이중 등록되고, 서버 해시 색인(`utils/server/state.ts:41-47`)은 같은 키를 `collision`으로 보고 두 항목을 모두 무시한다.
- 생성 handler와 수작업 handler는 param 이름이 다를 수 있다(`:id` vs `:user_id`). 중복 판정은 param 이름을 마스킹하는 `getHandlerUniqueKey`(ADR-0006 형식)가 맞다.
- 사용자는 생성 handler를 spread로 확장한다(`{ ...petstore.getPetById, responseVariants: [...] }`). 확장본은 원본의 필드를 모두 물려받는다.
- v1의 `docsUrl`은 Swagger 탭 소스 카드에서만 렌더되었다(`components/features/swagger-section/swagger-config/index.tsx:86-88`). 탭이 삭제되면 문서 링크가 사라진다. `SwaggerSourceConfigOption.docsUrl` JSDoc의 "API tab" 기술은 실제 동작과 다르다.

### Technical Evaluation Criteria

- 수작업 handler 우선 보장(배열 순서 실수에 강함): High
- 브라우저·서버 결과 일치(저장 키·쿠키 해시): High
- spread 확장 패턴 지원: High
- 새 공개 표면 최소화: Medium

---

## Decision

### Final Choice (What?)

**`HandlerConfigOption`에 선택 필드 2개를 추가하고, 중복 제거를 엔진 공용 순수 함수로 둔다.**

```ts
interface HandlerConfigOption {
  // …기존 필드
  /** codegen 소스 name. `mocking-gui codegen`이 기록하며 수작업 handler는 생략한다. */
  source?: string;
  /** 사람이 읽는 API 문서 URL. 패널 API 항목에 링크로 표시한다(http(s)만). */
  docsUrl?: string;
}
```

`dedupeHandlers(handlers)` (`utils/handler/dedupe.ts`) 규칙:

1. 판정 키는 `getHandlerUniqueKey`.
2. `source`가 없는 handler가 `source`가 있는 handler보다 우선한다. 배열 순서와 무관하다.
3. 같은 등급끼리는 뒤 항목이 앞 항목을 대체하고, 위치는 앞 항목 자리를 유지한다.
4. `source`가 없는 handler끼리의 중복은 개발 모드에서 1회 집계 경고한다.
5. `useSetupMockingGUIWorker`와 `createMockingServer`가 같은 함수를 같은 `mocks`에 적용한다.

권장 패턴은 `mocks: [...generatedHandlers, ...handlers]`이며, 문서는 생성 handler와 수작업 handler를 한 `defineRegistry`에 섞지 않도록 안내한다(같은 `method.url`에서 throw).

### Rationale (Why this?)

1. **순서와 무관한 수작업 우선**: 표식으로 등급을 구분하므로 `[...handlers, ...generated]`로 써도 결과가 같다.
2. **spread 확장 지원**: 확장본은 `source`를 물려받아 원본과 같은 등급이 되고, 뒤에 오므로 원본을 대체한다.
3. **양측 일치**: 같은 함수·같은 입력이므로 브라우저 store와 서버 해시 색인이 같은 handler 집합을 본다.
4. **현행 동작 계승**: 규칙 3은 merge.ts의 Map 동작을 명문화한 것이다.
5. **표식 재사용**: `source`는 쿠키 절삭 우선순위(ADR-0012)에도 쓰인다.

---

## Consequences

✅ 생성 handler와 같은 endpoint를 수작업으로 정의하면 항상 수작업이 응답한다.
✅ merge.ts 삭제 후에도 중복 등록·해시 collision이 생기지 않는다.
✅ 문서 링크가 탭 대신 API 항목에 표시된다.
❌ `source`를 수작업 handler에 임의로 넣으면 우선순위가 낮아진다(JSDoc으로 안내).
❌ 제거된 생성 handler 키를 가리키는 시나리오 항목은 적용되지 않는다(기존 unknown key 규칙과 같음).

| Risk                                                 | Severity | Mitigation                                        |
| ---------------------------------------------------- | -------- | ------------------------------------------------- |
| `docsUrl`에 `javascript:` 등 위험 scheme             | Low      | http(s)만 렌더, `rel="noopener noreferrer"`       |
| 브라우저·서버 `mocks` 순서 불일치로 동급 결과가 다름 | Low      | 같은 config 모듈 import를 문서 기본 패턴으로 유지 |

---

## Alternatives Considered

### A: 배열 순서만으로 결정 (뒤 항목 우선, 표식 없음)

❌ 공개 필드가 늘지 않지만 `[...handlers, ...generated]`처럼 순서를 뒤집으면 생성 handler가 수작업을 조용히 대체한다. 쿠키 절삭 우선순위를 구분할 근거도 사라진다.

### B: 중복을 오류로 처리

❌ spread 확장 패턴이 성립하지 않는다.

### C: codegen 단계에서 제외 목록(`exclude`)으로 해결

❌ 사용자가 수작업 handler마다 소스 JSON을 함께 고쳐야 한다. 필터 기능은 대형 spec 대응용 후속 항목으로 따로 둔다.

### D: variant 주입 유지 (생성 variant를 수작업 handler에 병합)

❌ SWAGGER 모드와 같은 이중 variant 모델이 남는다(ADR-0009와 충돌). 병합이 필요하면 사용자가 spread로 명시한다.

---

## Related ADRs

- ADR-0009: codegen과 SWAGGER 모드 삭제 (상위)
- ADR-0006: `getHandlerUniqueKey`의 URL 정규화 형식 (판정 키)
- ADR-0008: 쿠키 해시 색인 (양측 일치 요구)
- ADR-0012: `source` 기반 쿠키 절삭 우선순위 (하위)

## Implementation Notes

- 신규 `utils/handler/dedupe.ts` + 테스트. `utils/swagger/merge.test.ts`의 colon-action·wildcard 케이스를 이관한다.
- `types/config.ts` JSDoc, `APIItemHeader.tsx` 링크 렌더.
- 테스트: 순서 두 가지 × (수작업/생성, 생성/생성, 수작업/수작업), param 이름 차이, 서버 `reconstructHandlerConfigsFromCookie` round-trip.

## Decision Log

| Date       | Owner            | Action    | Result   |
| ---------- | ---------------- | --------- | -------- |
| 2026-11-16 | System Architect | 초안 작성 | Proposed |
