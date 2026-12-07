---
version: 1.0.0
name: 'Phase 1 분석 — OpenAPI codegen'
type: execution
run_id: 2026-11-16-openapi-codegen
phase: 1
status: awaiting_approval
description: '런타임 Swagger 로딩을 소스 JSON + `mocking-gui codegen` 생성 방식으로 대체하는 2.0.0 설계 초안'
---

# Phase 1 분석 — OpenAPI codegen

- 기준: `main` 016da2f (v1.0.9)
- 담당: product-planner · system-architect
- 릴리스 대상: **2.0.0** (v2 범위, 하위 호환 경로 없음 — 2026-11-16 사용자 지시)
- 관련 run: `2026-11-16-v2-architecture-redesign` (Q3 확정 항목, M6에서 생성 출력 형식을 `defineHandler`로 전환)
- 상태: 결정 요청 사항(§7) 확정 대기. `spec.md`(draft)와 ADR-0009–0013(Proposed)을 함께 등재하였다.

## 1. 요구사항

1. Swagger/OpenAPI 소스 목록을 JSON 파일(`mocks/openapi-sources.json`)로 관리한다.
2. `mocking-gui codegen` 명령이 각 소스(URL 또는 로컬 파일)를 받아 표준 handler 파일을 `mocks/generated/<source>/`에 생성한다. Handlers · Constants 계층을 분리하고 집계 `index.ts`를 둔다.
3. 생성 handler는 기존 `mocks` 배열에 수작업 handler와 함께 import한다. 별도 등록 경로는 두지 않는다.
4. 생성물은 커밋 대상이다. 정렬을 고정하고 타임스탬프를 쓰지 않아 spec이 바뀔 때만 diff가 생긴다.
5. 소스 수신 실패 시 기존 생성물을 유지하고 경고 후 exit 0으로 끝낸다(fail-open). `--strict`는 non-zero로 끝낸다.
6. 사용 형태: `"gen:mogu": "mocking-gui codegen"`, `"dev:mogu": "npm run gen:mogu && VITE_ENABLE_MOCKING_GUI=true vite"`.

### 1.1 확정 사항 (재논의 대상 아님)

| ID  | 항목           | 내용                                                                                                                                             | 확정                                          |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| K1  | 생성 방식      | 소스 JSON + `codegen` 명령. 생성물은 `mocks`에 import하는 일반 handler                                                                           | 사용자, 2026-11-16                            |
| K2  | Swagger 탭     | `PanelTab.SWAGGER`, `components/features/swagger-section/` 삭제. 브라우저는 파일을 쓸 수 없으므로 재생성은 CLI 전용                              | 사용자, 2026-11-16                            |
| K3  | `swagger` 옵션 | `MockingConfig.swagger`, `SwaggerSourceConfigOption`, 브라우저·서버(`utils/server/setup.ts`) 런타임 로딩을 삭제. 경고 shim·deprecated alias 없음 | 사용자, 2026-11-16                            |
| K4  | 릴리스         | 2.0.0 (v2 범위). 1.x minor/patch로 내보내지 않음                                                                                                 | 사용자, 2026-11-16                            |
| K5  | 저장 상태      | 1.x localStorage 호환 처리 없음. 잔존 데이터로 패널이 중단되지 않는 것만 보장(삭제·초기화 허용)                                                  | 사용자, 2026-11-16 (방식은 설계자 위임, §3.7) |
| K6  | v2 연계        | 생성 파일의 `fromV1` 변환 요구 없음. v2 `defineHandler` 도입 시 재생성한다. 소스 JSON 형식은 v2가 재사용하므로 고정한다                          | 사용자, 2026-11-16                            |

## 2. 현행 구조 진단

경로는 `packages/mocking-gui/` 기준이다.

