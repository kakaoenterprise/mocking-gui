---
version: 1.5.0
name: 'ADR-0018: 서버 렌더 앱에서 패널 상태를 탭 session으로 저장소에 둔다 (experimental)'
type: adr
status: proposed
run_id: 2026-11-30-agent-test-automation
description: '서버 렌더가 있는 앱에서 패널 상태를 탭 ID를 이름으로 한 session에 올리고, 서버는 요청에 실린 탭 ID로 그 session을 찾아 렌더한다. 원본은 탭, 서버는 사본. 서버 렌더가 없는 앱은 지금과 같다.'
---

# ADR-0018: 서버 렌더 앱에서 패널 상태를 탭 session으로 저장소에 둔다 (experimental)

**Status**: Proposed
**Date**: 2026-12-22 (프로토타입 점검, 구현과 구현 후 점검 반영: 같은 날)
**Implementation**: PR 50에 포함 (`13b0966`, 리뷰 반영 `fbddaad`·`faec53b`·`7639a70` 이후)
**Deciders**: Project Owner (2026-12-22 방향 결정: 패널 상태도 에이전트처럼 저장소 형태로 통일한다. 서버 렌더가 없으면 브라우저, 있으면 서버에 둔다. 결정할 것은 근거를 기반으로 권장안으로 정한다)
**Affected Stakeholders**: 서버 렌더 앱에서 패널을 쓰는 사람, `installMockingServer`·`mountMockServer` 사용자
**Links**: ADR-0001 · ADR-0008 · ADR-0014 · ADR-0015 · ADR-0017 (Open Question 1·2·6)

---

## 요약

서버 렌더가 있는 앱에서 패널 상태는 지금 `mocking_gui_sync` 쿠키 하나에 담겨 서버로 갑니다. 쿠키는 같은 origin의 모든 탭이 하나를 같이 쓰므로, 탭마다 나뉜 패널 상태(ADR-0014)와 서버 렌더가 어긋날 수 있습니다. 마지막으로 쿠키를 쓴 탭의 상태로 다른 탭의 화면이 그려지는 것입니다.

추천 방향은 다음과 같습니다.

- `experimental.session.endpoint`를 설정한 서버 렌더 앱에서는, 탭마다 자기 탭 ID(ADR-0015)를 이름으로 한 session을 저장소에 하나 둡니다. 패널 상태가 바뀌면 beacon으로 그 session에 올립니다.
- 서버는 요청에 실린 탭 ID로 session을 찾아 렌더합니다.
  - 페이지 안에서 일어나는 요청(Next의 페이지 이동, server action, `router.refresh()`)에는 worker가 탭 ID 헤더를 붙입니다.
  - 새로고침 같은 문서 요청에는 탭이 미리 써 둔 쿠키로 탭 ID가 실립니다. 쿠키는 탭이 열릴 때, 포커스를 받을 때, 다시 보일 때, 상태를 바꿀 때 씁니다.
- 상태의 원본은 탭에 두고, 서버의 session은 사본입니다. 브라우저 요청은 지금처럼 탭이 직접 답합니다.
- 서버 렌더가 없는 앱과 `endpoint`를 설정하지 않은 앱은 바뀌지 않습니다.

처음 초안은 문서 요청용 쿠키를 페이지를 떠나기 직전(`beforeunload`)에 쓰려고 했습니다. 하지만 프로토타입 점검에서 Chrome 계열의 F5 새로고침에 이 쿠키가 실리지 않는 경우가 많아, "미리 써 두는" 방식으로 바꿨습니다(점검 1). 상태를 올리는 요청도 처음에는 `keepalive` PUT이었지만, Firefox에서 페이지의 MSW worker를 거친 요청이 새로고침 직전에 보내면 모두 사라져 `sendBeacon` POST로 바꿨습니다(점검 4).

이 문서는 ADR-0017의 Open Question 1(탭 ID를 session ID로)과 2(패널과 session 연결)의 설계입니다. 구현은 처음에 별도 PR로 계획했으나 2026-12-23에 PR 50에 포함했습니다.

---

## 배경

### 지금 상태

| 쓰는 사람               | 상태가 있는 곳                                                           | 서버 렌더가 상태를 받는 방법                                                               |
| ----------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| 패널, 서버 렌더 없는 앱 | 탭의 `sessionStorage`                                                    | 해당 없음                                                                                  |
| 패널, 서버 렌더 앱      | 탭의 `sessionStorage`, 그리고 origin 공유 쿠키 `mocking_gui_sync`에 사본 | 요청의 쿠키를 읽어 복원 (`reconstructHandlerConfigsFromCookie`)                            |
| 에이전트·테스트         | 앱 서버 메모리의 session 저장소                                          | 요청의 `mogu_session` 쿠키나 `x-mogu-session` 헤더의 session ID로 저장소에 묻기 (`decide`) |

### 문제

**1. 마지막에 쿠키를 쓴 탭이 이깁니다.**
쿠키는 같은 이름에 origin당 값을 하나만 가집니다. #52는 탭이 다시 보일 때(`visibilitychange`) 자기 상태로 쿠키를 다시 쓰게 해서, 탭을 하나씩 오가는 경우는 맞췄습니다. 그래도 아래 두 경우가 남습니다.

- 창 두 개를 나란히 띄우고 B의 패널을 바꾼 뒤 A를 새로고침하는 경우입니다. 두 탭 모두 "보이는" 상태라 `visibilitychange`가 생기지 않습니다.
- 뒤에 있는 탭이 `router.refresh()`나 server action으로 서버에 요청하는 경우입니다.

**2. 쿠키에 담을 수 있는 크기에 한계가 있습니다.**
값이 3,800바이트(`COOKIE_BUDGET`, ADR-0008)를 넘으면 Swagger 항목부터 버리고, 그래도 넘으면 Manual·Auto 항목까지 버립니다. 버린 항목은 서버 렌더에 반영되지 않습니다.

**3. 서버 렌더의 판정 경로가 두 갈래입니다.**
`installMockingServer`(`src/api/inapp/install.ts`)는 session ID가 있으면 저장소에 묻고, 없으면 쿠키로 handler 묶음을 만듭니다. 같은 일을 두 방식으로 합니다.

### 이미 정해진 것

- **탭 ID를 session ID로 쓴다** (ADR-0017 Open Question 1, 소유자 결정). ADR-0015의 "ID는 식별 전용이고 서버로 보내지 않는다" 부분을 대체합니다.
- **에이전트 session의 원본은 저장소 하나다** (ADR-0017 결정 4). 이 문서는 에이전트 session을 바꾸지 않습니다.
- **서버 렌더가 없으면 브라우저, 있으면 서버** (2026-12-22 소유자 결정).

### 평가 기준

- 한 브라우저의 여러 탭이 서로 다른 패널 상태로 서버 렌더를 받는다: **Critical**
- 서버 렌더가 없는 앱과 `endpoint`를 설정하지 않은 앱의 동작이 바뀌지 않는다: **Critical**
- 패널 상태 크기가 서버 렌더 반영을 제한하지 않는다: High
- 서버를 재시작해도 탭의 상태가 사라지지 않는다: High
- 앱 쪽 설정을 PR 50(`endpoint`, `mountMockServer`, `installMockingServer({ sessions })`) 이상으로 늘리지 않는다: Medium

---

## 프로토타입 점검

설계의 확인되지 않은 세 가지를 2026-12-22에 시험했습니다.

