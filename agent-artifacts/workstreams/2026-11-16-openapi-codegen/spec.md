---
version: 1.0.0
type: spec
task: 'OpenAPI codegen — 런타임 Swagger 로딩을 소스 JSON + codegen 명령으로 대체'
date: 2026-11-16
tier: full
status: draft
run_id: 2026-11-16-openapi-codegen
release_target: 2.0.0
related_adr:
  - ADR-0009
  - ADR-0010
  - ADR-0011
  - ADR-0012
  - ADR-0013
related_run: 2026-11-16-v2-architecture-redesign
---

# OpenAPI codegen — Spec (draft)

> 결정 요청 사항 C1–C7(`executions/phase1-analysis.md` §7)은 권고안 기준으로 기술하였다. 대안이 채택되면 해당 절을 수정한다.

## 1. 목표

1. OpenAPI/Swagger 문서에서 만든 handler를 **커밋되는 일반 handler 파일**로 다룬다. 런타임(브라우저·서버)은 spec을 읽지 않는다.
2. 생성 handler와 수작업 handler가 같은 `mocks` 배열에서 같은 방식으로 패널·SSR·시나리오에 참여한다.
3. 소스 목록 JSON을 v2가 그대로 재사용할 수 있는 안정 계약으로 정한다.

릴리스는 2.0.0(v2 범위)이며 하위 호환 경로를 두지 않는다.

## 2. 범위

| 포함                                                        | 제외 (후속)                                          |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| 소스 JSON 스키마와 JSON Schema 파일 배포                    | 외부 파일 `$ref` 해석 (단일 파일 bundle 안내로 대체) |
| `mocking-gui codegen` CLI (URL·로컬 파일, JSON·YAML)        | operation `include`/`exclude` 필터                   |
| 생성 파일(constants·handlers·index), 결정적 출력, fail-open | tag별 파일 분할, `rawBody`(XML 등) 출력              |
| `HandlerConfigOption.source`·`docsUrl`, 엔진 공용 중복 제거 | 패널의 source 배지·필터                              |
| `swagger` 옵션·Swagger 탭·SWAGGER 타입·런타임 로딩 삭제     | 프로그램 API(`generate()`) export                    |
| SSR 쿠키 절삭 우선순위 개정(ADR-0012)                       | `defineHandler` 형식 출력 (v2 M6)                    |
| examples 3종 전환, docs 갱신                                |                                                      |

## 3. 사용자 흐름

### 3.1 최초 설정

1. `mocks/openapi-sources.json`을 작성한다.
2. `package.json`에 script를 추가한다.
   ```json
   {
     "scripts": {
       "gen:mogu": "mocking-gui codegen",
       "dev:mogu": "npm run gen:mogu && VITE_ENABLE_MOCKING_GUI=true vite"
     }
   }
   ```
3. `npm run gen:mogu`로 `mocks/generated/`를 만든다.
4. 설정 파일에서 `mocks: [...generatedHandlers, ...handlers]`로 연결한다.
5. `mocks/generated/`를 커밋한다. 포맷터·린터 ignore에 추가한다.

### 3.2 일상 개발

- `npm run dev:mogu`가 매번 codegen을 먼저 실행한다. spec이 같으면 파일을 건드리지 않아 HMR이 일어나지 않는다.
- 패널 API 탭에서 생성 handler를 수작업 handler와 같은 방식으로 켜고 variant를 고른다.
- 오프라인·VPN 미연결 상태에서는 경고만 출력하고 기존 생성물로 개발 서버가 기동한다.

### 3.3 spec 변경 반영

`gen:mogu` 실행 → 생성물 diff 검토 → 커밋. CI에서 일치를 강제하려면 `mocking-gui codegen --check --strict`를 쓴다.

### 3.4 생성 handler 확장

생성 파일은 수정하지 않는다. 수작업 파일에서 spread로 variant를 더하고 `mocks`에서 생성 배열 뒤에 둔다.

```ts
import { petstore } from '../generated';

export const getPetById = {
  ...petstore.getPetById,
  responseVariants: [
    { name: 'Sold pet', status: 200, body: SOLD_PET },
    ...petstore.getPetById.responseVariants,
  ],
};
```

### 3.5 2.0.0 업그레이드 안내 (문서)

호환 shim은 두지 않으며, 업그레이드 문서에 다음 절차만 안내한다.

1. 설정의 `swagger` 배열을 `mocks/openapi-sources.json`으로 옮긴다(`configUrl` → `url`, `name`은 kebab-case id).
2. codegen을 실행하고 `mocks`에 `generatedHandlers`를 연결한다.
3. 패널에서 이전에 선택했던 Swagger variant는 첫 variant로 재설정된다.

## 4. 기능 명세

### F1. 소스 JSON