| ID  | 현행 구조                                                                                                                    | 결과                                                                                                                                                   | 근거                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| S1  | 브라우저가 부팅 시 `configUrl`을 fetch한 뒤 `convertSwaggerToHandlers` 실행                                                  | 패널 준비가 spec 수신까지 지연, CORS·브라우저 세션에 의존                                                                                              | `src/hooks/useSwaggerHandlerSetup.ts:16-46`, `src/utils/swagger/load.ts:14-23`                                                 |
| S2  | 서버는 `createMockingServer` 호출마다 spec 재요청                                                                            | SSR 요청마다 네트워크 왕복 발생                                                                                                                        | `src/utils/server/setup.ts:23,50-57`                                                                                           |
| S3  | base는 `serverUrl ?? origin(configUrl)`. spec `servers`·`basePath` 미사용                                                    | `servers`에 base path(`/api/v3`)가 있으면 URL이 어긋나 examples 3종 모두 `serverUrl`을 수동 지정. 문서는 "`servers`를 따른다"고 기술(문서-코드 불일치) | `src/utils/swagger/load.ts:21`, `docs/guide/usage/swagger-guide.md` Option Details, `examples/*/mocks/config.ts`               |
| S4  | Swagger handler는 `swaggerResponseVariants`를 갖고, 같은 키의 수작업 handler에 variant를 주입                                | Manual/Swagger 모드(`HandlerType.SWAGGER`)가 상태·쿠키·UI 전반에 존재                                                                                  | `src/utils/swagger/merge.ts:15-31`, `src/utils/handler/core.ts:16-17,39-40`, `src/utils/handler/convertToMsw.ts:26-27,132-165` |
| S5  | `mergeHandlersWithSwagger`가 `mocks` 자체의 유일한 중복 제거 지점 (`getHandlerUniqueKey` 기준 Map: 뒤 항목 값, 앞 항목 위치) | merge.ts만 삭제하면 수작업 중복이 MSW에 이중 등록되고, 서버 해시 색인은 같은 키를 `collision`으로 보고 둘 다 무시                                      | `src/utils/swagger/merge.ts:15-17`, `src/utils/server/state.ts:41-47`                                                          |
| S6  | 중복 판정 키는 param 이름을 `:paramN`으로 마스킹, 저장 키는 원문 URL                                                         | `:id`(수작업)와 `:user_id`(생성)는 같은 endpoint로 판정되지만 저장 키는 서로 다름                                                                      | `src/utils/common/keys.ts:10-12,32-35`, `src/utils/handler/pathParams.ts:60-84`                                                |
| S7  | 쿠키 예산 초과 시 Swagger(`S`) 항목부터 제거 (ADR-0008, Accepted)                                                            | Swagger 타입이 사라지면 우선순위 규칙의 대상이 없어짐                                                                                                  | `src/utils/browser/cookie.ts:61-124`, `src/utils/common/syncFormat.ts:43-56`                                                   |
| S8  | `docsUrl`은 Swagger 탭 소스 카드에서만 렌더                                                                                  | API 탭에는 문서 링크가 없음. `SwaggerSourceConfigOption.docsUrl` JSDoc의 "API tab" 기술은 사실과 다름                                                  | `src/components/features/swagger-section/swagger-config/index.tsx:86-88`, `src/types/config.ts:133-137`                        |
| S9  | handler 이름은 `summary ‖ operationId ‖ METHOD path`, 중복 허용                                                              | 생성물을 `defineRegistry`로 감싸면 중복 이름·중복 키에서 throw                                                                                         | `src/utils/swagger/convert.ts:88`, `src/api/scenario/define.ts:250,260`                                                        |
| S10 | 정렬은 spec 순서 유지 + 정적 경로 우선(stable)                                                                               | MSW first-match를 보장하는 규칙. 생성물도 같은 규칙이 필요                                                                                             | `src/utils/swagger/convert.ts:142-151`                                                                                         |
| S11 | persist 대상은 `handlerConfigs`·`scenarios`·`activeScenarioId`                                                               | `swaggerSources`·`swaggerResponseVariants`는 저장된 적이 없음. 잔존 위험은 `type: 'Swagger'` 값뿐                                                      | `src/store/useHandlerStore.ts:241-245`                                                                                         |
| S12 | 응답 본문은 `application/json` → 첫 content type → 2.0 `schema` 순으로 schema를 골라 openapi-sampler 실행                    | media type `example(s)` 미사용, 외부 파일 `$ref` 미해석                                                                                                | `src/utils/swagger/convert.ts:96-104`                                                                                          |
| S13 | 빌드는 `tsc && vite build` 단일 lib 빌드(브라우저·서버 entry), `bin` 없음. `openapi-sampler`가 브라우저 번들에 포함          | Node 전용 CLI 빌드 경로가 없음                                                                                                                         | `package.json` scripts·exports, `vite.config.ts:45-68`                                                                         |
| S14 | 릴리스는 release-it + conventional-changelog, `ignoreRecommendedBump: false`                                                 | `BREAKING CHANGE` 커밋이 main에 들어가면 다음 릴리스가 자동으로 2.0.0이 됨                                                                             | `.release-it.json`                                                                                                             |

## 3. 설계안

### 3.1 전체 흐름

```text
mocks/openapi-sources.json ──▶ mocking-gui codegen (Node) ──▶ mocks/generated/<source>/{constants,handlers,index}.ts
                                 수신 → 파싱 → 변환 → 출력                    │
                                                                              ▼
mocks/handlers/*.ts (수작업) ──────────────────────────────▶ mocks: [...generatedHandlers, ...handlers]
                                                                              ▼
                                       dedupeHandlers()  ──▶ 브라우저 store · 서버 MSW (같은 함수, 같은 입력)
```

런타임에는 spec을 읽지 않는다. 브라우저 부팅 대기(S1)와 SSR 요청별 재요청(S2)이 함께 사라진다.

### 3.2 소스 JSON 스키마 (`mocks/openapi-sources.json`)