- 공통 조건: macOS(Apple M4 Max), Node 24.18.0, playwright-core 1.66.1
- 브라우저: Chromium 161.0.8219.4 (headless shell, new headless), Firefox 162.0.1, WebKit 27.2
- 점검 1·3은 127.0.0.1에 띄운 Node HTTP 서버로, 점검 2는 PR 50의 예제 앱(Next.js 16.3.5 `next start`)에 프로토타입을 붙여 시험했습니다.
- 스크립트와 프로토타입은 리뷰 작업 폴더에만 있고 커밋하지 않았습니다.
- 점검 4·5는 구현을 마친 뒤 예제 앱(`next build` 후 `next start -p 3110`)에 검증용 페이지 하나를 더해 시험했습니다. 페이지는 서버에서 mock 대상 url을 호출하고 응답 상태를 화면에 출력합니다. 검증용 페이지는 커밋하지 않았습니다.

**점검 1: 새로고침 요청에 탭 ID 쿠키가 실리는가**

`beforeunload`에서 쿠키를 쓰고, 페이지가 뜰 때 지우는 방식으로 20회씩 새로고침했습니다. 표의 값은 "방금 떠난 페이지가 쓴 값이 새로고침 요청에 실린 횟수"입니다.

| 브라우저                | 브라우저가 시작한 새로고침 (`page.reload()`, F5에 해당) | 페이지 JS의 `location.reload()` |
| ----------------------- | ------------------------------------------------------- | ------------------------------- |
| Chromium headless shell | 1/20                                                    | 20/20                           |
| Chromium new headless   | 15/20                                                   | 20/20                           |
| Firefox                 | 20/20                                                   | 20/20                           |
| WebKit                  | 20/20                                                   | 20/20                           |

Chromium에서는 `beforeunload`에서 쓴 쿠키 값과 새로고침 요청이 경쟁해, 요청에 실리지 않는 경우가 있습니다. 원인은 추정입니다. Chromium이 `document.cookie` 쓰기를 네트워크 쪽에 비동기로 반영하고, 브라우저가 시작한 새로고침은 그 반영을 기다리지 않는 것으로 보입니다.

같은 조건에서 쿠키를 새로고침보다 먼저 써 두면, 네 환경 모두 20/20으로 실렸습니다. 써 둔 시점과 새로고침 사이의 간격이 0ms, 20ms, 100ms인 경우를 모두 시험했습니다. 0ms는 테스트 도구의 호출 왕복 몇 ms를 포함합니다.

`pagehide`와 `visibilitychange`는 새로고침 요청이 나간 뒤에 실행되어 세 브라우저 모두 늦었습니다.

**점검 2: worker가 페이지 안 요청에 탭 ID 헤더를 붙일 수 있는가**

worker handler 하나를 프로토타입으로 붙였습니다. 이 handler는 같은 origin이면서 `RSC: 1` 헤더나 `Next-Action` 헤더가 있는 요청만 골라, 원래 헤더에 `x-mogu-tab`을 더해 다시 보냅니다(`fetch(bypass(request, { headers }))`). 서버 페이지는 받은 헤더를 화면에 출력합니다.

| 요청                               | Chromium         | Firefox          | WebKit           |
| ---------------------------------- | ---------------- | ---------------- | ---------------- |
| 첫 문서 요청                       | 헤더 없음        | 헤더 없음        | 헤더 없음        |
| server action (FormData 본문 포함) | 탭 ID, 본문 유지 | 탭 ID, 본문 유지 | 탭 ID, 본문 유지 |
| `router.refresh()`                 | 탭 ID            | 탭 ID            | 탭 ID            |
| `Link` 이동                        | 탭 ID            | 탭 ID            | 탭 ID            |
| server action 안의 `redirect()`    | 탭 ID            | 탭 ID            | 탭 ID            |

첫 문서 요청에 헤더가 없는 것은 예상한 결과입니다. 문서 요청은 쿠키로 처리합니다.

**점검 3: 상태를 바꾸자마자 새로고침하면 서버가 새 상태를 받는가**

상태를 바꾸고(PUT) 같은 동작 안에서 바로 `location.reload()`를 부르는 것을 30회씩 반복했습니다. 서버는 새로고침 요청의 revision에 사본이 이를 때까지 최대 1,000ms 기다리게 했습니다.

| 브라우저 | `keepalive` PUT, 본문 200B | `keepalive` PUT, 본문 16KB                                 | 일반 PUT, 본문 200B                                  |
| -------- | -------------------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| Chromium | 30/30, 대기 0ms            | 30/30, 대기 0ms                                            | 30/30, 대기 0ms                                      |
| Firefox  | 30/30, 대기 0ms            | 30/30, 대기 0ms                                            | 30/30, 대기 0ms                                      |
| WebKit   | 30/30, 대기 0ms            | 30/30 (2회는 새로고침 요청보다 늦게 도착, 최대 2.4ms 대기) | 18/30. 12회는 새로고침 중에 PUT이 끊겨 도착하지 않음 |

`keepalive` PUT은 180회 모두 도착했고, 서버가 기다린 시간은 최대 2.4ms였습니다. 일반 PUT은 WebKit에서 새로고침과 겹치면 끊깁니다.

점검 3의 서버는 MSW worker가 없는 Node 서버였습니다. 실제 앱에서는 페이지의 요청이 MSW worker를 거치므로, 점검 4에서 다시 쟀습니다.

**점검 4: MSW worker가 페이지를 제어할 때, 새로고침 직전에 보낸 요청이 서버에 닿는가**

예제 앱에서 같은 task 안에 요청을 보내고 바로 `location.reload()`를 부르는 것을 10회씩 반복했습니다. "새로고침 응답 전"은 새로고침 문서 응답이 왔을 때 서버가 그 요청을 받아 둔 횟수입니다. MSW 2.12.10의 worker는 `accept: msw/passthrough` 표시가 있는 요청도 페이지에 물어본 뒤 내보냅니다.

| 브라우저 | `keepalive` fetch (`msw/passthrough` 표시) | `sendBeacon`                            |
| -------- | ------------------------------------------ | --------------------------------------- |
| Chromium | 새로고침 응답 전 10/10, 결국 도착 10/10    | 새로고침 응답 전 10/10, 결국 도착 10/10 |
| Firefox  | 새로고침 응답 전 0/10, 결국 도착 0/10      | 새로고침 응답 전 10/10, 결국 도착 10/10 |
| WebKit   | 새로고침 응답 전 10/10, 결국 도착 10/10    | 새로고침 응답 전 10/10, 결국 도착 10/10 |

Firefox에서 `keepalive` fetch를 보내고 50ms 뒤에 새로고침하면 10/10으로 반영됐습니다. worker가 페이지에 묻는 사이 페이지가 떠나 답하지 못하는 것으로 추정합니다. 그래서 상태는 beacon으로 보냅니다(결정 2).

**점검 5: 구현한 라이브러리로 예제 앱에서 확인**

세 브라우저(Chromium, Firefox, WebKit)에서 같은 결과였습니다.

| 확인한 것                                                                           | 결과                                                          |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 한 브라우저 컨텍스트의 탭 A(handler `Error`), B(`Success`)가 각자 새로고침          | A는 `Error`, B는 `Success`로 렌더                             |
| 쿠키가 B를 가리킬 때 A를 새로고침                                                   | B의 상태로 렌더 (포커스 없이 새로고침하면 생기는 알려진 경우) |
| A 창에 `focus` 이벤트를 보낸 뒤 A를 새로고침                                        | A의 상태로 렌더                                               |
| 쿠키가 A를 가리킬 때 B에서 `router.refresh()`                                       | 서버가 `x-mogu-tab`으로 B를 받고 B의 상태로 렌더              |
| 패널에서 handler 스위치를 누르고 곧바로 브라우저가 새로고침 (`page.reload()`), 40회 | 40/40                                                         |
| 같은 task 안에서 스위치를 누르고 `location.reload()`, 40회                          | Firefox·WebKit 40/40, Chromium 10/40                          |
| 서버 재시작 직후 새로고침 / 탭을 다시 보이게 한 뒤 새로고침                         | 기본 상태 / 탭의 상태                                         |