| 필드                  | 타입                     | 필수   | 규칙                                                                       |
| --------------------- | ------------------------ | ------ | -------------------------------------------------------------------------- |
| `$schema`             | string                   | 아니오 | 편집기 검증용                                                              |
| `out`                 | string                   | 아니오 | 기본 `./generated`. 소스 JSON 기준 상대 경로, cwd 밖 거부                  |
| `sources`             | array                    | 예     | 1개 이상                                                                   |
| `sources[].name`      | string                   | 예     | `^[a-z][a-z0-9-]*$`, 유일                                                  |
| `sources[].url`       | string                   | 예     | http(s) URL 또는 소스 JSON 기준 상대 파일 경로                             |
| `sources[].serverUrl` | string                   | 아니오 | 절대 URL 또는 `*`                                                          |
| `sources[].docsUrl`   | string                   | 아니오 | http(s) URL                                                                |
| `sources[].headers`   | `Record<string, string>` | 아니오 | `${VAR}` → `process.env.VAR`. 미정의면 해당 소스 실패. 값은 출력·로그 금지 |

- 알 수 없는 키: 경고 후 무시.
- 안정성: 필드 추가만 허용. 삭제·의미 변경은 하지 않는다(v2 M6 재사용).

### F2. CLI

| 플래그       | 기본                         | 설명                           |
| ------------ | ---------------------------- | ------------------------------ |
| `--config`   | `mocks/openapi-sources.json` | 소스 JSON 경로                 |
| `--source`   | 전체                         | 지정 소스만 생성, 반복 가능    |
| `--strict`   | off                          | 소스 실패 시 exit 1            |
| `--check`    | off                          | 쓰기 없이 비교, 차이 시 exit 1 |
| `--timeout`  | 10000                        | 소스별 수신 제한(ms)           |
| `--env-file` | 없음                         | `process.loadEnvFile()` 적재   |

| exit code | 조건                                          |
| --------- | --------------------------------------------- |
| 0         | 성공, 또는 소스 실패가 있으나 `--strict` 아님 |
| 1         | `--strict`에서 소스 실패, 또는 `--check` 차이 |
| 2         | 설정 오류(문법, 필수 필드, `name` 형식·중복)  |

- 수신: 병렬, URL은 Node `fetch`(헤더 적용), 파일은 `fs`.
- 파싱: 확장자 `.yaml`/`.yml` 또는 `content-type`에 `yaml`이 있으면 YAML, 아니면 JSON. JSON 실패 시 YAML로 재시도.
- 출력: 달라진 파일만 임시 파일 + rename. 소스 폴더 내 불필요해진 생성 파일 삭제.
- 정리: 소스 JSON에서 빠진 소스 폴더는 전 파일에 생성 표식이 있을 때만 삭제.
- 집계: `out/index.ts`는 출력 폴더가 있는 소스만 import.
- 로그: 소스별 결과(생성 수, 변경 파일 수, 실패 사유) 1줄. 헤더 값은 마스킹.

### F3. 생성 파일

- 구성: `out/index.ts`, `out/<name>/{constants,handlers,index}.ts`.
- `constants.ts`: `BASE_URL`, `DOCS_URL`(있을 때), 응답 본문 상수.
- `handlers.ts`: operation별 `export const <id> = {...} as const satisfies HandlerConfigOption`, `export const handlers = [...] as const`.
- `out/index.ts`: `import * as <name> from './<name>'`, `export { <name> }`, `export const generatedHandlers = [...<name>.handlers, ...] as const`.
- 머리 주석: `// @generated by @kakaocloud/mocking-gui codegen — do not edit. source: <name>`. 타임스탬프·도구 버전 없음.

| 항목          | 규칙                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| 순서          | spec 순서 유지 + 정적 경로 우선(stable)                                                                      |
| `url`         | `` `${BASE_URL}${normalizePathParams(path)}` `` (ADR-0005·0006 형식, `\:` 미출력)                            |
| `name`        | `summary ‖ operationId ‖ METHOD path`, 소스 내 중복 시 ` (METHOD path)` 접미                                 |
| `description` | operation `description`이 있을 때만                                                                          |
| `source`      | 소스 `name`                                                                                                  |
| `docsUrl`     | 소스 `docsUrl`이 있을 때만                                                                                   |
| 식별자        | operationId camelCase → 없으면 method + path PascalCase. 충돌 시 `2`, `3` 접미, 숫자 시작·예약어는 `op` 접두 |
| 상수 식별자   | 식별자 UPPER*SNAKE + `*<status>` (`default`→`\_DEFAULT`)                                                     |
| variant       | 응답 코드별 1개, 이름은 `description` 첫 줄(없으면 status), 중복 시 ` (<status>)` 접미                       |
| status        | `default` → 500, 200–599 밖은 생략 + 경고                                                                    |
| 본문          | media type `example` > `examples` 첫 `value` > openapi-sampler. schema 없으면 `body` 생략                    |
| method        | `get post put patch delete head options` 외 생략 + 경고                                                      |
| 경로 특수문자 | path-to-regexp 특수문자(`*`, `(`, `)`, `?`, `+`)가 리터럴 구간에 있으면 operation 생략 + 경고                |

### F4. Base URL

`serverUrl` > `servers[0].url`(변수 default 치환, 상대 URL은 spec URL 기준) > `schemes[0]://host` + `basePath` > http(s) `url`의 origin. 결정 불가(로컬 파일 + 절대 URL 없음)면 소스 실패. `*`는 그대로 출력한다. 런타임 치환은 없다.