```json
{
  "$schema": "../node_modules/@kakaocloud/mocking-gui/dist/openapi-sources.schema.json",
  "out": "./generated",
  "sources": [
    {
      "name": "petstore",
      "url": "https://petstore3.swagger.io/api/v3/openapi.json",
      "docsUrl": "https://petstore3.swagger.io"
    },
    {
      "name": "billing",
      "url": "./specs/billing.yaml",
      "serverUrl": "https://billing.dev.example.com",
      "headers": { "Authorization": "Bearer ${BILLING_SPEC_TOKEN}" }
    }
  ]
}
```

| 필드                  | 필수                        | 규칙                                                                                             | v1 대응             |
| --------------------- | --------------------------- | ------------------------------------------------------------------------------------------------ | ------------------- |
| `out`                 | 아니오 (기본 `./generated`) | 소스 JSON 파일 기준 상대 경로. 프로젝트 루트(cwd) 밖은 거부                                      | 없음                |
| `sources[].name`      | 예                          | `^[a-z][a-z0-9-]*$`, 소스 간 유일. 폴더명·식별자 접두·`source` 표식에 사용                       | `name`(표시 문자열) |
| `sources[].url`       | 예                          | `http(s)://` URL 또는 소스 JSON 기준 상대 파일 경로                                              | `configUrl`         |
| `sources[].serverUrl` | 아니오                      | 절대 URL 또는 `*` (§3.5)                                                                         | `serverUrl`         |
| `sources[].docsUrl`   | 아니오                      | 생성 handler의 `docsUrl`로 출력                                                                  | `docsUrl`           |
| `sources[].headers`   | 아니오                      | 값의 `${VAR}`를 `process.env`로 치환. 미정의 변수는 해당 소스 실패. 생성물·로그에 값을 쓰지 않음 | 없음                |

- 알 수 없는 키는 경고 후 무시한다. v2 CLI가 필드를 추가해도 이전 CLI가 중단되지 않게 하기 위함이다.
- 편집기 검증용 JSON Schema(`dist/openapi-sources.schema.json`)를 함께 배포한다.
- v2 M6가 같은 파일을 재사용하므로 이후 변경은 필드 추가만 허용하고 삭제·의미 변경은 하지 않는다.

### 3.3 CLI 동작

```text
mocking-gui codegen [--config <path>] [--source <name>]... [--strict] [--check]
                    [--timeout <ms>] [--env-file <path>]
```

| 플래그       | 기본                         | 동작                                                            |
| ------------ | ---------------------------- | --------------------------------------------------------------- |
| `--config`   | `mocks/openapi-sources.json` | 소스 JSON 경로                                                  |
| `--source`   | 전체                         | 지정 소스만 생성(반복 가능). 나머지 출력은 그대로 둔다          |
| `--strict`   | off                          | 실패한 소스가 1건이라도 있으면 exit 1 (CI용)                    |
| `--check`    | off                          | 파일을 쓰지 않고 비교만 수행. 차이가 있으면 exit 1              |
| `--timeout`  | 10000                        | 소스별 수신 제한 시간(ms)                                       |
| `--env-file` | 없음                         | `process.loadEnvFile()`로 env 파일을 적재한 뒤 `headers`를 치환 |

처리 순서는 다음과 같다.

1. **설정 검증** — JSON 문법 오류, `sources` 누락, `name` 형식 위반·중복은 exit 2로 끝낸다. 결정적 오류이므로 fail-open 대상이 아니다.
2. **수신** — 소스별 병렬 수행, 소스별 timeout 적용. URL은 Node `fetch`, 파일은 `fs`. 형식은 확장자·`content-type`으로 판별하고, JSON 파싱 실패 시 YAML로 재시도한다(C7).
3. **변환** — 소스별로 출력 파일 전체를 메모리에서 만든다.
4. **출력** — 소스 순서대로, 내용이 달라진 파일만 임시 파일 + rename으로 교체한다(불필요한 HMR 방지). 소스 폴더에서 더는 만들지 않는 생성 파일은 삭제한다.
5. **정리** — 소스 JSON에서 빠진 소스 폴더는 모든 파일에 생성 표식(`@generated by @kakaocloud/mocking-gui`)이 있을 때만 삭제하고, 아니면 경고 후 둔다.
6. **집계** — `out/index.ts`를 출력 폴더가 존재하는 소스 기준으로 다시 만든다. 첫 실행에서 실패한 소스는 import하지 않는다.

| 상황                     | 기본                                   | `--strict` |
| ------------------------ | -------------------------------------- | ---------- |
| 소스 수신·파싱·변환 실패 | 해당 소스 기존 출력 유지, 경고, exit 0 | exit 1     |
| 설정 오류                | exit 2                                 | exit 2     |
| `--check` 결과 차이      | exit 1                                 | exit 1     |

### 3.4 생성 파일 구성