- headless 브라우저라 `focus`와 `visibilitychange`는 이벤트를 직접 보내 흉내 냈습니다.
- Chromium에서 같은 task 안의 beacon은 서버 기록상 도착하지 않았고, 렌더는 300ms를 기다린 뒤 이전 사본으로 그려졌습니다. 사람이 누르는 새로고침은 스위치를 누른 task와 다른 task에서 시작하므로 해당하지 않습니다. 라이브러리 안에는 상태를 바꾸고 바로 새로고침하는 코드가 없습니다.

**점검 6: PR 50 리뷰(2026-12-23)에서 나온 항목**

조건은 점검 4·5와 같고 포트만 3111입니다. 예제 앱에 검증용 페이지와 `proxy.ts`(`/verify-rd/from` → `/verify-rd/to` 307)를 더해 시험했고 커밋하지 않았습니다.

| 확인한 것                                                                                 | 고치기 전 (`13b0966`)                            | 고친 뒤                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------- |
| 탭 session 페이지에서 `Link`로 이동, 서버가 그 요청을 307로 돌림. 이동 뒤의 주소          | Chromium·WebKit 5/5 원래 주소(`/verify-rd/from`) | Chromium·WebKit 10/10 `/verify-rd/to` |
| 같은 이동을 에이전트 session 페이지(탭 ID 헤더 handler 없음)에서                          | Chromium·WebKit 5/5 `/verify-rd/to`              | 10/10 `/verify-rd/to`                 |
| 서버에서 탭 사본을 지운 뒤 창에 `focus` 이벤트                                            | (재지 않음)                                      | 세 브라우저 모두 사본 복구            |
| 사본을 지운 뒤 5초 안의 RSC 요청 / 5.2초 뒤의 RSC 요청                                    | (재지 않음)                                      | 세 브라우저 모두 복구 안 됨 / 복구    |
| 서버가 모르는 탭으로 mock 대상 url을 순서대로 3번 fetch (단위 테스트 환경, 브라우저 없음) | 917ms                                            | 첫 요청만 대기 (단위 테스트로 고정)   |

- 화면은 `/verify-rd/to`인데 주소가 남던 원인: worker가 만들어 주는 응답은 `redirected`가 항상 `false`이고, Next의 라우터는 이 값이 참일 때만 주소를 응답의 주소로 바꿉니다(Next 16.3.5 `fetch-server-response.js`).
- worker가 307 응답을 돌려주고 브라우저가 따라가게 하는 방법도 시험했습니다. Chromium은 5/5 고쳐졌지만 WebKit은 따라간 뒤에도 `redirected`가 `false`여서 5/5 그대로였습니다. 그래서 redirect된 GET은 답하지 않고 원래 요청을 worker가 직접 보내게 했습니다(결정 3).
- Firefox는 서버가 redirect하는 RSC 요청이 탭 ID 헤더 handler가 없는 에이전트 session 페이지에서도 실패했습니다(`A ServiceWorker intercepted the request and encountered an unexpected error`, `mockServiceWorker.js`). 이 문서의 변경과 무관하고, `main`에서 같은지는 확인하지 않았습니다.

**점검 7: 세 번째 리뷰(2026-12-23)에서 나온 항목**

조건은 점검 6과 같고 포트는 3999, backend는 로컬 `127.0.0.1:4599`입니다. WebKit 26.0은 playwright-core 1.57.0, 나머지는 점검 4와 같은 빌드입니다. 검증용 페이지(`/verify-rd`에서 1.8초 뒤에 채워지는 `Suspense` 경계가 있는 페이지로 이동)는 커밋하지 않았습니다.

| 확인한 것                                                                             | 고치기 전 (`7639a70`)                            | 고친 뒤                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| 탭 session 페이지에서 스트리밍되는 페이지로 이동, 첫 화면이 보일 때까지 (WebKit 26.0) | 1,854 · 1,863 · 1,869ms (fallback이 보이지 않음) | 76 · 71 · 64ms                                                 |
| 같은 이동을 에이전트 session 페이지에서 (WebKit 26.0)                                 | 70 · 61 · 70ms                                   | 81 · 67 · 68ms                                                 |
| 같은 이동, 탭 session (Chromium 161 / WebKit 27.2)                                    | (점검하지 않음)                                  | 72 · 40 · 74ms / 73 · 73 · 68ms                                |
| 패널을 3번 바꾼 뒤 페이지가 `sessionStorage.clear()`를 부르고 한 번 더 바꿈           | 탭이 보낸 revision `0, 1, 2, 3, 1` (단위 테스트) | 네 브라우저 모두 서버 사본 revision 4, 패널과 같은 상태로 렌더 |
| 뒤에 있는 탭의 `router.refresh()` (WebKit 26.0)                                       | (점검하지 않음)                                  | 쿠키로 처리되어 마지막으로 본 탭의 상태                        |

- 버퍼링의 원인: msw는 handler가 돌려준 응답을 worker로 넘길 때 `ReadableStream`을 넘길 수 있으면 stream으로, 없으면 본문을 끝까지 읽은 뒤 넘깁니다(msw 2.12.10 `createRequestListener`). WebKit 26.0은 stream을 넘기지 못합니다. 별도 리뷰가 같은 분기를 Chromium 143, Firefox 144에서도 재어 그 둘은 넘길 수 있음을 확인했습니다.
- revision이 되돌아간 원인: 탭 ID는 문서의 메모리에도 있지만 revision은 `sessionStorage`에만 있었습니다. 저장소가 지워지면 같은 ID로 0부터 다시 세고, 서버는 사본보다 작은 revision을 버립니다.
- 리뷰가 지운 줄 여섯 곳(렌더 문맥 벗어나기, Swagger 읽기 제한 시간, 동기 `predicate`, 통과 handler, 재전송 제한 시간, 기다린 기록 지우기)은 지워도 테스트가 통과했습니다. 각각을 잡는 테스트를 더했고, 그 줄을 지우면 해당 테스트가 실패하는 것을 확인했습니다.

**점검 8: 케이스 전수 실행(2026-12-23)에서 나온 항목**

`d0c33f1`을 기준으로 저장소·제어 API, 인터셉터, 브라우저 쪽을 따로 나눠 예상 케이스를 모두 실행했습니다. 아래는 그중 탭 session과 브라우저 쪽 항목입니다. 조건은 두 가지입니다.

- 브라우저 fixture: 라이브러리 소스를 esbuild로 묶은 페이지에 실제 MSW worker와 실제 `mountMockServer`를 붙인 로컬 서버. Chromium 161, Firefox 162, WebKit 27.2, WebKit 26.0. 케이스와 결과는 `agent-artifacts/workstreams/2026-12-21-pr50-review/verify/2026-12-23/round5/browser-sweep/`에 있습니다(커밋하지 않음).
- 예제 앱: Next.js 16.3.5 `next start`(포트 3999)와 `next dev`(포트 3998), backend는 로컬 `127.0.0.1:4599`.

