---
version: 1.0.0
name: 'Phase 1 분석 — Mocking GUI v2 아키텍처'
type: execution
run_id: 2026-11-16-v2-architecture-redesign
phase: 1
status: awaiting_approval
description: 'v1.0.9 구조 진단과 v2 설계 초안(headless core · 계층 상태 · 단일 컨트롤 프로토콜)'
---

# Phase 1 분석 — Mocking GUI v2 아키텍처

- 기준: `main` 016da2f (v1.0.9)
- 설계 문서(시각화본): https://claude.ai/artifact/TZNdqeyhrGfYhRi24AzjGC
- 상태: 결정 요청 사항(§7) 확정 대기. 확정 후 `spec.md` · ADR 초안을 작성한다.

## 1. 요구사항

1. 브라우저 GUI 지원
2. 서버(Node) 모킹 지원
3. E2E 테스트 연동
4. AI agent와의 유연한 연동

**핵심 목표 (2026-11-16 사용자 확인)**: handler 정의 한 벌을 브라우저와 서버가 동일하게 사용하고, 시나리오 기능과 E2E는 그 handler 조합으로 재사용한다. 설계 문서 개정 2에서 전체 구조 도안(그림 1)을 이 목표 기준으로 다시 작성하였다.

## 2. 설계 요지

- **D-1 handler 1벌 공용**: `mocks/handlers`의 같은 handler 객체(`defineHandler`)를 브라우저·서버·테스트가 `mocking.config.ts`를 통해 import. 런타임별 handler 정의·변환 코드 없음.
- **D-2 시나리오 = handler 조합**: `defineScenario(id, [handler.pick(variant), …])`, `extendScenario(base, id, [...])`. GUI·SSR·E2E가 같은 시나리오 객체를 적용하고, GUI에서 구성한 조합은 `mocks/scenarios/*.ts`로 export.
- **D-3 의미 기반 식별자**: `payment.approve` 같은 handler id. 상태·시나리오·쿠키·journal의 키. URL 정규화는 MSW 경계 변환으로 한정.
- **D-4 Headless core + 런타임 어댑터**: core는 MSW(peer)만 의존. 어댑터(browser/node/testing)는 MSW 인스턴스 기동과 요청 컨텍스트 제공만 담당. MSW 핸들러는 1회 생성, 응답 시점에 상태 조회.
- **D-5 계층형 상태 + 단일 컨트롤 프로토콜**: handler 기본값 < 시나리오 < 세션 override < 테스트 override, 필드 단위 병합. `describe` · `getState` · `set` · `applyScenario` · `saveScenario` · `reset` · `journal` · `diagnose`를 GUI·fixture·CLI·MCP·agent가 공용.
- **D-6 세션 기반 SSR 동기화**: 쿠키는 `mocking_sid`만 전달, 상태는 SessionStore. control route 미설치 시 ADR-0008 형식 inline 모드.
- **OpenAPI codegen 연동 (설계 문서 §5)**: OpenAPI는 실행 중에 읽지 않는다. `mocking-gui codegen`(npm script 또는 `npx @kakaocloud/mocking-gui codegen`)이 `mocks/openapi-sources.json`을 읽어 `mocks/generated/<source>/`에 일반 handler를 생성하고, `mocking.config.ts`에서 수작업 handler와 함께 등록한다. devtools는 registry의 handler를 표시하며 `source` 배지·소스 필터·`docsUrl` 링크를 둔다. 수작업 우선(ADR-0011), base URL(ADR-0010), CLI 계약(ADR-0009·0013)은 openapi-codegen run을 따른다. v2 출력 제안: id `<source>.<operationId>`, variant 키 = 응답 코드, description = 표시 이름.

정의 예시, 런타임별 코드, 상태 계층 도해, SSR 경로 도해는 설계 문서(시각화본)를 참조한다. 설계 문서 개정 5(2026-11-16)에서 전체 구조·패키지 역할·폴더를 §2로 통합하고, v1 이전 절을 삭제하고, 현행 구조 진단을 마지막 절(§11)로 이동하였다. 개정 7–8에서 구조도(그림 1)와 폴더 구조도(그림 2)를 mocking-gui 패키지 내부 기준으로 다시 작성하고, 사용자 프로젝트 관련 내용(사용 흐름, 사용자 프로젝트 폴더)을 삭제하였다.

