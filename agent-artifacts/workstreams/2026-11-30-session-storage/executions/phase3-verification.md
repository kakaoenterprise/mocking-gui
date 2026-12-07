---
version: 1.0.0
name: 'Phase 3 검증 실행 기록 — 탭 단위 handler 상태(sessionStorage)와 세션 ID'
type: execution
run_id: 2026-11-30-session-storage
phase: 3
status: awaiting_approval
description: 'Phase 3 검증의 수행 순서, 실행 명령, 환경, 검증 중 변경한 테스트와 검증 도구 보정 이력. 게이트 수치·AC 판정·지적 사항은 reports/integrity-report.md가 기준이다.'
---

# Phase 3 검증 실행 기록

- 담당: testing-specialist
- 수행일: 2026-11-30
- 결과 기준 문서: `reports/integrity-report.md`

## 1. 입력

| 입력                                              | 용도                                                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `spec.md` §4–§7                                   | F1–F7, AC1–AC22, M1–M6, L1–L6                                                                         |
| ADR-0014·0015                                     | 구현 노트와 대조(경고 문구, 프로토콜 규칙, 초기화 시점)                                               |
| `executions/phase2-implementation.md`             | 변경 파일 목록, Phase 2 게이트 수치, 관찰 사항 K1–K4                                                  |
| 작업 트리 diff                                    | `git status`·`git diff` 중 이 run의 파일만 대상. 다른 run의 폴더, ADR-0009–0013, 아카이브 이동은 제외 |
| `node_modules/zustand/esm/middleware.mjs` (4.5.7) | persist hydrate 동작 확인                                                                             |

## 2. 환경

| 항목          | 값                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| OS            | macOS (Darwin 25.6.0, arm64)                                                                                    |
| Node          | 26.13.0 (로컬 기본), 22.23.4 (`~/.nvm/versions/node/v22.23.4`, `.nvmrc`의 22)                                   |
| pnpm          | 9.15.9                                                                                                          |
| 주요 패키지   | vitest 1.6.1, jsdom 30.1.2, zustand 4.5.7, msw 2.12.10, Vite 5.4.21(showcase)                                   |
| 브라우저      | Chrome for Testing 153.0.8010.12 headless shell (`~/Library/Caches/ms-playwright/chromium_headless_shell-1243`) |
| 브라우저 구동 | Node 26 내장 `WebSocket`으로 CDP를 직접 호출하는 스크립트(일회용). Playwright 패키지는 설치하지 않음            |

Node 22 실행은 `PATH` 앞에 `~/.nvm/versions/node/v22.23.4/bin`을 두어 같은 셸에서 수행하였다(`node -v`로 확인).

## 3. 수행 순서

### 3.1 품질 게이트 (최초)

`packages/mocking-gui`에서 Node 26.13.0으로 `pnpm lint` → `pnpm test` → `pnpm build` → `pnpm test:coverage`, 이어서 Node 22.23.4로 `pnpm lint` → `pnpm test` → `pnpm build`를 실행하였다. 모두 exit 0, 두 버전 모두 34 파일·268 테스트 통과.

보조 게이트:

```bash
# examples/showcase
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec eslint .                      # lint script의 --fix를 피하기 위해 직접 실행
# 루트
pnpm docs:build
pnpm exec prettier --check <변경·신규 파일>
# 마지막 단계
pnpm --filter showcase build
```

빌드 산출물은 `dist/`(gitignore)에만 생성되며, 실행 전후 `git status`에 새 파일이 없음을 확인하였다.

### 3.2 정적 검사

- 신규·변경 소스의 `any` 검색, 라이브러리 소스의 맨 전역 `localStorage`·`sessionStorage` 참조 검색.
- `dist/*.js`에서 init script의 저장소, `new BroadcastChannel` 위치, entry별 export 목록 확인.
- 신규 테스트 파일 타입 검사: `tsconfig.test.json`의 포함 범위가 `src/api`·`src/__tests__`뿐이므로 scratchpad에 이를 확장하는 임시 설정을 두고 `tsc -p <scratchpad>/tscheck/tsconfig.json`을 실행하였다. 리포지토리에는 파일을 만들지 않았다.

### 3.3 테스트 정독과 코드 리뷰

신규 테스트 7개 파일과 수정 테스트 4개 파일을 AC별로 대조하였다. 이어 zustand persist 구현(`createJSONStorage`, `toThenable`, `newImpl` hydrate)을 읽고 어댑터의 이관 순서·실패 경로, 세션 ID 프로토콜의 경합과 bfcache 경로, SSR 가드를 검토하였다. 결과는 보고서 §4이다.

### 3.4 실브라우저 확인

1. `examples/showcase`에서 `pnpm exec vite --port 5199 --strictPort --host 127.0.0.1`을 백그라운드로 실행하였다. showcase는 workspace 의존성으로 현재 빌드한 `packages/mocking-gui/dist`를 사용한다.
2. scratchpad의 `e2e/cdp.mjs`(CDP 구동부)와 `e2e/run.mjs`(점검 시나리오)를 실행하였다. 점검마다 새 프로필(`--user-data-dir`)로 headless shell을 띄우고, 브라우저 수준 auto-attach로 새 탭·팝업을 모두 잡아 콘솔·예외·요청 헤더를 기록하였다.
3. 패널 조작은 open shadow root 안의 `button[role="switch"]` 클릭으로 수행하고, 변경 키는 클릭 전후 envelope 비교로 식별하였다.
4. `applyScenario`는 빌드 산출물 `dist/experimental.js`에서 import하였다. context shim의 `addInitScript(fn, arg)`는 `(${fn})(${JSON.stringify(arg)})`를 `Page.addScriptToEvaluateOnNewDocument`로 기존·신규 탭 모두에 등록한다.
5. 저장소 실패는 init script로 모사하였다(getter가 SecurityError를 던지거나 handler 키 `setItem`이 QuotaExceededError를 던지도록 재정의).
6. 최종 실행 결과는 31 통과·0 실패·관찰 8건이다. 종료 후 dev server를 중지하고 5199 포트와 headless shell 프로세스가 남지 않았음을 확인하였다.

