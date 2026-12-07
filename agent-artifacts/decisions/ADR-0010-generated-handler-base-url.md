---
version: 1.0.0
name: 'ADR-0010: Generated handler base URL is a codegen-time literal'
type: adr
status: proposed
run_id: 2026-11-16-openapi-codegen
description: '생성 handler의 origin·base path는 codegen 시점에 serverUrl > servers[0] > host+basePath > origin 순으로 결정한 리터럴 상수로 출력한다. 런타임 env 치환은 하지 않는다.'
---

# ADR-0010: Generated handler base URL is a codegen-time literal

**Status**: Proposed
**Date**: 2026-11-16
**Deciders**: System Architect
**Affected Stakeholders**: 환경별 API origin이 다른 사용자, Frontend Engineer, Testing Specialist
**Links**: `workstreams/2026-11-16-openapi-codegen/executions/phase1-analysis.md` §3.5, §7 C3

---

## Context

### Background (Why?)

- v1은 `serverUrl ?? new URL(configUrl).origin`을 런타임에 계산한다(`utils/swagger/load.ts:21`). spec의 `servers`·`basePath`를 쓰지 않아 base path가 있는 API(`/api/v3`)는 URL이 어긋나며, examples 3종이 모두 `serverUrl`을 수동 지정한다. 문서는 "`servers`를 따른다"고 기술해 코드와 다르다.
- handler URL은 저장 키(`getHandlerKey` = `method.url`), 시나리오 키, 쿠키 해시(ADR-0008)에 그대로 들어간다. URL이 실행 환경에 따라 바뀌면 이 식별자가 모두 환경마다 달라진다.
- 생성 파일은 커밋되고 수정하지 않는 것이 원칙이다. 생성 결과가 실행자 환경에 따라 달라지면 결정성 요구(ADR-0009)를 깨뜨린다.
- path 부분은 ADR-0005(kebab-case param → `_`)와 ADR-0006(segment 중간 colon은 리터럴, `\:` 미사용) 형식을 따라야 한다.

### Technical Evaluation Criteria

- 생성물 결정성(실행 환경 무관): High
- 식별자(저장 키·쿠키 해시) 안정성: High
- spec 정보 활용으로 수동 설정 최소화: Medium
- 다중 환경 지원: Medium

---

## Decision

### Final Choice (What?)

**각 소스의 `constants.ts`에 `BASE_URL` 리터럴을 출력하고, handler URL은 `` `${BASE_URL}${normalizePathParams(path)}` ``로 만든다.** `BASE_URL`은 아래 순서로 codegen 시점에 결정한다.

1. 소스 JSON `serverUrl`
2. OpenAPI 3 `servers[0].url` — server 변수는 `default`로 치환, 상대 URL은 spec URL 기준으로 해석
3. Swagger 2.0 `schemes[0]://host` + `basePath`
4. `url`이 http(s)이면 그 origin

- 결정할 수 없으면(로컬 파일 + 절대 URL 없음) 해당 소스를 실패로 처리한다(fail-open 규칙 적용).
- `serverUrl: "*"`는 MSW origin wildcard로 출력한다(`*/pet/:petId`). 환경마다 origin이 다른 팀의 선택지이며, 키에 origin이 없어 시나리오가 환경 간에 이식된다.
- `serverUrl`에는 env 치환을 적용하지 않는다(치환은 `headers`에만 허용).
- 출력 URL은 `\:`를 포함하지 않는다. MSW 경계 escape는 ADR-0006대로 `toMswPath`가 담당한다.

### Rationale (Why this?)

1. **결정성**: 같은 소스 JSON과 spec이면 누가 실행해도 같은 파일이 나온다.
2. **식별자 안정성**: URL이 고정되므로 저장 키·시나리오·쿠키 해시가 실행 환경과 무관하다.
3. **spec 활용**: 대부분의 spec이 `servers`를 제공하므로 `serverUrl` 수동 지정이 줄어든다. 하위 호환을 요구하지 않으므로(K3·K5) v1의 origin 전용 규칙을 유지할 이유가 없다.
4. **다중 환경 탈출구**: `*`는 MSW 문서화된 기능이며 ADR-0006의 `splitOrigin`이 이미 처리한다.

---

## Consequences

✅ base path가 있는 API도 `serverUrl` 없이 올바른 URL이 생성된다.
✅ 생성 handler 키가 환경과 무관하게 고정된다.
❌ 환경별 origin을 바꾸려면 소스 JSON을 고치고 재생성하거나 `*`를 써야 한다.
❌ `*`를 쓰면 같은 path를 가진 다른 origin 요청도 가로챈다. 패널 그룹은 `API List`로 표시된다.
❌ `servers`가 여러 개일 때 첫 항목만 사용한다.

| Risk                                  | Severity | Mitigation                                                        |
| ------------------------------------- | -------- | ----------------------------------------------------------------- |
| `servers[0]`이 운영 URL을 가리킴      | Medium   | 생성 로그에 결정된 `BASE_URL`과 출처(serverUrl/servers/host) 출력 |
| `*` 사용 시 다른 서비스 요청 오가로챔 | Low      | 문서에 적용 범위 명시, 소스 간 path 충돌 시 경고                  |

---

## Alternatives Considered

### A: v1 규칙 유지 (`serverUrl ?? origin(url)`)

❌ base path가 있는 spec에서 틀린 URL을 만든다. 호환 요구가 없어 유지 근거가 없다.

### B: 런타임 base 주입 (`createPetstoreHandlers(baseUrl)` factory, env 변수 참조)

❌ 번들러별 env 접근 방식(`import.meta.env`, `process.env.NEXT_PUBLIC_*`)에 종속되고, 환경마다 저장 키·쿠키 해시가 달라진다. handler가 함수 결과가 되어 literal 타입 추론이 약해진다.

### C: 항상 `*` 출력

❌ 다른 origin의 같은 path를 가로채는 범위 확대가 기본값이 된다. 패널의 origin별 그룹이 사라진다.

---

## Related ADRs

- ADR-0009: codegen 전체 결정 (상위)
- ADR-0005: kebab-case path param 정규화 (path 형식 준수)
- ADR-0006: colon 리터럴 형식, MSW 경계 escape (path 형식 준수)
- ADR-0008: 쿠키 해시가 handler 키에 의존 (고정 URL의 근거)

## Implementation Notes

- `src/codegen/baseUrl.ts`(가칭): 결정 함수와 출처 반환. 단위 표: `servers` 상대 URL, 변수 치환, 2.0 `host`+`basePath`, 로컬 파일 실패, `*`.
- `normalizePathParams`는 `utils/handler/pathParams.ts`에서 그대로 import한다(브라우저·Node 공용 순수 함수).

## Decision Log

| Date       | Owner            | Action    | Result   |
| ---------- | ---------------- | --------- | -------- |
| 2026-11-16 | System Architect | 초안 작성 | Proposed |