| 확인한 것                                                                               | 고치기 전 (`d0c33f1`)                                                      | 고친 뒤                                                          |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 탭 session 페이지에서 서버가 204·304로 답한 `RSC: 1` 요청                               | Chromium·Firefox·WebKit 27.2에서 `TypeError` (WebKit 26.0은 통과)          | 네 브라우저 모두 204·304 그대로                                  |
| 같은 페이지에서 `redirect: 'manual'`을 준 `RSC: 1` 요청                                 | Chromium·Firefox·WebKit 27.2에서 `TypeError`                               | 네 브라우저 모두 헤더 없는 요청과 같은 `opaqueredirect`          |
| 에이전트 session 안의 잠긴 패널에서 variant select와 method 필터 select를 마우스로 누름 | 네 브라우저 모두 목록이 열리고 store가 바뀜                                | 네 브라우저 모두 열리지 않음                                     |
| 지워진 session의 `mogu_session` 쿠키를 가진 채 페이지를 로드하고 mock 대상 url을 fetch  | 네 브라우저 모두 실제 backend의 200, 탭 session 시작                       | 네 브라우저 모두 `404 unknown_session`                           |
| `Host`를 바꾸고 `X-Forwarded-Host`를 주지 않는 프록시 뒤의 페이지 (fixture가 흉내 냄)   | `whoami` 200, 상태 POST 2건 403, `mocking_gui_sync` 없음, 경고 0건         | `whoami` POST 403 → GET 200, 경고 1건, `mocking_gui_sync`로 동작 |
| `endpoint: 'mogu'`인 페이지를 `/shop/items/1`에서 로드                                  | `whoami`가 `/shop/items/mogu/__mogu/whoami`로 나가 404, 쿠키 동기화로 동작 | `/mogu/__mogu/whoami`, 탭 session                                |
| 저장소의 revision이 16자리 이상 (단위 테스트)                                           | 서버가 읽지 못하는 `mogu_tab` 쿠키                                         | 0부터 다시 셈                                                    |
| 탭 session 중에 `endpoint`를 뺀 config로 다시 렌더 (단위 테스트)                        | 다음 변경까지 `mocking_gui_sync` 없음                                      | 그 자리에서 다시 씀                                              |
| `next dev`에서 서버 쪽 파일을 고친 뒤 session 쿠키로 서버 렌더                          | 실제 backend 응답                                                          | mock 응답, `handlers.ts`를 고치면 고친 응답                      |

- 204·304가 깨진 원인: 페이지가 자기 worker를 거쳐 받은 204 응답에는 빈 stream이 달려 있고, msw는 그 stream을 worker로 넘기며, worker의 `new Response(stream, { status: 204 })`가 던집니다. 본문을 가질 수 없는 상태(204, 205, 304)는 본문 없이 다시 만들어 돌려줍니다.
- select가 열린 원인: Radix Select는 `pointerdown`에서 열리고, 브라우저는 `fieldset`이 비활성화한 버튼에도 `pointerdown`을 보내며, 목록은 `fieldset` 밖에 그려집니다. 잠금 여부를 context로 내려 select 자체를 비활성화했습니다.
- 지워진 session: `whoami`가 `known: false`로 답한 id를 페이지가 "session 없음"으로 읽었습니다. 서버 렌더는 같은 쿠키에 `unknown_session`으로 답하므로(ADR-0017 Open Question 6) 페이지도 그 id를 유지해 같은 답을 받게 했습니다.
- 프록시: same-origin GET에는 `Origin`이 없어 통과하고, 상태를 올리는 POST에만 `Origin`이 실려 거절됩니다. 페이지는 GET 하나로 탭 session을 켜고 `mocking_gui_sync`를 지운 뒤였습니다. `whoami`를 POST로 물어 같은 origin 규칙을 미리 받게 했습니다. 실제 nginx와 Next 조합으로는 돌리지 않았습니다.
- `next dev`: Next.js 16.3.5는 서버 쪽 hot reload마다 처음 본 `fetch`를 `globalThis.fetch`에 다시 넣어(`resetFetch`) MSW의 patch를 지웁니다. ADR-0017 Consequences에 적었습니다.
- 고친 뒤 fixture 전체: 모드 선택·전송·헤더 handler 69건과 에이전트 session·패널 잠금 44건을 네 브라우저에서, 큰 상태·프록시·iframe 7건을 세 브라우저에서 실행했습니다. 통과하지 않은 것은 두 가지입니다.
  - Firefox의 redirect 2건(redirect된 `RSC: 1` GET, 303으로 끝나는 `Next-Action` POST)이 60초 안에 끝나지 않았습니다. `endpoint` 옵션이 없는 페이지에서도 같아(Playwright Firefox 144, 162) 이 문서의 변경과 무관합니다. 점검 6의 Firefox 항목과 같은 현상으로 보이며 `main`에서는 확인하지 않았습니다.
  - 같은 프록시 뒤의 에이전트 session 페이지는 mock 대상 요청이 `403 cross_origin`으로 보입니다. origin 규칙(ADR-0017 결정 7)대로이고, 조용히 패널 상태로 답하는 것보다 드러나는 쪽을 두었습니다.
- 예제 앱 시나리오 8종(행 토글, 일괄 제어, Swagger handler, server action, 복제 탭, session 붙이기·떼기, 새로고침 이동, variant와 delay)은 `next start`와 `next dev` 각각 세 브라우저에서 24/24였습니다.
- 이 수정분을 독립 리뷰 두 건(서버 쪽, 브라우저 쪽)이 다시 봤고, 브라우저 쪽에서 나온 것을 같은 날 고쳤습니다.
  - 서버가 모르는 session id로 잠긴 패널이 "그 session이 답한다"고 안내했습니다. 패널이 서버가 모르는 session임과 빠져나가는 방법(쿠키나 헤더를 지우고 새로고침)을 안내하게 했습니다.
  - `whoami`의 POST가 403이면 본문을 보지 않고 프록시 탓으로 경고했고, POST와 GET이 제한 시간을 따로 가져 로딩 화면이 최대 6초였습니다. `cross_origin`일 때만 프록시를 말하고, 두 요청이 제한 시간 3초 하나를 나눠 쓰게 했습니다.
  - `endpoint`가 다른 값으로 바뀌면 새 `whoami`가 답할 때까지 `mogu_tab`도 `mocking_gui_sync`도 없었습니다. 탭 session에서 빠지는 순간 `mocking_gui_sync`를 쓰게 했습니다.
  - 잠금이 켜지는 순간 열려 있던 select 목록은 계속 선택됐습니다. 잠금이 바뀌면 select를 닫힌 상태로 다시 만들게 했습니다.
- 실행하지 않은 것: 화면이 있는 브라우저에서의 실제 창 포커스·탭 숨김·bfcache 복원, `ReadableStream` 요청 본문, 실제 nginx 뒤의 Next.

---

## 결정

### 원칙: 상태의 원본은 그 상태를 바꾸는 쪽에 둔다

| session 종류                | 상태를 바꾸는 쪽      | 원본                  | 사본                                        |
| --------------------------- | --------------------- | --------------------- | ------------------------------------------- |
| 에이전트 session (ADR-0017) | 에이전트가 제어 API로 | 서버 저장소           | 없음. 브라우저는 요청마다 `decide`로 묻는다 |
| 탭 session (이 문서)        | 사람이 패널로         | 탭의 `sessionStorage` | 서버 저장소                                 |

ADR-0017은 "session 상태를 브라우저 store에 복사"하는 방법을 기각했습니다. 에이전트가 서버에서 바꾼 상태를 브라우저까지 내려보내야 했고, 그래서 다음 동작 전에 버전을 맞추는 단계가 필요했기 때문입니다. 탭 session은 반대 방향입니다. 바꾸는 쪽이 탭이므로 복사가 탭에서 서버로 한 방향으로만 흐릅니다. 서버는 읽기 전에 자기 사본이 최신인지만 확인하면 됩니다(결정 5).