```text
mocks/generated/
├── index.ts               # 소스 집계 (generatedHandlers, 소스별 namespace)
└── petstore/
    ├── constants.ts       # BASE_URL, DOCS_URL, 응답 본문 상수
    ├── handlers.ts        # operation별 named export + handlers 배열
    └── index.ts
```

```ts
// petstore/constants.ts
// @generated by @kakaocloud/mocking-gui codegen — do not edit. source: petstore
export const BASE_URL = 'https://petstore3.swagger.io/api/v3';
export const DOCS_URL = 'https://petstore3.swagger.io';
export const GET_PET_BY_ID_200 = {
  id: 10,
  name: 'doggie',
  photoUrls: ['string'],
  status: 'available',
};

// petstore/handlers.ts
import { BASE_URL, DOCS_URL, GET_PET_BY_ID_200 } from './constants';
import type { HandlerConfigOption } from '@kakaocloud/mocking-gui';

export const getPetById = {
  name: 'Find pet by ID',
  method: 'get',
  url: `${BASE_URL}/pet/:petId`,
  source: 'petstore',
  docsUrl: DOCS_URL,
  responseVariants: [
    { name: 'successful operation', status: 200, body: GET_PET_BY_ID_200 },
    { name: 'Invalid ID supplied', status: 400 },
  ],
} as const satisfies HandlerConfigOption;

export const handlers = [findPetsByStatus, getPetById /* …정적 경로 우선 */] as const;

// mocks/generated/index.ts
import * as petstore from './petstore';
export { petstore };
export const generatedHandlers = [...petstore.handlers] as const;
```

