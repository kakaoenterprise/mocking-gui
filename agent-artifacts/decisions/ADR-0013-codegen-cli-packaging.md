---
version: 1.0.0
name: 'ADR-0013: Codegen CLI packaging — `bin` in the main package with a Node-only build'
type: adr
status: proposed
run_id: 2026-11-16-openapi-codegen
description: '`@kakaocloud/mocking-gui`에 `bin: mocking-gui`를 추가하고 별도 Vite SSR 빌드로 Node 전용 `dist/cli.js`를 만든다. `exports` subpath는 추가하지 않는다.'
---

# ADR-0013: Codegen CLI packaging — `bin` in the main package with a Node-only build

**Status**: Proposed
**Date**: 2026-11-16
**Deciders**: System Architect
**Affected Stakeholders**: Release Manager, Frontend Engineer, 라이브러리 사용자
**Links**: `workstreams/2026-11-16-openapi-codegen/executions/phase1-analysis.md` §3.8, §7 C6, ADR-0007, `workstreams/2026-11-16-v2-architecture-redesign/executions/phase1-analysis.md` §6 Q1

---

## Context

### Background (Why?)

- 현재 빌드는 `tsc && vite build` 한 번으로 `index`·`browser`·`server`·`experimental` entry를 ES·CJS로 만든다(`vite.config.ts:45-68`). React·Tailwind 플러그인, `"use client"` 주입, dts 생성이 이 빌드에 묶여 있고 `bin`은 없다.
- CLI는 Node 전용(`fs`, `fetch`, `process`)이며 React·msw 런타임이 필요 없다. 같은 lib 빌드에 entry를 추가하면 공유 chunk에 브라우저·Node 코드가 섞일 수 있다.
- ADR-0007(Proposed)은 `exports` subpath를 도메인·런타임 이름으로 두고, 신규 기능은 `./experimental`을 거치도록 정한다.
- v2 run Q1(미결)은 core · gui · cli 3분할을 권고한다. 이 run은 Q1 결정 전에 구현될 수 있어야 한다.
- `tsc` 단독 출력은 `@utils/*` 등 path alias를 바꾸지 않아 Node에서 실행할 수 없다.

### Technical Evaluation Criteria

- 브라우저 번들 무영향: High
- ADR-0007 정책 정합: High
- v2 Q1 결과와 무관하게 이전 가능: Medium
- 빌드 구성 복잡도: Medium

---

## Decision

### Final Choice (What?)

1. `package.json`에 `"bin": { "mocking-gui": "./dist/cli.js" }`를 추가한다.
2. `vite.cli.config.ts`를 신설한다: `build.ssr: 'src/cli/index.ts'`, target `node22`, ESM 단일 출력, `emptyOutDir: false`, `rollupOptions.output.banner: '#!/usr/bin/env node'`, Node 내장 모듈 external, `openapi-sampler`·`yaml` 번들. build script는 `tsc && vite build && vite build -c vite.cli.config.ts`.
3. `openapi-sampler`는 CLI 번들 전용이 되므로 devDependencies로 옮기고, `yaml`도 devDependencies로 추가한다(설치 시 런타임 의존성 증가 없음).
4. 소스 배치: `src/codegen/`(React·store·msw 값 import 금지)과 `src/cli/index.ts`(인자 파싱·exit code). 공유는 `utils/handler/pathParams.ts`·타입만 허용한다.
5. `exports`에 subpath를 추가하지 않는다. `bin`은 import entry가 아니므로 ADR-0007의 entry 정책 대상이 아니다. 프로그램 API(`generate()`)가 필요해지면 ADR-0007대로 `./experimental`을 거쳐 도메인 이름(`./openapi`)으로 졸업시킨다.
6. `dist/openapi-sources.schema.json`을 함께 배포한다(파일 경로 참조용, `exports` 대상 아님).
7. 문서의 실행 형태는 npm script(`mocking-gui codegen`)와 `npx @kakaocloud/mocking-gui codegen`만 안내한다.
8. v2 Q1이 3분할로 확정되면 `src/codegen`·`src/cli`를 `packages/mocking-cli`로 옮긴다. 명령 이름 `mocking-gui codegen`과 플래그는 유지한다.

### Rationale (Why this?)

1. **격리**: 별도 SSR 빌드라서 브라우저 entry의 chunk·플러그인·`"use client"` 처리와 섞이지 않는다.
2. **정책 정합**: 공개 import 표면이 그대로이므로 ADR-0007과 충돌하지 않고, 개정 ADR도 필요 없다.
3. **이전 용이성**: 의존 방향을 `codegen → pathParams·types`로 제한하여 패키지 분리 시 폴더 이동으로 끝난다.
4. **설치 비용**: 번들된 단일 파일이라 사용자 의존성 트리가 늘지 않는다.

---

## Consequences

✅ `npm run gen:mogu`가 추가 설치 없이 동작한다.
✅ 브라우저 번들에서 `openapi-sampler`가 빠진다.
❌ 빌드 단계가 하나 늘어난다.
❌ 패키지 분리 시 `bin` 소유권 이전이 필요하다.

| Risk                                                         | Severity | Mitigation                                             |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------ |
| 미설치 상태의 `npx mocking-gui`가 제3자 비스코프 패키지 실행 | Medium   | 문서는 npm script·스코프 명시 `npx`만 안내             |
| CLI 번들에 React·msw가 딸려 들어감                           | Low      | ESLint import 제한 규칙, 빌드 산출물 검사(AC10과 함께) |
| main 빌드의 `emptyOutDir`가 `cli.js`를 지움                  | Low      | main → cli 순서 고정, cli 빌드는 `emptyOutDir: false`  |

---

## Alternatives Considered

### A: `packages/mocking-cli` 신설 (`@kakaocloud/mocking-cli`)

❌ 현재는 보류. v2 Q1 결정이 선행되어야 하고, 이 run 단독으로 패키지·릴리스 구성을 늘리게 된다. Q1이 3분할로 확정되면 이 ADR의 8항으로 이전한다.

### B: 기존 lib 빌드에 `cli` entry 추가

❌ ES·CJS 이중 출력, React 플러그인·dts·`"use client"` 처리가 CLI에 적용되고, 공유 chunk에 Node·브라우저 코드가 섞일 수 있다.

### C: `./openapi` subpath로 프로그램 API 공개

❌ 현재 수요가 없고, ADR-0007상 신규 기능은 `./experimental`부터 시작해야 한다. 필요 시 후속으로 추가한다.

### D: `tsc` 단독 컴파일

❌ path alias가 출력에 남아 Node에서 실행할 수 없다.

---

## Related ADRs

- ADR-0007: Subpath entry policy (Proposed) — 무충돌, 프로그램 API 추가 시 따를 정책
- ADR-0009: codegen 결정 (상위)

## Implementation Notes

- `src/cli/index.ts`: `node:util` `parseArgs`로 인자 파싱(의존성 없음), exit code 0/1/2.
- `process.loadEnvFile()`(Node ≥ 22, `engines` 충족)로 `--env-file` 처리.
- 검증: `pnpm pack` 결과에 `dist/cli.js`(shebang, 실행 가능)·schema 포함, `dist/browser.js`에 `openapi-sampler` 미포함.

## Decision Log

| Date       | Owner            | Action    | Result   |
| ---------- | ---------------- | --------- | -------- |
| 2026-11-16 | System Architect | 초안 작성 | Proposed |