원본이 탭에 있으면 브라우저 요청은 지금처럼 탭이 자기 handler로 답하므로, 요청마다 서버를 오가지 않습니다. 서버를 재시작해 사본이 사라져도 탭이 다시 올리면 복구됩니다.

### 동작 흐름

```mermaid
sequenceDiagram
  participant P as 탭 A (패널·worker)
  participant S as 앱 서버 (session 저장소)
  participant R as 서버 렌더 (installMockingServer)

  Note over P: 탭 A가 포커스를 받음 → 쿠키 mogu_tab=<탭 ID>.6
  Note over P: 패널에서 handler 변경 → revision 7
  P->>P: 쿠키 mogu_tab=<탭 ID>.7
  P->>S: POST /mogu/__mogu/tabs/<탭 ID> {revision: 7, configs} (sendBeacon)
  Note over P: 사용자가 F5
  P->>R: GET /page (Cookie: mogu_tab=<탭 ID>.7)
  R->>S: 탭 session의 revision이 7 이상인가? (아니면 최대 300ms 대기)
  S-->>R: 탭 A의 configs 사본
  Note over R: configs로 탭의 worker와 같은 handler를 만들어 backend 요청에 답함
  R-->>P: 탭 A의 상태로 렌더한 HTML
  Note over P: 이후 RSC 요청·server action에는 worker가 x-mogu-tab 헤더를 붙임
```

### 세부 결정

**1. 적용 범위**

- 페이지가 `experimental.session.endpoint`를 설정하고, 서버가 `installMockingServer({ sessions })`로 같은 저장소를 쓰는 앱에만 적용합니다.
- 그 밖의 앱은 지금과 같습니다. 서버 렌더가 없는 앱은 브라우저만 쓰고, `endpoint`가 없는 서버 렌더 앱은 쿠키 동기화(ADR-0001·0008)를 그대로 씁니다.
- 페이지가 에이전트 session 안에 있으면 탭 session은 쓰지 않습니다. 에이전트 session이 우선합니다(결정 4).

**2. 탭 session 만들기와 갱신**

- 경로는 `POST <endpoint>/__mogu/tabs/<탭 ID>`, 본문은 `{ revision, configs }`입니다. `sendBeacon`은 POST만 보낼 수 있어 POST로 받습니다.
  - 없으면 만들고, 있으면 `configs`를 통째로 바꿉니다.
  - 서버가 모르는 handler key도 그대로 둡니다. 탭에는 Swagger handler나 예전 빌드의 handler 설정이 있을 수 있고, 사본은 탭과 같기만 하면 됩니다. 값의 형식이 틀리면 400으로 거절합니다.
  - 쓸 수 없는 `delay`(음수, 숫자가 아닌 값)는 거절하지 않고 그 필드만 버립니다. 패널의 delay 입력은 `-5`를 받아들이고 `Infinity`는 JSON에서 `null`이 됩니다. 탭의 worker도 그런 delay는 기다리지 않습니다. 전체를 거절하면 beacon이라 탭이 알 수 없고, 사본이 예전 revision에 멈춥니다.
  - 탭 ID는 ADR-0015의 UUID v4입니다. 에이전트 session ID(12자리 16진수)와 형식이 달라서 섞이지 않습니다.
- `configs`는 탭 store의 `handlerConfigs`와 같은 타입(`Record<string, StoredHandlerVariants>`)입니다. 지금 session의 `configs`가 이미 이 타입입니다.
- `revision`은 탭이 `sessionStorage`에 두는 정수입니다. `handlerConfigs`가 바뀔 때마다 1씩 올립니다. 서버는 가진 사본보다 작은 revision의 요청은 무시합니다. 늦게 도착한 옛 요청이 새 상태를 덮지 않게 하려는 것입니다.
- 탭은 `handlerConfigs`가 바뀔 때, 페이지를 처음 불러올 때, 창이 포커스를 받을 때, 탭이 다시 보일 때, bfcache에서 돌아올 때, 탭 ID가 다시 발급될 때 상태를 보냅니다.
- 서버는 사본이 사라진 사실(재시작, 만료)을 탭에 알리지 않습니다. 그래서 worker가 Next 요청에 헤더를 붙이기 전에, 마지막 전송이 5초보다 오래됐으면 상태를 먼저 다시 보내고 응답(최대 1초)을 기다린 뒤 요청을 보냅니다. 새로고침이 아니라서 beacon이 아닌 `fetch`를 기다립니다. 5초와 1초는 측정값이 아닙니다. 페이지 안에서만 이동하는 탭이 기본 상태로 렌더되는 시간을 줄이는 값이고, 대가는 간격마다 같은 origin 요청 한 번입니다.
- 상태는 `navigator.sendBeacon`으로 보냅니다.
  - 점검 3에서 일반 요청은 WebKit에서 새로고침과 겹치면 끊겼습니다.
  - 점검 4에서 MSW worker를 거친 `keepalive` fetch는 Firefox에서 새로고침과 겹치면 모두 사라졌고, beacon은 세 브라우저 모두 새로고침 응답 전에 도착했습니다.
  - beacon이 거절되면(진행 중인 beacon 본문 합계 64KiB 초과, `sendBeacon` 없음) `msw/passthrough` 표시를 단 `fetch`로 보냅니다. 이 요청은 바로 뒤 새로고침에 끊길 수 있습니다.
- 탭 복제처럼 `sessionStorage`가 복사되는 경우에는 ADR-0015가 탭 ID를 새로 발급합니다. 새 탭은 새 ID로 자기 session을 만듭니다.

**3. 요청에 탭 ID 싣기**

- **새로고침, 주소 입력 같은 문서 요청: 미리 써 둔 쿠키**
  - 탭은 `mogu_tab=<탭 ID>.<revision>; path=/` 쿠키를 아래 시점마다 씁니다.
    - 페이지가 뜰 때
    - 창이 포커스를 받을 때(`focus`)
    - 탭이 다시 보일 때(`visibilitychange`)
    - 상태를 바꿀 때
  - 그래서 사용자가 새로고침하는 순간에는 쿠키가 이미 "지금 사용자가 보고 있는 탭"의 값입니다. 창을 나란히 띄운 경우에도, F5를 누르거나 새로고침 버튼을 누르려면 먼저 그 창을 클릭해 포커스가 옮겨 갑니다.
  - 예외로, 비활성 창의 새로고침 버튼을 바로 누르면 창이 포커스를 받는 것과 새로고침이 거의 동시에 일어납니다. 이때는 점검 1의 `beforeunload`처럼 쿠키 쓰기와 새로고침 요청이 경쟁할 수 있습니다. 확인이 필요합니다.
  - 점검 1에서 미리 써 둔 쿠키는 네 환경 모두 20/20으로 실렸습니다. `beforeunload`에서 쓰는 방식은 Chromium에서 1/20, 15/20이어서 쓰지 않습니다.
  - 쿠키 수명은 브라우저 세션(별도 `max-age` 없음)이고, 페이지가 뜰 때 지우지 않습니다. 계속 "마지막으로 사용자가 본 탭"을 가리켜야 하기 때문입니다.
