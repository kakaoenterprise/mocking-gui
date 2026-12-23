# 앱 안 경로만 남기는 간소화 (2026-12-21)

mock session을 앱 안 경로(앱의 route, 서버 렌더 가로채기, 브라우저 전달) 하나로만 쓰도록 줄입니다. 별도 서버 모드와 pick의 `after`, 지연만 있는 pick을 지웁니다. 결정은 PR #50 작성자가 2026-12-21에 내렸고, 근거는 같은 날 리뷰에서 재현한 결함입니다(PR 논의 15~17).

## 핵심 문제

session의 결정(`decide`)과 응답 생성이 URL을 서로 다른 방법으로 판정합니다.

- 결정은 엔진 자체 matcher(`matcher.ts`)가 origin을 떼고 경로만 비교합니다.
- 응답 생성은 각 런타임의 MSW가 handler의 전체 URL로 비교합니다.

엔진 matcher가 경로만 보는 이유는 별도 서버 모드입니다. 이 모드에서는 요청이 backend 주소가 아니라 mock 서버 자신의 주소(`http://127.0.0.1:<port>/s/<id>/...`)로 들어오므로 경로 말고는 handler를 찾을 방법이 없습니다. 앱 안 경로에서는 요청이 실제 backend URL을 그대로 갖고 있어 MSW와 같은 방법으로 판정할 수 있습니다.

## 지금과 바뀐 뒤

| 대상                                                                                                    | 지금                                         | 바뀐 뒤                                                | 근거                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL 판정                                                                                                | 결정은 경로만, 응답 생성은 전체 URL          | 둘 다 MSW `matchRequestUrl`로 전체 URL                 | 재현한 결함 다섯 건 중 네 건(같은 경로를 가진 다른 host, host wildcard, `baseUrl` 경로 경계, 응답을 만들지 못한 결정의 pick 소모)이 이 차이에서 나옴                              |
| 별도 서버 (`listen()`, `handle()`의 mock 응답, `/s/<id>`, `defaultScenario`, 501 응답, CORS, `baseUrl`) | 있음                                         | 없음. `handle()`은 조작 API, `whoami`, `decide`만 받음 | 경로 판정이 필요한 유일한 이유. PR 논의 6·14번(인증 없는 서버, 모든 origin 허용 CORS)도 이 모드의 문제                                                                            |
| `MockServer.respond()`                                                                                  | 있음                                         | 없음                                                   | 48a4a06 이후 호출하는 곳이 없음                                                                                                                                                   |
| `mountMockServer`의 `allowedOrigins`                                                                    | 있음                                         | 없음                                                   | 다른 origin의 브라우저 호출은 CORS 응답이 있어야 읽을 수 있는데 CORS를 지움. 페이지의 `decide` 호출도 `credentials: 'same-origin'`이라 다른 origin에서는 session 쿠키가 가지 않음 |
| 같은 key의 handler                                                                                      | 판정은 첫 handler, key 조회는 마지막 handler | 둘 다 첫 handler                                       | 재현한 결함(결정과 응답 생성이 다른 handler를 씀)                                                                                                                                 |
| pick의 `after`                                                                                          | 있음                                         | 없음                                                   | 예제와 문서 안내에서 쓰지 않음. 무장 상태가 session 복제·상세 응답에까지 퍼져 있음                                                                                                |
| 지연만 있는 pick                                                                                        | 아래 답에 지연만 더함                        | 없음. `delay`는 답과 함께만                            | 응답 여부를 알기 전에 `times`를 쓰는 결함이 여기서 나옴. 최신 우선 규칙이 "답을 가진 첫 pick" 하나로 줄어듦                                                                       |
| 통과 요청의 기록                                                                                        | `status: 501`, `source: 'unhandled'`         | `status: null`, `source: 'passthrough'`                | 앱 안 경로에서 501은 실제로 나간 적이 없는 값. backend가 200을 줘도 501로 남았음                                                                                                  |

## 작업 단위

1. **판정 통합**: `matcher.ts`가 handler 전체 URL을 MSW로 비교합니다. 경로 전용 handler URL(`/api/users`)은 요청의 origin을 기준으로 봅니다. `byKey`, `byRef`, `nearestByText`는 조작 API의 handler 찾기에 그대로 씁니다. 같은 key는 첫 handler가 이깁니다.
2. **별도 서버 제거**: `nodeHttp.ts`, `cors.ts`를 지우고, `server.ts`의 mock 응답 경로와 session 경로 접두어, 기본 session, `respond()`, `listen()`을 지웁니다. `close()`는 대기 중인 `waitFor`를 풀어 주는 용도로 남깁니다.
3. **pick 축소**: `after`와 지연만 있는 pick을 지웁니다. 답을 고른 pick만 `times`를 씁니다.
4. **기록**: 통과는 `status: null`, `source: 'passthrough'`로 남깁니다.
5. **테스트**: mock 응답을 `handle()`로 보던 테스트를 앱 안 경로와 같은 순서(`decide` 다음 `answerFromDecision`)로 바꿉니다. 별도 서버 전용 테스트(`nodeHttp`, `pathPrefix`, CORS)는 지웁니다.
6. **문서**: API 안내, ADR-0016(Superseded by ADR-0017), ADR-0017 결정 항목, 이 workstream의 spec을 맞춥니다.

## 남는 것과 잃는 것

- 자기 서버가 없는 앱(정적 호스팅 SPA)은 session을 쓸 수 없습니다. Vite 개발 서버 plugin 같은 연결은 ADR-0017 Open Question 5에 있습니다.
- PoC 수치 중 별도 서버로 잰 값(빌드 결과물 E2E 137/145 등)은 앱 안 경로의 수치가 아닙니다.
- 응답 스트리밍(`respond` handler 옵션)은 앱 안 경로에서도 동작하므로 남깁니다.

## 검증 결과

조건: 2026-12-21, Apple M4 Max, Node 24.18.0, 예제 `examples/next-app-router`를 `next start`(Next.js 16.3.5)로 실행.

- [x] lint, 타입 검사, 단위 테스트(49개 파일 431건), build가 통과합니다. 별도 서버 전용 테스트 파일 3개(`nodeHttp`, `pathPrefix`, `rules`)는 지웠습니다.
- [x] 같은 경로를 가진 두 host의 handler: 각 host의 요청이 자기 handler로 결정됩니다(`session.test.ts` url matching).
- [x] host wildcard handler: 다른 host의 요청은 통과로 결정되고 pick 횟수가 줄지 않습니다.
- [x] 같은 key의 handler 둘: 결정과 응답 생성이 첫 handler를 씁니다.
- [x] `after`나 지연만 있는 pick은 400 `invalid_pick`으로 거절됩니다. 예제 앱의 조작 API에서도 같습니다.
- [x] 예제 앱의 서버 경로 검증(session 생성, 서버 렌더 mock, pick 반영, `fail`, POST body 보존, 모르는 session 404, 다른 origin 403, 동시 렌더 200건 섞임 0건)과 브라우저 경로 검증 7건이 개편 전과 같은 결과입니다. 통과한 POST의 기록은 `source: 'passthrough'`, `status: null`로 남습니다.
- [x] `dist/experimental.js`가 42.4KB(gzip 13.1KB)에서 31.1KB(gzip 9.8KB)로 줄었습니다(`pnpm build`, 같은 장비).

## 남은 일

정식화 전에 ADR-0017 Open Questions(패널과 session 연결, session 만료, 운영 빌드 차단, 자기 서버가 없는 앱)를 정합니다.