### 3.5 테스트 보강과 변이 검사

AC 대조에서 공백 2건을 확인하여 테스트를 추가하였다(보고서 §5). 검출력은 구현 파일에 결함을 하나씩 주입하는 변이 검사 8종으로 확인하였다. 절차는 다음과 같다.

1. 대상 파일을 scratchpad에 복사한다.
2. `perl -0pi`로 결함 1개를 주입하고, 주입 전후가 다른지 `cmp`로 확인한다.
3. 관련 테스트 파일만 `vitest run`으로 실행한다.
4. 백업으로 원복하고 `cmp`로 바이트 일치를 확인한다.

8종 모두 원복을 확인하였다. 원복 후 `git status`의 변경 파일 목록은 시작 시점과 같다(추가한 테스트 2건 제외).

### 3.6 품질 게이트 (재실행)

테스트 추가 후 Node 26.13.0·22.23.4에서 `pnpm lint`·`pnpm test`·`pnpm build`를 다시 실행하였다. 모두 exit 0, 34 파일·270 테스트 통과. Node 26.13.0에서 `pnpm test:coverage`를 다시 실행하여(exit 0) `reports/integrity-report.md` §2.2의 수치를 얻었다. 추가한 두 파일은 `prettier --check`를 통과하였다.

## 4. 검증 중 보정한 점검 오류

첫 실브라우저 실행에서 실패 3건과 관찰 공백이 있었으며, 모두 검증 도구 측 원인으로 확인하고 보정하였다. 제품 동작으로 판정을 바꾼 항목은 없다.

| 증상                                                 | 원인                                                                                                                                                          | 보정                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `applyScenario` 실측에서 `activeScenarioId`가 `null` | 점검용 시나리오의 config를 `active: false`로 만들었다. `computeScenarioMatchStats`는 활성 config만 일치로 세므로 그 시나리오는 active가 될 수 없다(기존 동작) | 시나리오 config를 `active: true`로 변경                                                 |
| AC8 실측에서 활성 handler 수 불일치                  | 점검 조건에 showcase 시드 결과를 섞었다. 라이브러리 기준(삭제·무예외)은 충족                                                                                  | 조건을 라이브러리 기준으로 한정하고 showcase 영향은 F-1로 분리                          |
| noopener 팝업이 관찰되지 않음                        | 새 프로세스의 일시 정지된 대상에 대해 `Page.enable` 응답을 기다린 뒤 실행을 재개하여 교착                                                                     | 도메인 활성화와 `Runtime.runIfWaitingForDebugger`를 함께 보낸 뒤 응답을 기다리도록 변경 |
| 사이트 데이터 차단이 적용되지 않음                   | headless shell이 프로필 Preferences의 콘텐츠 설정을 적용하지 않음                                                                                             | init script 모사로 전환하고 sessionStorage 차단·용량 초과·localStorage 차단을 분리      |

## 5. 변경 내역

| 파일                                                       | 변경                                                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/mocking-gui/src/utils/browser/session.test.ts`   | 테스트 1건 추가: "keeps the ID across a reload while tabs holding other IDs are open (AC12)" |
| `packages/mocking-gui/src/store/serverEnvironment.test.ts` | 테스트 1건 추가: "resolves no storage even though Node defines the globals (AC11)"           |
| `reports/integrity-report.md`                              | 신규                                                                                         |
| `executions/phase3-verification.md`                        | 신규(이 문서)                                                                                |

라이브러리 소스, 예제, 문서, 패키지 매니페스트, lockfile은 변경하지 않았다. 커밋하지 않았으며 `approvals/phase3-gate.md`와 `manifest.yaml`은 수정하지 않았다.

## 6. 일회용 산출물

아래 파일은 scratchpad에만 있으며 세션 정리 시 삭제될 수 있다. 재현이 필요하면 Phase 4 또는 수동 확인 담당자가 옮겨 쓴다.

| 경로                                                                                                                 | 내용                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `/private/tmp/claude-501/-Users-mei-Desktop-mocking-gui/9ffc53c5-d000-4c41-a1f9-0a94df322e1b/scratchpad/e2e/cdp.mjs` | CDP 구동부(탭·팝업 auto-attach, 콘솔·예외·요청 기록, context 단위 init script)                         |
| `/private/tmp/claude-501/-Users-mei-Desktop-mocking-gui/9ffc53c5-d000-4c41-a1f9-0a94df322e1b/scratchpad/e2e/run.mjs` | 실측 시나리오 전체(`BASE` 환경 변수로 대상 주소 지정)                                                  |
| `/private/tmp/claude-501/-Users-mei-Desktop-mocking-gui/9ffc53c5-d000-4c41-a1f9-0a94df322e1b/scratchpad/logs/`       | 게이트 로그(`n26-*`, `n22-*`, `r-n*`), 실측 로그(`e2e-run1.log`–`e2e-run4.log`, 최종은 `e2e-run4.log`) |

EOD