- **페이지 JS가 보내는 앱 서버 요청** (Next의 RSC 요청, server action, `router.refresh()`)
  - worker가 같은 origin 요청 가운데 `RSC: 1` 또는 `Next-Action` 헤더가 있는 것에 `x-mogu-tab: <탭 ID>.<revision>` 헤더를 붙여 다시 보냅니다.
  - 점검 2에서 세 브라우저 모두 동작했습니다. 이 헤더 덕분에 뒤에 있는 탭의 요청도 그 탭의 ID로 처리됩니다.
  - 이 handler는 Next 요청에만 맞습니다. 모든 요청에 맞는 handler는 응답을 내지 않아도 MSW가 "처리됨"으로 보아, 앱의 `onUnhandledRequest`가 한 번도 불리지 않습니다. `http.all`에 판정 함수를 넘기는 방법은 msw 2.11부터라, peer 범위(`^2.8.0`)에 맞춰 `HttpHandler`를 상속해 `predicate`를 바꿨습니다(2.8.0, 2.10.5, 2.11.0, 2.12.10에서 실행 확인).
  - 페이지가 mock 서버로 보내는 자기 요청(`<endpoint>/__mogu/*`)은 통과시키는 handler를 따로 둡니다. beacon에는 `msw/passthrough` 표시를 붙일 수 없어, 없으면 worker가 매번 unhandled로 알리고 `onUnhandledRequest: 'error'`인 앱에서는 상태가 서버에 닿지 않습니다. `whoami`는 handler가 설치되기 전에 나가므로 `bypass`로 표시합니다.
  - 서버가 redirect한 GET(미들웨어 redirect)은 다시 보낸 응답으로 답하지 않고, 원래 요청을 worker가 직접 보내게 둡니다. 이 요청에는 헤더가 없어 쿠키로 처리됩니다(점검 6).
  - 응답 stream을 worker로 넘기지 못하는 브라우저(WebKit 26.0)에서는 요청을 다시 보내지 않습니다. msw가 그 응답을 끝까지 읽은 뒤에야 페이지에 주므로 스트리밍되는 페이지가 한꺼번에 나타나기 때문입니다. 판정은 msw와 같은 방법(`MessageChannel`로 `ReadableStream`을 넘겨 봄)으로 하고, 이 요청도 쿠키로 처리됩니다. 재전송(5초)은 그대로 먼저 합니다(점검 7).
  - 탭의 revision은 `sessionStorage`와 문서의 메모리 양쪽에 두고 큰 쪽을 씁니다. 페이지가 저장소를 지워도 같은 탭 ID로 revision이 되돌아가지 않고, 다음에 읽을 때 저장소에 다시 써서 변경 없이 새로고침해도 이어집니다(점검 7).
  - 탭 session은 worker에 handler를 설치한 뒤에 시작합니다. 첫 beacon이 통과 handler보다 먼저 나가지 않게 하기 위해서입니다.
  - worker가 아직 페이지를 제어하지 않는 순간의 요청은 헤더 없이 쿠키로 처리됩니다.
  - Next 밖의 프레임워크는 이 헤더 규칙이 맞지 않으므로 쿠키만 씁니다(ADR-0017 Open Question 5).
- **브라우저에서 backend로 가는 요청**: 지금처럼 탭 handler가 직접 답하므로 탭 ID가 필요 없습니다.

**4. 서버의 판정 순서**

`contextFromHeaders`가 `x-mogu-tab` 헤더와 `mogu_tab` 쿠키도 읽어 `context.tab`(`{ id, revision }`)을 채웁니다. 헤더가 쿠키보다 우선합니다. 인터셉터는 아래 순서로 판정합니다.

| 순서 | 요청에 실린 것                                         | 응답                                                   |
| ---- | ------------------------------------------------------ | ------------------------------------------------------ |
| 1    | 에이전트 session ID (`x-mogu-session`, `mogu_session`) | 그 session의 `decide` (ADR-0017, 변경 없음)            |
| 2    | 탭 ID (`x-mogu-tab`, `mogu_tab`)                       | 그 탭 session의 `configs`로 만든 handler의 응답        |
| 3    | `mocking_gui_sync` 쿠키                                | 쿠키로 복원한 상태 (`endpoint`를 설정하지 않은 페이지) |
| 4    | 아무것도 없음                                          | handler 기본 상태                                      |

탭 session은 `decide`를 거치지 않고, 서버가 사본의 `configs`로 탭의 worker와 같은 함수(`convertToMswHandler`)로 handler를 만들어 답합니다. 탭의 worker가 같은 상태로 만드는 응답과 같아야 하기 때문입니다. `decide`는 Swagger handler에 답하지 않고(`swagger_unsupported`), 탭 session에는 pick과 기록이 필요 없습니다. 같은 사본으로 만든 handler는 사본이 바뀔 때까지 재사용합니다.

경로만 적은 handler url(`/api/users`)은 2번과 3번에서도 1번과 같이 backend 요청의 origin 기준으로 판정합니다. MSW는 Node에서 경로만 있는 url을 스스로 절대 주소로 바꾸지 못하므로 기준 주소를 넘깁니다. 넘기지 않던 `13b0966`에서는 같은 handler를 에이전트 session만 답했습니다(400, 탭과 쿠키는 실제 backend의 200).

모르는 탭 ID는 404가 아니라 4번(기본 상태)으로 처리합니다. 모르는 에이전트 session은 테스트가 잘못 설정된 것이라 404로 알리는 것이 맞습니다. 반면 탭 session이 없는 것은 서버 재시작이나 만료 뒤에 생기는 정상적인 상황이고, 탭이 곧 다시 올립니다.

**5. revision 맞추기**

- 요청의 revision이 서버 사본보다 크면, 탭이 보낸 상태가 아직 도착하지 않은 것입니다. 바꾼 직후 바로 새로고침한 경우가 그렇습니다.
- 인터셉터는 사본이 그 revision에 이를 때까지 최대 300ms 기다립니다. 한 번 기다려서 오지 않은 탭과 revision은 기억해 두고, 같은 렌더의 다음 backend 요청부터는 기다리지 않습니다. 탭이 상태를 보내면 기억을 지웁니다.
  - 점검 3에서 늦게 도착한 요청을 기다린 시간은 최대 2.4ms였습니다.
  - 이 상한은 요청이 아예 오지 않을 때만 다 쓰입니다. 점검 4·5에서 그런 경우는 Chromium에서 같은 task 안에 바꾸고 `location.reload()`를 부를 때뿐이었습니다.
  - 개발 서버가 컴파일 중일 때의 지연은 재지 않았으므로, 관측값보다 여유를 크게 둡니다.
- 시간이 지나도 오지 않으면 가진 사본으로 렌더하고, 프로세스당 한 번 경고를 남깁니다.

**6. 정리**

- 서버는 탭이 닫혔는지 알 수 없습니다. 그래서 30분 동안 쓰거나 읽지 않은 탭 session은 지웁니다.
- 지워진 뒤에도 탭은 다음 로드나 탭 복귀 때 다시 올립니다.
- 30분으로 정한 이유: 짧으면 자리를 비웠다 돌아온 뒤 첫 렌더가 기본 상태가 되고, 길면 닫힌 탭의 session이 메모리에 오래 남습니다. 탭 session 하나는 `configs` 하나 크기라 30분을 남겨도 부담이 작습니다. 크기는 재지 않았습니다.

**7. 패널**

- 탭 session 안에서 패널은 지금처럼 편집할 수 있습니다. 원본이 탭이기 때문입니다.
- 에이전트 session 안의 잠금(ADR-0017 결정 8)은 그대로입니다.
- 제어 API의 session 목록에는 탭 session이 `kind: 'tab'`과 `revision`으로 나옵니다. 탭 session은 읽고 지울 수만 있고, pick이나 시나리오로 바꾸려 하면 `409 tab_session`입니다. 에이전트가 탭의 상태에서 시작하려면 `{ from: '<탭 ID>' }`로 session을 만듭니다.