## 3. 공개 경로와 영역별 역할 (설계 문서 §2.1 · 2.3 · 2.4 요지)

Q1 확정에 따라 단일 패키지 `@kakaocloud/mocking-gui`로 배포한다. 아래 core·gui(devtools)·cli는 패키지가 아니라 패키지 내부 영역이다. 경로 이름은 도메인(`/core`·`/devtools`)·런타임(`/browser`·`/node`)·테스트 전용(`/testing`, 검토 중) 기준이다(2026-11-16 개정). 프레임워크별 entry(`/next`·`/vite`)는 두지 않는다.

| 경로                            | 내용                                                                                                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@kakaocloud/mocking-gui`       | 타입만 (ADR-0007)                                                                                                                                                                       |
| `/core`                         | `defineHandler` · `defineScenario` · `extendScenario` · `defineConfig` · `res` (msw·DOM·Node 미사용)                                                                                    |
| `/browser`                      | `startBrowserMocking`                                                                                                                                                                   |
| `/node`                         | `startNodeMocking` · `withMockingContext` · `createControlRoute`(Web 표준) · `createControlMiddleware`(Node http). v1 `/server` 대체. Next·Vite는 이 핸들러와 `sessionId` 옵션으로 연결 |
| `/devtools`                     | `mountDevtools` · `<MockingDevtools/>` (GUI 패널)                                                                                                                                       |
| `/testing` (검토 중)            | `createTestMocking` — vitest·jest 실행 순서 연결, 호출 검증. 시나리오는 `/core` 정의 객체를 받음                                                                                        |
| `/testing/playwright` (검토 중) | E2E fixture (`@playwright/test` 의존이라 `/testing`과 분리)                                                                                                                             |
| `/experimental`                 | 기존 운영 방식 유지                                                                                                                                                                     |
| bin                             | CLI · MCP · codegen (명령 이름은 openapi-codegen run의 ADR-0013)                                                                                                                        |

의존성: `msw` 필수 peer, React·`@playwright/test` 선택 peer(Q5에서 React 내부 번들 채택 시 React 제외), Radix 등 패널 의존성은 `/devtools` import 시에만 번들 포함.

- **core (`src/` 엔진 영역)**: handler·시나리오를 정의하고 실행하는 엔진. 정의 API·타입 추론, MSW 핸들러 1회 생성과 요청별 상태 해석, 4계층 상태·세션 저장·탭 동기화, 런타임 어댑터(browser·node·next·vite·test·playwright), Control API(명령 처리·전송), journal·진단, 변환(OpenAPI → handler 정의(codegen 전용, 런타임 로딩 없음)·fromV1·시나리오 emit). UI·React·터미널 입출력 없음. 파일 쓰기는 dev 환경 시나리오 export(`mocks/scenarios/`)로 한정.
- **gui (`src/devtools/`, `/devtools`)**: 브라우저 패널. Control API 클라이언트로서 handler 조작, 시나리오 적용·저장·코드 export, journal·진단 표시. 모킹 상태를 저장하지 않으며 패널 없이도 모킹은 동일하게 동작.
- **cli (`src/cli/`, 패키지 bin)**: 터미널·CI·AI agent용. 실행 중 앱 조작(gui와 같은 프로토콜 명령), 정적 검사(`check`), OpenAPI codegen, `init`, `migrate`, MCP 서버. 상태를 보관하지 않음.
- gui와 cli는 서로 의존하지 않는다. 실행 중 앱에 대한 조작 범위는 같고, gui는 시각화, cli는 코드 작업과 MCP를 추가로 담당한다.

## 4. 폴더 구성 (설계 문서 §2.5–2.6 요지)

- **저장소**: `packages/mocking-gui` 단일 패키지를 유지하고 내부를 엔진·`devtools/`·`cli/` 폴더로 재구성한다. config·docs는 유지한다. examples는 이번 범위에서 제외한다. v1은 `release/1.x`에서 보안 수정만 유지한다.
- **내부 의존 계층** (위 → 아래로만 import): `entries/` → `devtools/ · cli/` (devtools는 protocol client·define만, cli는 openapi·emit·compat 추가) → `runtime/*` → `protocol/ · transport/ · openapi/ · compat/` → `engine/` → `state/` → `define/` → `shared/`. runtime 어댑터끼리는 import 금지. `define/`은 msw·DOM·Node API를 쓰지 않아 Playwright 러너에서도 시나리오 import가 가능하다. `test/contract/`가 세 어댑터의 응답 일치를 검증한다.
- **추가 API 후보**: `extendHandler(generated.x, { variants })` — codegen 결과에 사용자 variant를 추가하는 용도(설계 문서 §5.3).

## 5. 추진 단계

| 단계 | 범위                                                                                                                          | 종료 기준                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| M1   | `defineHandler`·`defineScenario`·`extendScenario`, 계층 상태, handler factory, journal, 테스트 어댑터(경로 검토 중), `fromV1` | v1 형식 handler 샘플(`test/fixtures`)을 `fromV1`로 변환하고 같은 시나리오로 Node 테스트 통과 |
| M2   | `startBrowserMocking`, fail-open, BroadcastChannel, window bridge                                                             | M1과 같은 config로 브라우저 동작, 워커 실패 시에도 앱 렌더                                   |
| M3   | GUI 패널을 Control API 클라이언트로 이관, 시나리오 저장·코드 export, `mountDevtools`                                          | 패널에서 저장한 시나리오를 vitest에서 import하여 통과                                        |
| M4   | `startNodeMocking`, control route 핸들러, 세션 조회(`sessionId` 옵션·ALS), SessionStore, inline fallback                      | 브라우저와 같은 config로 SSR 동작, 동시 요청 2건의 세션 격리                                 |
| M5   | Playwright fixture (`scenario`·`use`·`expectCalled`), 병렬 격리                                                               | 같은 시나리오 객체를 vitest·Playwright가 공유, 4 worker 병렬 통과                            |
| M6   | manifest, CLI, MCP, OpenAPI codegen(선행 구현의 출력 형식을 `defineHandler`로 전환), `diagnose`, 2.0.0                        | 문서·codemod 공개, 품질 게이트 통과                                                          |

## 6. 리스크

| ID  | 내용                                                     | 상태      | 대응(안)                                                     |
| --- | -------------------------------------------------------- | --------- | ------------------------------------------------------------ |
| R1  | RSC 렌더 중 MSW resolver의 `next/headers` 호출 가능 여부 | 미검증    | M4 전 spike, 불가 시 middleware 헤더 주입 + ALS              |
| R2  | 다중 프로세스 dev 서버에서 in-memory SessionStore 분할   | 미검증    | 파일 기반 store, inline fallback                             |
| R3  | control route·bridge의 운영 번들 포함                    | 설계 대응 | 별도 subpath, `NODE_ENV` 가드, 활성화 플래그, CI 번들 검사   |
| R4  | 시나리오 export 시 dev 서버의 파일 쓰기                  | 설계 대응 | `mocks/scenarios/` 하위로 경로 제한, dev 전용, 덮어쓰기 금지 |
| R5  | 1.x 사용자 이전 비용                                     | 설계 대응 | `fromV1`, codemod, 1.x 보안 수정 유지 기간 명시              |
| R6  | 비 React 호스트 mount 시 번들 크기                       | 결정 필요 | lazy import, Q5에서 결정                                     |

## 7. 결정 요청 사항

| ID  | 항목                 | 권고                                                                                                                                                                                                                                                                                            | 대안                          |
| --- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Q1  | 패키지 구성          | **확정 (2026-11-16)**: 단일 패키지 `@kakaocloud/mocking-gui` + subpath. 루트 타입 전용(ADR-0007), `/core` · `/browser` · `/node` · `/devtools` · `/experimental` + bin, `/testing` · `/testing/playwright`는 검토 중. 프레임워크별 entry 없음. 엔진·devtools·cli 경계는 내부 폴더와 lint로 유지 | core · gui · cli 3분할 (기각) |
| Q2  | SSR 상태 전달 기본값 | 세션 참조 + SessionStore                                                                                                                                                                                                                                                                        | v2 쿠키 토큰 기본             |
| Q3  | OpenAPI 처리         | **확정 (2026-11-16)**: 소스 JSON + `codegen` 명령으로 handler 파일 생성, 패널 Swagger 탭 제거, `swagger` 옵션은 호환 경로 없이 삭제. 2.0.0 범위로 선행 구현 → `2026-11-16-openapi-codegen` run                                                                                                  | 런타임 로딩 유지              |
| Q4  | v1 호환 범위         | `fromV1` 어댑터를 2.x 동안 유지                                                                                                                                                                                                                                                                 | 완전 단절                     |
| Q5  | GUI 프레임워크 의존  | `mountDevtools()` + React 내부 번들                                                                                                                                                                                                                                                             | React peer 유지               |

## 8. 후속 절차 (승인 시)

1. Q1–Q5 결정을 `approvals/phase1-gate.md`에 기록한다.
2. `spec.md`를 작성하고 ADR 초안(식별자 모델, 계층 상태, 컨트롤 프로토콜, SSR 세션 저장소 — ADR-0001 부분 대체, 패키지 구성·공개 경로 — ADR-0007 개정(`/server` → `/node`, `./scenario`를 `/core`로 통합, `/testing` 채택 시 테스트 전용 경로 예외 추가))을 `agent-artifacts/decisions/`에 등재한다.
3. M1 착수와 병행하여 R1 검증 spike를 수행한다.

## 9. 현행 구조 진단

| ID  | 심각도 | 현행 구조                                                                       | 결과                                                                                           | 근거                                                                            |
| --- | ------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| D1  | 높음   | 엔진이 React effect 3단계에 존재, 서버는 별도 경로로 재구현                     | GUI 없이 엔진 사용 불가, 브라우저·서버 동작 분기(`delay` SSR 미반영)                           | `hooks/useSetupMockingGUIWorker.ts`, `utils/server/setup.ts`                    |
| D2  | 높음   | 식별자가 `${method}.${url}` (절대 URL 포함)                                     | 환경별 origin 차이로 시나리오 이식 불가, URL 정규화 ADR 3건 발생                               | `utils/common/keys.ts:10`                                                       |
| D3  | 중간   | Manual/Auto/Swagger를 `type`으로 상태에 저장                                    | Auto 핸들러는 variant 선택 불가, `defineScenario`가 `MANUAL` 고정 기록                         | `utils/handler/core.ts`, `api/scenario/scenario.ts:135`                         |
| D4  | 중간   | 토글마다 핸들러 전체 재생성 + `resetHandlers()`                                 | 런타임 `worker.use()` override 소거, 테스트 중 상태 전환 경로 없음                             | `hooks/useSetupMockingGUIWorker.ts:131`                                         |
| D5  | 높음   | `MockingGUIBoundary`가 준비 전까지 children 대신 전체 화면 `LoadingPage` 렌더   | Swagger 로딩만큼 앱 표시 지연, 워커 기동 실패 시 호스트 앱 미표시                              | `components/MockingGUIBoundary.tsx:20`                                          |
| D6  | 높음   | 렌더마다 `setupMockingServer` → `listen()` → `close()`, `globalThis` 싱글톤 1개 | 동시 SSR 요청 간 상태 대체·가로채기 해제 가능(코드 경로 분석, 미재현), 호출마다 Swagger 재요청 | `examples/next-app-router/app/page.tsx:18-29`, `utils/server/setup.ts:23,38-45` |
| D7  | 중간   | 상태를 3,800 B 쿠키로 인코딩, 서버가 해시 역참조                                | 예산 초과 시 절삭, `delay` 미전달, 병렬 E2E 격리 불가                                          | `utils/common/syncFormat.ts`, ADR-0001·0003·0008                                |
| D8  | 중간   | `applyScenario`가 zustand persist envelope을 `addInitScript`로 기록             | 부팅 전에만 적용, 호출 검증 수단 없음, 저장 포맷 변경이 테스트로 전파                          | `api/scenario/serialize.ts`, `api/scenario/adapter.ts`                          |
| D9  | 낮음   | persist에 `storage` 이벤트 구독 없음                                            | 탭 간 상태 덮어쓰기                                                                            | `store/useHandlerStore.ts`                                                      |
| D10 | 낮음   | `useMemo` 의존성이 `JSON.stringify(mocks)`                                      | 함수 변경이 HMR에서 미감지                                                                     | `hooks/useSetupMockingGUIWorker.ts:46`                                          |
| D11 | 중간   | 상태 조회·변경이 GUI 전용, 오류는 콘솔 문자열, 요청 기록 없음                   | agent가 소스·콘솔로 상태 추정, 문서 드리프트(`SERVER_SETUP.md`)                                | `src/server.ts`, `packages/mocking-gui/SERVER_SETUP.md`                         |