### F5. 엔진 변경

| 항목                  | 변경                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MockingConfig`       | `swagger` 삭제                                                                                                                                                                                    |
| root 타입             | `SwaggerSourceConfigOption` 삭제                                                                                                                                                                  |
| `HandlerConfigOption` | `source?: string`(codegen이 기록, 수작업은 생략), `docsUrl?: string` 추가                                                                                                                         |
| `HandlerType`         | `SWAGGER` 삭제. `HandlerState.swaggerResponseVariants` 삭제                                                                                                                                       |
| 중복 제거             | `dedupeHandlers(handlers)`: 키 `getHandlerUniqueKey`, `source` 없는 쪽 우선, 동급은 뒤 항목(앞 위치 유지), 수작업 간 중복은 개발 모드 1회 경고. 브라우저 hook과 `createMockingServer`가 같이 사용 |
| 패널                  | Swagger 탭 삭제(탭 3개: API · Scenario · Setting), API 항목 variant 선택에서 Swagger 그룹 삭제, `docsUrl` 링크(http(s)만)                                                                         |
| 쿠키                  | `S` 기록 중단, 모르는 type 문자는 handler 기본 type. 예산 초과 시 `source` 있는 항목부터 절삭(ADR-0012)                                                                                           |
| 저장 상태             | `PERSIST_VERSION` 유지. `type: 'Swagger'`는 기존 검증 경로가 재설정                                                                                                                               |
| 의존성                | `openapi-sampler`는 CLI 번들 전용(devDependencies), `yaml` 추가(CLI 번들)                                                                                                                         |

### F6. 패키징

- `bin: { "mocking-gui": "./dist/cli.js" }`, Node 22 ESM, shebang.
- `exports` 변경 없음(ADR-0007 정책 유지).
- `dist/openapi-sources.schema.json` 배포.

## 5. 비기능 요구

| 항목      | 기준                                                                            |
| --------- | ------------------------------------------------------------------------------- |
| 결정성    | 같은 spec 바이트 → 같은 출력 바이트. 2회 연속 실행 시 쓰기 0건                  |
| 타입 안전 | 생성물이 사용자 `tsc --strict`에서 통과, `any` 없음                             |
| 안전성    | 생성 표식 없는 파일은 덮어쓰기·삭제하지 않음, `out`은 cwd 내부                  |
| 보안      | `headers` 값은 출력·로그에 남기지 않음, `docsUrl`은 http(s)만 렌더              |
| 성능      | 소스별 timeout 10 s, 병렬 수신. 소스별 출력 1 MB 초과 시 경고                   |
| 의존성    | 브라우저 번들에 `openapi-sampler`·`yaml` 미포함. CLI는 React·msw 값 import 없음 |

## 6. 수용 기준

| ID   | 기준                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------- |
| AC1  | Petstore spec 생성 후 재실행 시 변경 파일 0 (mtime 포함)                                                   |
| AC2  | 생성물이 `tsc --strict`를 통과하고 `any`를 포함하지 않음                                                   |
| AC3  | ADR-0005·0006 URL 표(`{kubeflow-id}`, `{id}:cancel`, `products:compare`)가 기대 형식과 일치                |
| AC4  | URL 소스 수신 실패 시 기존 폴더 유지·exit 0, `--strict`는 exit 1, 설정 오류는 exit 2                       |
| AC5  | `[...generated, ...handlers]`와 `[...handlers, ...generated]` 모두 같은 endpoint에서 수작업 handler가 응답 |
| AC6  | 생성 handler 50건 활성 상태의 쿠키를 서버가 손실 없이 복원(브라우저·서버 dedupe 일치)                      |
| AC7  | `swagger` 키를 넘기면 TypeScript 컴파일 오류                                                               |
| AC8  | `type: 'Swagger'`가 남은 1.x localStorage fixture로 패널이 오류 없이 기동                                  |
| AC9  | 패널 탭이 API · Scenario · Setting 3개                                                                     |
| AC10 | `dist/browser.js`·`dist/server.js`에 `openapi-sampler` 미포함                                              |
| AC11 | `docsUrl`이 있는 handler는 API 항목에 링크가 표시되고 `javascript:` URL은 렌더되지 않음                    |
| AC12 | 소스 JSON에서 제거한 소스 폴더가 삭제되고, 생성 표식 없는 파일이 섞인 폴더는 경고 후 유지                  |
| AC13 | YAML spec 파일 소스가 JSON과 같은 출력을 만든다                                                            |

## 7. 릴리스

- main 병합 전 v1.0.9 기준 `release/1.x` 분기(1.x 보안 수정 전용).
- 커밋은 `BREAKING CHANGE:` footer 포함. main 릴리스는 `2.0.0-alpha.N`(dist-tag `alpha`)으로 한정한다.
- 정식 2.0.0은 v2 M6 종료 시 발행한다. M6에서 생성 출력은 `defineHandler` 형식으로 바뀌고 소스 JSON·CLI 명령은 유지한다.

## 8. 미결 사항

`executions/phase1-analysis.md` §7 C1–C7.