**8. 쿠키 동기화**

- `endpoint`를 설정한 페이지는 `mocking_gui_sync`를 쓰지 않고, 남아 있으면 지웁니다. 판정 경로를 하나로 줄이기 위해서입니다.
- 반대로 탭 session 없이 자기 패널 상태로 동작하는 페이지(`endpoint` 없음, mock 서버가 `whoami`에 답하지 않거나 페이지의 origin을 거절함)는 남아 있는 `mogu_tab`을 지웁니다. 열려 있는 동안 탭 session에서 빠진 페이지는 `mocking_gui_sync`를 그 자리에서 다시 씁니다(점검 8). 서버가 `mogu_tab`을 `mocking_gui_sync`보다 먼저 읽으므로, 남겨 두면 아무도 갱신하지 않는 사본으로 계속 렌더됩니다.
- `endpoint`를 설정하지 않은 페이지도 같은 "미리 써 두기" 원칙으로 고칩니다. 지금은 `visibilitychange`에서만 다시 쓰는데, 창이 포커스를 받을 때(`focus`)도 다시 쓰게 합니다. 이 수정은 이 ADR과 별개로 먼저 넣습니다.

---

## 검토한 대안

| 대안                                                                             | 채택하지 않은 이유                                                                                                                                                |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 서버 저장소를 원본으로 (ADR-0017 결정 4를 패널까지 확장)                         | 패널 사용자의 브라우저 요청마다 앱 서버를 한 번씩 오갑니다. 서버를 재시작하면 탭에 상태가 남아 있지 않아 복구할 수 없습니다                                       |
| 문서 요청용 쿠키를 `beforeunload`에서 한 번만 쓰고, 페이지가 뜰 때 지우기 (초안) | 점검 1에서 Chromium의 브라우저가 시작한 새로고침에 1/20, 15/20만 실렸습니다                                                                                       |
| URL에 탭 ID 넣기                                                                 | 앱의 모든 링크와 주소를 바꿔야 해서 라이브러리가 할 일이 아닙니다                                                                                                 |
| service worker가 문서 요청에 탭 ID 헤더 붙이기                                   | worker는 `sessionStorage`를 읽지 못하고, 새로고침마다 탭의 client ID가 바뀝니다. 새로고침 전 탭을 알려 주는 표준 API를 찾지 못했습니다                            |
| 쿠키 동기화만 유지하고 `focus` 다시 쓰기만 추가                                  | 창을 나란히 띄운 경우는 고쳐지지만, 크기 제한과 두 갈래 판정, 뒤에 있는 탭의 요청 문제가 남습니다. `endpoint`를 쓰지 않는 앱을 위한 수정으로는 채택합니다(결정 8) |

---

## 결과

- **좋아지는 점**
  - 한 브라우저의 탭들이 각자 자기 상태로 서버 렌더를 받습니다. 창을 나란히 띄운 경우와 뒤에 있는 탭의 페이지 안 요청도 포함합니다.
  - 패널 상태 크기가 서버 렌더 반영을 제한하지 않습니다. 쿠키에는 탭 ID와 revision만 실립니다.
  - `endpoint`를 설정한 앱에서는 서버 판정이 session 한 갈래가 됩니다.
  - 서버를 재시작해도 탭이 다시 올리면 상태가 복구됩니다.
- **나빠지는 점**
  - 패널을 바꿀 때마다 같은 origin 요청이 한 번 나갑니다.
  - beacon은 진행 중인 본문 합계가 64KiB로 제한됩니다. 패널 상태가 이보다 크면 일반 `fetch`로 보내고, 바꾼 직후 새로고침할 때 끊길 수 있습니다(점검 3·4).
  - 앱 코드가 같은 task 안에서 상태를 바꾸고 `location.reload()`를 부르면, Chromium에서는 이전 상태로 렌더될 수 있습니다(점검 5, 40회 중 30회). 사람이 시작하는 새로고침은 해당하지 않습니다.
  - 탭 session은 한 서버 프로세스의 메모리에 있습니다. 프로세스가 여러 개인 배포에서는 쓸 수 없고, 그런 앱은 `endpoint`를 설정하지 않고 쿠키 동기화를 씁니다.
  - 서버 재시작이나 만료 직후의 첫 렌더는 기본 상태입니다. 새로고침 없이 페이지 안에서만 이동하면, 마지막 전송에서 5초가 지난 첫 Next 요청부터 탭의 상태로 돌아옵니다.
  - 서버가 redirect한 페이지 이동은 쿠키로 처리되므로, 뒤에 있는 탭에서는 그 렌더 한 번이 마지막으로 본 탭의 상태로 그려집니다.
  - 응답 stream을 worker로 넘기지 못하는 브라우저(WebKit 26.0)에서는 페이지 안 요청이 모두 쿠키로 처리되어, 뒤에 있는 탭의 요청은 마지막으로 본 탭의 상태로 그려집니다. 실제 Safari의 어느 버전부터 넘길 수 있는지는 확인하지 않았습니다.
  - 탭 session을 쓰는 동안 앱의 Next 요청이 MSW 콘솔에 handler가 답한 요청으로 찍힙니다(worker가 헤더를 붙여 다시 보내기 때문). `quiet: true`로 끕니다.
  - 같은 앱에서 한 탭만 `whoami`가 3초를 넘겨 쿠키 동기화로 돌고 다른 탭은 탭 session을 쓰면, 탭 session 쪽이 포커스 때 `mogu_tab`을 다시 써서 쿠키 쪽 탭의 새로고침이 그 탭의 사본으로 그려집니다. 코드만 읽어 확인했고 실행하지 않았습니다.
  - `respond`만 정의한 handler는 에이전트 session에서만 답합니다. 탭 session과 쿠키 경로는 탭의 worker와 같은 함수(`responseVariants`, `responseVariantsFn`)를 쓰므로 그런 handler를 실제 backend로 통과시킵니다(`13b0966`에도 있던 동작).
  - 쿠키는 같은 host의 모든 포트가 같이 씁니다. `localhost`의 다른 포트에서 이 라이브러리를 쓰는 앱이 있으면 `mogu_tab`과 `mocking_gui_sync`를 서로 지우거나 덮을 수 있고, 각 앱은 다음 로드·포커스·탭 표시·변경 때 자기 쿠키를 다시 씁니다.
  - 새 탭의 첫 문서 요청에는 마지막으로 사용자가 본 탭의 ID가 실립니다. 새 탭은 아직 자기 ID가 없기 때문입니다. 그래서 첫 화면만 그 탭의 상태로 그려지고, 이후 요청부터는 새 탭의 ID가 쓰입니다. 지금 쿠키 동기화에서도 같은 일이 생깁니다.
  - 브라우저 세션 복원과 닫은 탭 다시 열기도 첫 문서 요청에 마지막 탭의 ID가 실립니다.

---

## 작업 단위

**0. 쿠키 동기화에 `focus` 다시 쓰기 (별도 수정, 먼저)**

- 상태: `fix/sync-cookie-on-focus` 브랜치에 커밋, PR 전입니다.
- 동작: 창을 나란히 띄우고 다른 창을 클릭하면, 그 창의 상태로 `mocking_gui_sync`가 다시 쓰입니다.
- 남는 것: 화면이 있는 브라우저에서 창 포커스를 손으로 확인하는 일입니다.

**1. 저장소: 탭 session (구현)**