| 항목          | 규칙                                                                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 순서          | spec의 path·method 순서 유지 + 정적 경로 우선(stable, S10과 동일). spec 내용이 같으면 출력이 같다                                                                           |
| URL           | `${BASE_URL}` + `normalizePathParams(path)`. ADR-0005(`{kubeflow-id}`→`:kubeflow_id`), ADR-0006(`{id}:cancel`→`:id:cancel`, `\:` 미출력) 준수                               |
| handler 이름  | `summary ‖ operationId ‖ METHOD path`. 소스 안에서 중복 시 ` (METHOD path)` 접미                                                                                            |
| export 식별자 | operationId camelCase, 없으면 method + path PascalCase. 충돌 시 spec 순서대로 `2`, `3` 접미. 숫자 시작·예약어는 `op` 접두                                                   |
| 상수 식별자   | export 식별자의 UPPER*SNAKE + `*<status>` (`default`는 `\_DEFAULT`)                                                                                                         |
| variant       | 응답 코드별 1개. 이름은 `description` 첫 줄(없으면 status), 중복 시 ` (<status>)` 접미. `default`→500, 200–599 밖은 생략                                                    |
| 본문          | media type `example` > `examples` 첫 `value` > openapi-sampler. 본문 없는 응답은 `body` 생략                                                                                |
| 비지원 method | `trace` 등은 생략 후 경고 (현행 규칙)                                                                                                                                       |
| 문자열 출력   | `JSON.stringify`로 escape. template literal은 `` ` ``·`${`를 escape                                                                                                         |
| 머리 주석     | 생성 표식 + source name. 타임스탬프·도구 버전은 기록하지 않음                                                                                                               |
| 타입          | handler는 `as const satisfies HandlerConfigOption`, `any` 없음. 본문 상수는 `as const` 없이 출력(readonly 배열의 `JsonBodyType` 대입 문제 회피, Phase 2 타입 테스트로 확인) |

Factories 계층은 생성하지 않는다. 동적 응답이 필요하면 사용자가 factory와 수작업 handler를 작성한다.

### 3.5 Base URL

`BASE_URL`은 생성 시점에 아래 순서로 결정한 리터럴이다.

1. `sources[].serverUrl`
2. OpenAPI 3 `servers[0].url` — 변수는 `default`로 치환, 상대 URL은 spec URL 기준으로 해석
3. Swagger 2.0 `schemes[0]://host` + `basePath`
4. `url`이 http(s)이면 그 origin

- 로컬 파일 소스에서 절대 URL을 얻지 못하면 해당 소스를 실패로 처리한다.
- `serverUrl: "*"`는 MSW origin wildcard(`*/pet/:petId`)로 출력한다. 환경마다 origin이 다른 팀을 위한 선택지이며, 키에 origin이 없어 시나리오가 환경 간에 이식된다. 패널 그룹은 `API List`로 표시된다.
- 런타임 env 치환은 하지 않는다. 커밋 결과가 실행 환경에 따라 달라지고, 저장 키와 쿠키 해시(ADR-0008)가 환경마다 달라지기 때문이다.

### 3.6 `mocks` 연결과 중복 처리

```ts
// mocks/config.ts
import { generatedHandlers } from './generated';
import { handlers } from './handlers';

export const mockConfig: MockingConfig = {
  mocks: [...generatedHandlers, ...handlers],
};

// mocks/handlers/pet.ts — 생성 handler에 variant를 더하는 경우
import { petstore } from '../generated';

export const getPetById = {
  ...petstore.getPetById,
  responseVariants: [
    { name: 'Sold pet', status: 200, body: SOLD_PET },
    ...petstore.getPetById.responseVariants,
  ],
};
```

`dedupeHandlers` 규칙 (C4 권고):

1. 판정 키는 `getHandlerUniqueKey`(method + param 이름을 마스킹한 URL, ADR-0006 형식)이다.
2. `source`가 없는 handler(수작업)가 `source`가 있는 handler(생성)보다 우선한다. 배열 순서와 무관하다.
3. 같은 등급끼리는 뒤 항목이 앞 항목을 대체하고 위치는 앞 항목 자리를 유지한다. S5의 현행 Map 동작을 명문화한 것이며, spread로 확장한 handler(`source` 유지)가 원본 뒤에 오면 원본을 대체한다.
4. 수작업끼리의 중복은 실수일 가능성이 높으므로 개발 모드에서 1회 집계 경고한다.
5. 브라우저(`useSetupMockingGUIWorker`)와 서버(`createMockingServer`)가 같은 함수를 같은 입력에 적용한다. 저장 키와 쿠키 해시 색인(`state.ts:41-47`)이 양쪽에서 일치한다.

- 시나리오·저장 키는 `getHandlerKey`(원문 URL) 기준이다. 제거된 생성 handler를 가리키는 시나리오 항목은 기존 규칙대로 건너뛴다(`src/utils/scenario.ts:128-140`).
- `defineRegistry`는 같은 `method.url`과 같은 이름에서 throw하므로, 생성 handler와 수작업 handler를 한 registry에 섞지 않도록 문서화한다.

### 3.7 저장 상태 견고성 (K5, 설계자 선택)

가장 단순한 방식을 택한다. 별도 migration 없이 기존 검증 경로가 잔존 값을 재설정하게 둔다. `PERSIST_VERSION`은 올리지 않는다. 올리면 zustand가 migrate 함수 없이 저장 상태 전체(사용자 시나리오 포함)를 버리고, `serializeScenario` envelope 값도 함께 바뀐다.

| 잔존 데이터                            | 처리                                                                                                                   | 근거                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `swaggerSources`                       | 저장된 적 없음                                                                                                         | `src/store/useHandlerStore.ts:241-245`                                 |
| `swaggerResponseVariants`              | handler 정의의 필드, 저장된 적 없음                                                                                    | 동일                                                                   |
| `handlerConfigs[*].type = 'Swagger'`   | `setupInitialState` → `validateAndUpdateStoredConfig`가 유효하지 않은 type으로 판정해 type·variant 재설정(active 유지) | `src/utils/handler/core.ts:8-21,84-95`                                 |
| 시나리오 `configs[*].type = 'Swagger'` | 적용 시 같은 검증으로 재설정. 일치 판정은 type 불일치로 Inactive 표시                                                  | `src/utils/scenario.ts:37,136`                                         |
| 쿠키 `.S` 항목                         | `charToType`이 모르는 문자에 `null`을 반환하고 handler 기본 type을 사용                                                | `src/utils/server/state.ts:94`, `src/utils/common/syncFormat.ts:51-56` |

보장 조건은 세 가지다: `isHandlerTypeValid`의 `default: return false` 분기 유지, `charToType` fallback 변경, 잔존 1.x fixture로 패널 기동 단위 테스트 1건.

### 3.8 CLI 패키징 (C6 권고)

- `package.json`: `"bin": { "mocking-gui": "./dist/cli.js" }`, build를 `tsc && vite build && vite build -c vite.cli.config.ts`로 변경한다.
- `vite.cli.config.ts`: `build.ssr: 'src/cli/index.ts'`, target `node22`, ESM 단일 출력, `emptyOutDir: false`, banner `#!/usr/bin/env node`, Node 내장 모듈 external. `openapi-sampler`·`yaml`은 `cli.js`에 번들한다. 브라우저 번들에서 `openapi-sampler`가 빠지므로 devDependencies로 옮긴다.
- 소스 배치: `src/codegen/`(스키마 검증·수신·변환·출력; React·store·msw 값 import 금지), `src/cli/index.ts`(인자 파싱·exit code). v2 Q1이 3분할로 확정되면 `packages/mocking-cli`로 폴더 이동만으로 옮긴다.
- `exports` subpath는 추가하지 않는다. `bin`은 entry가 아니므로 ADR-0007(Proposed)과 충돌하지 않는다. 프로그램 API가 필요해지면 ADR-0007 정책대로 `./experimental`을 거쳐 추가한다.
- 실행 안내는 npm script(`mocking-gui codegen`) 또는 `npx @kakaocloud/mocking-gui codegen`으로 통일한다(R7).

## 4. 영향 범위

### 4.1 패키지 소스 (`packages/mocking-gui/`)

기존 `src/` 파일 36개(삭제 8, 이동 2, 수정 26)가 영향을 받는다.

| 구분 | 파일                                                                                                            | 변경                                                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 삭제 | `src/components/features/swagger-section/index.tsx`, `swagger-config/index.tsx`, `swagger-connection/index.tsx` | Swagger 탭 전체 (K2)                                                                            |
| 삭제 | `src/hooks/useSwaggerHandlerSetup.ts`                                                                           | 브라우저 런타임 로딩 (K3)                                                                       |
| 삭제 | `src/utils/swagger/load.ts`, `export.ts`                                                                        | 런타임 fetch, JSON Convert 변환                                                                 |
| 삭제 | `src/utils/swagger/merge.ts`, `merge.test.ts`                                                                   | variant 주입 제거. 중복 제거 역할과 colon-action 회귀 케이스는 `utils/handler/dedupe.ts`로 이관 |
| 이동 | `src/utils/swagger/convert.ts`, `convert.test.ts` → `src/codegen/`                                              | `responseVariants` 출력, base 결정 분리, example 우선                                           |
| 수정 | `src/types/config.ts`                                                                                           | `swagger`·`SwaggerSourceConfigOption` 삭제, `HandlerConfigOption.source?`·`docsUrl?` 추가       |
| 수정 | `src/types/handler.ts`                                                                                          | `HandlerType.SWAGGER`, `swaggerResponseVariants` 삭제                                           |
| 수정 | `src/types/index.ts`, `src/index.ts`, `src/__tests__/entries/index.surface.test.ts`                             | root 타입 표면에서 `SwaggerSourceConfigOption` 제거                                             |
| 수정 | `src/constants/tab.ts`, `src/components/MockingGUIPanel.tsx`                                                    | 탭 정의·콘텐츠 제거                                                                             |
| 수정 | `src/store/useHandlerStore.ts`, `src/store/types.ts`                                                            | `swaggerSources`·`initSwaggerSources`·`updateSwaggerSource`·`SwaggerSource*` 삭제               |
| 수정 | `src/hooks/useSetupMockingGUIWorker.ts`                                                                         | Swagger 대기·merge 제거, `dedupeHandlers` 적용                                                  |
| 수정 | `src/utils/server/setup.ts`                                                                                     | spec 로딩 제거, `dedupeHandlers` 적용                                                           |
| 수정 | `src/utils/handler/core.ts`                                                                                     | SWAGGER 분기 삭제 (`default: false` 유지)                                                       |
| 수정 | `src/utils/handler/convertToMsw.ts`, `convertToMsw.test.ts`                                                     | `createSwaggerHandler` 삭제                                                                     |
| 수정 | `src/utils/scenario.ts`                                                                                         | `getVariantStatusCode` SWAGGER 분기 삭제                                                        |
| 수정 | `src/utils/common/syncFormat.ts`                                                                                | `S` 기록 중단, `charToType` fallback (ADR-0012)                                                 |
| 수정 | `src/utils/browser/cookie.ts`, `cookie.test.ts`                                                                 | 절삭 우선순위를 `isSwagger`에서 `source` 유무로 변경 (ADR-0012)                                 |
| 수정 | `src/utils/server/state.ts`, `state.test.ts`, `state.roundtrip.test.ts`                                         | type fallback, SWAGGER fixture 교체                                                             |
| 수정 | `src/utils/common/keys.ts`                                                                                      | `getHandlerUniqueKey` 용도 주석 (merge → dedupe)                                                |
| 수정 | `src/components/features/api-section/api-item/APIItemControls.tsx`, `APIItemDetail.tsx`                         | Swagger variant 그룹·분기 삭제                                                                  |
| 수정 | `src/components/features/api-section/api-item/APIItemHeader.tsx`                                                | `docsUrl` 링크(http(s)만 렌더)                                                                  |
| 수정 | `src/components/features/api-section/api-list/index.tsx`                                                        | 빈 목록 안내 문구("Use the Swagger tab") 교체                                                   |
| 신규 | `src/codegen/*`, `src/cli/index.ts`, `src/utils/handler/dedupe.ts`(+test), codegen 골든 fixture                 | 생성기·CLI·공용 중복 제거                                                                       |
| 신규 | `vite.cli.config.ts`, `openapi-sources.schema.json`                                                             | Node 빌드, 소스 JSON 스키마                                                                     |
| 설정 | `package.json`                                                                                                  | `bin`, build script, `openapi-sampler` 이동, `yaml` 추가                                        |
| 문서 | `README.md`, `SERVER_SETUP.md`                                                                                  | `swagger` 옵션 기술 제거, codegen 안내                                                          |

### 4.2 문서 · 예제 · 지식 베이스

| 영역        | 파일                                                                                                                                                                                                                                      | 변경                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| docs        | `docs/guide/usage/swagger-guide.md`                                                                                                                                                                                                       | codegen 가이드로 대체(파일명·사이드바 변경)                                                  |
| docs        | `docs/.vitepress/config.ts`, `docs/index.md`, `docs/guide/{introduction,quick-start,troubleshooting,agentic-harness}.md`, `docs/guide/usage/{api,gui,handler}-guide.md`                                                                   | Swagger 탭·`swagger` 옵션·Manual/Swagger 모드 기술 제거, codegen 안내                        |
| examples    | `examples/next-app-router/mocks/config.ts`, `examples/react-csr/src/mocks/config.ts`                                                                                                                                                      | `swagger` 제거, `openapi-sources.json` + 생성물 커밋, `gen:mogu` script                      |
| examples    | showcase `mocks/config.ts`, `mocks/handlers/liveApi.ts`, `mocks/scenarios.ts`, `App.tsx`, `components/{FirstRun,PanelTour}.tsx`, `components/preview/UserScreen.tsx`, `hooks/useUserPreview.ts`, `lib/mockState.ts`, `examples/README.md` | "Manual or Swagger?" 도입부와 Swagger 탭 투어를 "생성 handler + 수작업 확장" 구성으로 재작성 |
| 지식 베이스 | `.agents/skills/handler-specification/SKILL.md`, `.agents/skills/harness-core/**`, `.agents/skills/handler-generation/SKILL.md` 외 swagger 언급 파일                                                                                      | Phase 4에서 SWAGGER 모드 기술 제거, codegen 반영                                             |

## 5. 리스크

| ID  | 내용                                                                               | 심각도 | 대응(안)                                                                                                     |
| --- | ---------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------ |
| R1  | main에 BREAKING 커밋이 병합된 뒤 v2가 미완성인 상태로 2.0.0이 자동 릴리스됨(S14)   | 높음   | 병합 전 `release/1.x` 분기, main 릴리스는 `2.0.0-alpha.N` prerelease로 한정, 정식 2.0.0은 v2 M6 종료 시 발행 |
| R2  | 브라우저 SSO 쿠키로만 인증되는 사내 spec은 Node CLI에서 받을 수 없음               | 중간   | `headers` + env 치환, 로컬 파일 입력, 토큰 발급·내려받기 절차 문서화                                         |
| R3  | 사내 프록시·사설 CA 환경에서 Node `fetch` 실패                                     | 중간   | fail-open, `NODE_EXTRA_CA_CERTS`·프록시 설정 문서화 (Node `fetch`는 `HTTP(S)_PROXY`를 기본 적용하지 않음)    |
| R4  | 대형 spec의 constants가 수 MB → IDE·tsc 지연, 운영 번들 유입 가능                  | 중간   | 소스별 출력 1 MB 초과 시 경고, `mocks` import를 dev 분기로 격리하도록 문서화, tag별 분할은 후속              |
| R5  | 외부 파일 `$ref`(다중 파일 spec) 미해석 → 본문 `null`                              | 중간   | 경고 출력, 단일 파일 bundle(`redocly bundle` 등) 안내, 외부 ref 해석은 후속                                  |
| R6  | `codegen`이 `out` 경로의 사용자 파일을 덮어쓰거나 삭제                             | 중간   | 생성 표식이 있는 파일만 교체·삭제, `out`은 cwd 내부로 제한                                                   |
| R7  | 미설치 상태의 `npx mocking-gui`가 npm의 제3자 비스코프 `mocking-gui` 패키지를 실행 | 중간   | 문서는 npm script 또는 `npx @kakaocloud/mocking-gui codegen`만 안내                                          |
| R8  | 사용자 Prettier·lint-staged가 생성물을 재포맷 → 다음 실행 때 diff                  | 낮음   | 생성 표식, `.prettierignore`·eslint ignore 안내, 출력 포맷 고정                                              |
| R9  | operationId 중복·부재, summary 중복으로 식별자·이름 충돌                           | 낮음   | spec 순서 기준 결정적 접미 규칙(§3.4), 골든 테스트                                                           |
| R10 | `dev:mogu`마다 네트워크 수신 → 오프라인·VPN 미연결 시 기동 지연                    | 낮음   | 소스별 timeout 10 s, 병렬 수신, fail-open                                                                    |
| R11 | 경로 리터럴의 path-to-regexp 특수문자(`*`, `(`, `?`, `+`)로 오매칭                 | 낮음   | 해당 operation 생략 + 경고, 테스트 표에 포함                                                                 |
| R12 | 비 JSON 응답(XML 등)도 JSON 본문으로 출력                                          | 낮음   | 현행과 동일, `rawBody` 출력은 후속                                                                           |

## 6. ADR

| ID       | 제목                                                                    | 상태     | 기존 ADR 관계                                    |
| -------- | ----------------------------------------------------------------------- | -------- | ------------------------------------------------ |
| ADR-0009 | Build-time OpenAPI codegen replaces runtime Swagger loading             | Proposed | —                                                |
| ADR-0010 | Generated handler base URL is a codegen-time literal                    | Proposed | ADR-0005·0006(Proposed) 준수                     |
| ADR-0011 | Handler provenance fields and duplicate precedence in `mocks`           | Proposed | ADR-0006 키 형식 사용                            |
| ADR-0012 | SSR sync cookie after Swagger removal                                   | Proposed | **ADR-0008(Accepted) 개정** — 절삭 우선순위 문구 |
| ADR-0013 | Codegen CLI packaging: `bin` in the main package with a Node-only build | Proposed | ADR-0007(Proposed)과 충돌 없음                   |

Accepted ADR 점검 결과: ADR-0001·0002·0004는 영향이 없다. ADR-0008의 "Swagger 항목 우선 절삭" 규칙은 Swagger 타입 제거로 대상이 사라지므로 ADR-0012로 개정한다(형식 `v2~`·예산 3,800 B는 유지).

## 7. 결정 요청 사항

| ID  | 항목             | 권고                                                                                                             | 대안                                                                        |
| --- | ---------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| C1  | 소스 JSON 스키마 | `out` + `sources[]{name(kebab-case id), url(URL·상대 파일), serverUrl, docsUrl, headers}`, 미지 키는 경고 (§3.2) | v1 필드명 유지(`configUrl`), `name`은 자유 문자열로 두고 폴더명은 slug 변환 |
| C2  | 입력 · 인증      | 로컬 파일 입력 + `headers`의 `${ENV}` 치환(`--env-file` 지원), 소스별 timeout                                    | `headers` 미지원. 인증이 필요한 spec은 사용자가 내려받아 로컬 파일로 지정   |
| C3  | Base URL         | 생성 시점 리터럴 `BASE_URL` (`serverUrl` > `servers[0]` > `host`+`basePath` > origin), `"*"` 허용 (§3.5)         | v1 규칙 유지(`serverUrl ?? origin(url)`) 또는 런타임 base 주입 factory      |
| C4  | 중복 우선순위    | 엔진 공용 `dedupeHandlers`: `source` 없는 handler 우선, 동급은 뒤 항목, 브라우저·서버 동일 적용 (§3.6)           | 배열 순서만으로 결정(뒤 항목 우선), `source` 표식 없음                      |
| C5  | 문서 링크        | `HandlerConfigOption.docsUrl` 추가, API 항목 헤더에 http(s) 링크 렌더                                            | 필드 없이 생성 파일 머리 주석에만 기록                                      |
| C6  | CLI 패키징       | 현 패키지에 `bin` + Node 전용 별도 Vite 빌드, `exports` 추가 없음 (§3.8)                                         | `packages/mocking-cli` 신설 (v2 Q1 3분할 결정이 선행되어야 함)              |
| C7  | YAML 입력        | 지원 (`yaml` 파서를 `cli.js`에 번들)                                                                             | JSON만 지원 (현행과 동일)                                                   |

## 8. 후속 절차 (승인 시)

1. C1–C7 결정을 `approvals/phase1-gate.md`에 기록하고, 대안이 채택된 항목은 해당 ADR(0009–0013)을 수정한다.
2. Phase 2 착수 전 v1.0.9에서 `release/1.x`를 분기한다(v2 run §8과 동일). 이 run의 변경은 `BREAKING CHANGE` footer를 가진 커밋으로 main에 병합하고, 릴리스는 `2.0.0-alpha.N`(dist-tag `alpha`)으로 한정한다. 정식 2.0.0은 v2 M6 종료 시 함께 발행한다.
3. Phase 2(frontend-engineer) 작업 순서: ① `src/codegen` + CLI + 골든 테스트 ② `dedupeHandlers` + `source`·`docsUrl` ③ Swagger 런타임·탭 제거 ④ 쿠키 절삭 규칙(ADR-0012) ⑤ examples 3종 전환(생성물 커밋).
4. Phase 3 검증 항목: 생성물 결정성(2회 실행 시 파일 변경 0), 생성물 `tsc --strict` 통과, fail-open·`--strict`·`--check`·설정 오류 exit code, ADR-0005·0006 URL 표, 브라우저·서버 dedupe 일치(쿠키 round-trip), 잔존 1.x 상태 fixture로 패널 기동, 브라우저 번들에서 `openapi-sampler` 제외 확인.
5. Phase 4: docs·examples·`.agents` 지식 베이스 갱신, CHANGELOG BREAKING CHANGES 문구 검토.
6. v2 M6에서 생성 출력 형식을 `defineHandler`로 전환한다. 소스 JSON과 CLI 명령·플래그는 유지한다.