- 위치: `api/standalone/session.ts`(`putTab`, `readTab`, 만료), `control.ts`(`POST /__mogu/tabs/:id`, 목록의 `kind`), `server.ts`(`readTab`, 300ms 대기, 경고 1회).
- 동작: 받은 revision이 사본보다 작으면 무시합니다. `readTab`은 사본이 요청의 revision에 이를 때까지 기다립니다. 30분 동안 쓰거나 읽지 않은 탭 session은 다음 접근 때 지웁니다.

**2. 브라우저: 올리기와 탭 ID 싣기 (구현)**

- 위치: `utils/browser/tabSession.ts`, `hooks/useSetupMockingGUIWorker.ts`, `utils/browser/session.ts`(탭 ID 재발급 알림).
- 동작: `endpoint`가 있고, mock 서버가 `whoami`(POST, 점검 8)에 답했고, 에이전트 session이 아닐 때만 켜집니다. revision은 sessionStorage `MOCKING_GUI_TAB_REVISION`과 문서의 메모리 양쪽에 두고 큰 쪽을 씁니다(점검 7). 탭 session이 켜진 페이지는 `mocking_gui_sync`를 쓰지 않고 지웁니다. Next 요청 헤더 handler는 mock handler 뒤에 둡니다.
- 남는 것: 새 탭과 세션 복원의 첫 문서 요청은 마지막 탭의 ID로 렌더됩니다.

**3. 서버: 판정 순서와 대기 (구현)**

- 위치: `api/inapp/context.ts`(`context.tab`), `api/inapp/install.ts`.
- 동작: 에이전트 session, 탭, `mocking_gui_sync`, 기본 상태 순서입니다. 서버에 session 저장소(`sessions`)가 없으면 탭 ID가 있어도 쿠키 경로를 씁니다.
- 남는 것: 정적·ISR 렌더 제약(ADR-0017 Open Question 9)은 그대로입니다.

**4. 문서 (구현)**

- `docs/guide/usage/api-guide.md`에 "Tab sessions"를, `docs/guide/troubleshooting.md`에 해결 방법 한 줄을 더했습니다. ADR-0015에 서버 전송으로 바뀐 점을 적었습니다.

---

## 검증 항목

- [x] 페이지 JS 요청(server action, `router.refresh()`, `Link`, action 안 `redirect()`)에 worker가 탭 ID 헤더를 붙인다. Chromium·Firefox·WebKit (점검 2)
- [x] 미리 써 둔 쿠키가 브라우저가 시작한 새로고침 요청에 실린다. Chromium 두 모드·Firefox·WebKit 각 20/20 (점검 1)
- [x] 바꾸자마자 새로고침해도 `keepalive` PUT이 도착하고 서버가 새 상태로 렌더한다. MSW worker 없는 서버, 세 브라우저 각 60/60 (점검 3)
- [x] MSW worker가 제어하는 페이지에서 새로고침 직전에 보낸 beacon이 새로고침 응답 전에 도착한다. 세 브라우저 각 10/10 (점검 4)
- [x] 패널에서 바꾸고 곧바로 브라우저가 새로고침해도 새 상태로 렌더된다. 세 브라우저 각 40/40 (점검 5)
- [x] 탭 두 개가 각자 자기 상태로 서버 렌더를 받는다. 포커스 이벤트 뒤에는 쿠키가 그 탭으로 돌아온다. 세 브라우저 (점검 5, 포커스는 이벤트로 흉내)
- [ ] 실제 창 두 개를 나란히 띄우고 B 창을 클릭한 뒤 A 창을 클릭하면, A 페이지에 `focus` 이벤트가 발생한다. headless Chromium과 WebKit은 창 포커스를 흉내 내지 않아, 화면이 있는 브라우저에서 손으로 확인합니다
- [ ] 창 두 개(A, B)를 나란히 띄우고 B의 패널을 바꾼 뒤 A를 새로고침하면, A의 서버 렌더가 A의 상태로 그려진다
- [ ] 위 상태에서 A 창을 먼저 클릭하지 않고 A의 새로고침 버튼을 바로 누르면 어떤 상태로 그려지는지 기록한다(Chrome, Firefox, Safari)
- [x] 뒤에 있는 탭에서 `router.refresh()`를 부르면, 그 탭의 상태로 다시 렌더된다. 세 브라우저 (점검 5)
- [x] 서버를 재시작한 뒤 탭을 다시 보이게 하고 새로고침하면, 탭의 상태로 렌더된다. 세 브라우저 (점검 5, 탭 표시는 이벤트로 흉내)
- [x] 에이전트 session이 있는 요청은 탭 상태가 아니라 에이전트 session으로 렌더되고, 에이전트 session 안의 페이지는 탭 session을 시작하지 않는다. 단위 테스트 (`install.test.ts`, `useSetupMockingGUIWorker.session.test.tsx`)
- [x] `endpoint`를 설정하지 않은 페이지는 상태를 보내지 않고 `mogu_tab` 쿠키도 쓰지 않으며, 서버는 `mocking_gui_sync`로 지금과 같게 렌더한다. 단위 테스트와 전체 테스트
- [x] 서버 렌더가 없는 앱(`endpoint` 없음)에서는 beacon과 `mogu_tab` 쿠키가 생기지 않는다. 단위 테스트
- [ ] 쿠키 예산(3,800바이트)을 넘는 패널 상태가 서버 렌더에 모두 반영되는지 실제 앱에서 확인한다. 사본에는 크기 제한이 없고, 64KiB 넘는 상태가 `fetch`로 가는 경로는 단위 테스트만 했다

---

## 정한 것

소유자가 2026-12-22 "근거를 기반으로 권장안으로 진행"하기로 해서, 아래처럼 정했습니다.

| 항목                        | 정한 값                                                     | 근거                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| revision 대기 상한          | 300ms                                                       | 관측 최대 2.4ms. 상한은 요청이 오지 않을 때만 쓰이는데 `keepalive`에서는 180회 중 0회. 바쁜 개발 서버는 재지 않아 여유를 둠 (점검 3) |
| 페이지 JS 요청에 탭 ID 싣기 | worker가 `x-mogu-tab` 헤더를 붙임                           | 세 브라우저에서 RSC 요청·server action·`redirect()` 모두 동작 (점검 2)                                                               |
| 문서 요청에 탭 ID 싣기      | 로드·`focus`·`visibilitychange`·상태 변경 때 미리 쓰는 쿠키 | 미리 쓰면 네 환경 20/20, `beforeunload`는 Chromium 1/20·15/20 (점검 1)                                                               |
| 쿠키 동기화 먼저 고치기     | `beforeunload`가 아니라 `focus`에서 다시 쓰기               | 점검 1과 같은 이유                                                                                                                   |
| 탭 session 만료             | 30분                                                        | 결정 6                                                                                                                               |
| 상태 보내는 방법            | `sendBeacon` POST, 거절되면 `fetch`                         | Firefox에서 MSW worker를 거친 `keepalive` fetch는 새로고침 직전이면 0/10 도착, beacon은 세 브라우저 10/10 (점검 4)                   |
| 탭 session으로 답하는 방법  | 사본 `configs`로 `convertToMswHandler`                      | 탭의 worker와 같은 응답, Swagger handler 포함 (결정 4)                                                                               |

---

## 가장 먼저 할 일

화면이 있는 Chrome·Firefox·Safari에서 창 두 개를 나란히 띄우고, B 창을 클릭한 뒤 A 창을 클릭해 A를 새로고침했을 때 A의 상태로 렌더되는지 손으로 확인합니다. headless 점검에서는 `focus` 이벤트를 직접 보냈기 때문에, 실제 창 포커스로 쿠키가 바뀌는지가 남은 전제입니다.
