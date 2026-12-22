---
version: 1.0.0
name: 'ADR-0018: 서버 렌더 앱에서 패널 상태를 탭 session으로 저장소에 둔다 (experimental)'
type: adr
status: proposed
run_id: 2026-11-30-agent-test-automation
description: '서버 렌더가 있는 앱에서 패널 상태를 탭 ID를 이름으로 한 session에 올리고, 서버는 요청에 실린 탭 ID로 그 session을 찾아 렌더한다. 원본은 탭, 서버는 사본. 서버 렌더가 없는 앱은 지금과 같다.'
---

# ADR-0018: 서버 렌더 앱에서 패널 상태를 탭 session으로 저장소에 둔다 (experimental)

**Status**: Proposed
**Date**: 2026-12-22
**Deciders**: Project Owner (2026-12-22 방향 결정: 패널 상태도 에이전트처럼 저장소 형태로 통일한다. 서버 렌더가 없으면 브라우저, 있으면 서버에 둔다)
**Affected Stakeholders**: 서버 렌더 앱에서 패널을 쓰는 사람, `installMockingServer`·`mountMockServer` 사용자
**Links**: ADR-0001 · ADR-0008 · ADR-0014 · ADR-0015 · ADR-0017 (Open Question 1·2·6)

---

## 요약

서버 렌더가 있는 앱에서 패널 상태는 지금 `mocking_gui_sync` 쿠키 하나에 담겨 서버로 갑니다. 쿠키는 같은 origin의 모든 탭이 하나를 같이 쓰므로, 탭마다 나뉜 패널 상태(ADR-0014)와 서버 렌더가 어긋날 수 있습니다. 마지막으로 쿠키를 쓴 탭의 상태로 다른 탭의 화면이 그려지는 것입니다.

추천 방향은 다음과 같습니다.

- `experimental.session.endpoint`를 설정한 서버 렌더 앱에서는, 탭마다 자기 탭 ID(ADR-0015)를 이름으로 한 session을 저장소에 하나 둡니다. 패널 상태가 바뀌면 그 session에 올립니다.
- 서버는 요청에 실린 탭 ID로 session을 찾아 렌더합니다. 새로고침 HTML 요청에는 페이지를 떠나기 직전(`beforeunload`)에 쓴 짧은 수명의 쿠키로 탭 ID를 싣습니다.
- 상태의 원본은 탭에 두고, 서버의 session은 사본입니다. 브라우저 요청은 지금처럼 탭이 직접 답합니다.
- 서버 렌더가 없는 앱과 `endpoint`를 설정하지 않은 앱은 바뀌지 않습니다.

이 문서는 ADR-0017의 Open Question 1(탭 ID를 session ID로)과 2(패널과 session 연결)의 설계입니다. 구현은 PR 50과 별도 PR로 합니다.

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

- 창 두 개를 나란히 띄우고 B의 패널을 바꾼 뒤 A를 새로고침하는 경우입니다. 두 탭 모두 "보이는" 상태라 전환 이벤트가 없습니다.
- 뒤에 있는 탭이 `router.refresh()`나 server action으로 서버에 요청하는 경우입니다.

실측 결과도 같았습니다. 조건은 Chromium headless shell(playwright-core `chromium_headless_shell-1243`), macOS(Apple M4 Max), Node 24.18.0, 2026-12-22입니다. B가 쿠키를 마지막으로 쓴 뒤 A를 새로고침하자, `visibilitychange`에서 쓰는 방식으로는 A의 첫 새로고침 요청에 B의 값이 실렸습니다. 실험 스크립트는 리뷰 작업 폴더에만 있고 커밋하지 않았습니다.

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

  Note over P: 패널에서 handler 변경 → revision 7
  P->>S: PUT /mogu/__mogu/tabs/<탭 ID> {revision: 7, configs} (keepalive)
  S-->>P: 204
  Note over P: 사용자가 새로고침
  P->>P: beforeunload: 쿠키 mogu_tab=<탭 ID>.7 (max-age 5초)
  P->>R: GET /page (Cookie: mogu_tab=<탭 ID>.7)
  R->>S: 탭 session의 revision이 7 이상인가? (아니면 최대 300ms 대기)
  R->>S: decide({method, url}, <탭 ID>)
  S-->>R: answer / passthrough
  R-->>P: 탭 A의 상태로 렌더한 HTML
  Note over P: 페이지 시작 시 mogu_tab 쿠키를 지움
```

### 세부 결정

**1. 적용 범위**

- 페이지가 `experimental.session.endpoint`를 설정하고, 서버가 `installMockingServer({ sessions })`로 같은 저장소를 쓰는 앱에만 적용합니다.
- 그 밖의 앱은 지금과 같습니다. 서버 렌더가 없는 앱은 브라우저만 쓰고, `endpoint`가 없는 서버 렌더 앱은 쿠키 동기화(ADR-0001·0008)를 그대로 씁니다.
- 페이지가 에이전트 session 안에 있으면 탭 session은 쓰지 않습니다. 에이전트 session이 우선합니다(결정 4).

**2. 탭 session 만들기와 갱신**

- 경로는 `PUT <endpoint>/__mogu/tabs/<탭 ID>`, 본문은 `{ revision, configs }`입니다.
  - 없으면 만들고, 있으면 `configs`를 통째로 바꿉니다.
  - 탭 ID는 ADR-0015의 UUID v4입니다. 에이전트 session ID(12자리 16진수)와 형식이 달라서 섞이지 않습니다.
- `configs`는 탭 store의 `handlerConfigs`와 같은 타입(`Record<string, StoredHandlerVariants>`)입니다. 지금 session의 `configs`가 이미 이 타입입니다.
- `revision`은 탭이 `sessionStorage`에 두는 정수입니다. `handlerConfigs`가 바뀔 때마다 1씩 올립니다. 서버는 받은 값보다 작은 revision의 PUT은 무시합니다. 늦게 도착한 옛 요청이 새 상태를 덮지 않게 하려는 것입니다.
- 탭은 `handlerConfigs`가 바뀔 때, 페이지를 처음 불러올 때, 탭이 다시 보일 때 PUT을 보냅니다.
  - `fetch(..., { keepalive: true })`로 보냅니다. 바꾼 직후 새로고침해도 요청이 취소되지 않게 하려는 것입니다.
- 탭 복제처럼 `sessionStorage`가 복사되는 경우에는 ADR-0015가 탭 ID를 새로 발급합니다. 새 탭은 새 ID로 자기 session을 만듭니다.

**3. 요청에 탭 ID 싣기**

- **새로고침, 주소 입력 같은 문서 요청**
  - 탭이 `beforeunload`에서 `mogu_tab=<탭 ID>.<revision>; path=/; max-age=5` 쿠키를 씁니다.
  - 페이지가 다시 뜨면 `MockingGUIBoundary`가 mount될 때 이 쿠키를 지웁니다. 그래서 쿠키는 바로 다음 문서 요청 한 번에만 쓰입니다.
  - 실측(위 조건과 같음): `beforeunload`에서 쓴 값은 다섯 번 새로고침 모두 그 탭의 최신 값으로 실렸습니다. 같은 실험에서 `pagehide`와 `visibilitychange`는 HTML 요청이 나간 뒤에 실행되어, 값이 한 번씩 늦게 실렸습니다.
  - 남는 틈: 쿠키 수명 안에 다른 탭에서 문서 요청이 나가면 남의 탭 ID가 실립니다. 실측에서 서버가 응답마다 쿠키를 지우게 하자(`Set-Cookie: mogu_tab=; max-age=0`), 직후에 연 새 탭에는 ID가 실리지 않았습니다. 그래서 middleware를 쓸 수 있는 앱을 위해 응답에서 지우는 helper를 선택 사항으로 둡니다.
- **페이지 JS가 보내는 앱 서버 요청** (Next의 RSC 요청, server action, `router.refresh()`)
  - worker가 같은 origin 요청에 `x-mogu-tab: <탭 ID>.<revision>` 헤더를 붙여 다시 보냅니다.
  - MSW에서 handler가 없는 같은 origin 요청에 헤더를 더해 보내는 방법은 확인이 필요합니다(결정할 것 2).
- **브라우저에서 backend로 가는 요청**: 지금처럼 탭 handler가 직접 답하므로 탭 ID가 필요 없습니다.

**4. 서버의 판정 순서**

`contextFromHeaders`가 `x-mogu-tab` 헤더와 `mogu_tab` 쿠키도 읽어 `context.tab`(`{ id, revision }`)을 채웁니다. 인터셉터는 아래 순서로 판정합니다.

| 순서 | 요청에 실린 것                                         | 응답                                                   |
| ---- | ------------------------------------------------------ | ------------------------------------------------------ |
| 1    | 에이전트 session ID (`x-mogu-session`, `mogu_session`) | 그 session의 `decide` (ADR-0017, 변경 없음)            |
| 2    | 탭 ID (`x-mogu-tab`, `mogu_tab`)                       | 그 탭 session의 `decide`                               |
| 3    | `mocking_gui_sync` 쿠키                                | 쿠키로 복원한 상태 (`endpoint`를 설정하지 않은 페이지) |
| 4    | 아무것도 없음                                          | handler 기본 상태                                      |

모르는 탭 ID는 404가 아니라 4번(기본 상태)으로 처리합니다. 모르는 에이전트 session은 테스트가 잘못 설정된 것이라 404로 알리는 것이 맞습니다. 반면 탭 session이 없는 것은 서버 재시작이나 만료 뒤에 생기는 정상적인 상황이고, 탭이 곧 다시 올립니다.

**5. revision 맞추기**

- 요청의 revision이 서버 사본보다 크면, 탭의 PUT이 아직 도착하지 않은 것입니다. 바꾼 직후 바로 새로고침한 경우가 그렇습니다.
- 인터셉터는 사본이 그 revision에 이를 때까지 최대 300ms 기다립니다(값은 결정할 것 1).
- 시간이 지나도 오지 않으면 가진 사본으로 렌더하고, 프로세스당 한 번 경고를 남깁니다.

**6. 정리**

- 서버는 탭이 닫혔는지 알 수 없습니다. 그래서 PUT이나 요청이 30분 동안 없는 탭 session은 지웁니다(값은 결정할 것 4).
- 지워진 뒤에도 탭은 다음 로드나 탭 복귀 때 다시 올립니다.

**7. 패널**

- 탭 session 안에서 패널은 지금처럼 편집할 수 있습니다. 원본이 탭이기 때문입니다.
- 에이전트 session 안의 잠금(ADR-0017 결정 8)은 그대로입니다.

**8. 쿠키 동기화**

- `endpoint`를 설정한 페이지는 `mocking_gui_sync`를 쓰지 않고, 남아 있으면 지웁니다. 판정 경로를 하나로 줄이기 위해서입니다.
- `endpoint`를 설정하지 않은 페이지는 지금과 같습니다.

---

## 검토한 대안

| 대안                                                       | 채택하지 않은 이유                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 서버 저장소를 원본으로 (ADR-0017 결정 4를 패널까지 확장)   | 패널 사용자의 브라우저 요청마다 앱 서버를 한 번씩 오갑니다. 서버를 재시작하면 탭에 상태가 남아 있지 않아 복구할 수 없습니다                 |
| 쿠키 동기화를 유지하고 `beforeunload`에서 다시 쓰기만 추가 | 창을 나란히 띄운 경우는 고쳐지지만, 크기 제한과 두 갈래 판정이 남습니다. 대신 변경이 작아서 별도 수정으로 먼저 하기에 좋습니다(결정할 것 3) |
| URL에 탭 ID 넣기                                           | 앱의 모든 링크와 주소를 바꿔야 해서 라이브러리가 할 일이 아닙니다                                                                           |
| service worker가 문서 요청에 탭 ID 헤더 붙이기             | worker는 `sessionStorage`를 읽지 못하고, 새로고침마다 탭의 client ID가 바뀝니다. 새로고침 전 탭을 알려 주는 표준 API를 찾지 못했습니다      |
| 서버가 응답마다 `mogu_tab`을 지우는 것만 사용              | 가장 정확하지만 Next에서는 middleware(`proxy.ts`)를 앱이 직접 써야 합니다. 선택 helper로만 둡니다                                           |

---

## 결과

- **좋아지는 점**
  - 한 브라우저의 탭들이 각자 자기 상태로 서버 렌더를 받습니다. 창을 나란히 띄운 경우와 뒤에 있는 탭의 요청도 포함합니다.
  - 패널 상태 크기가 서버 렌더 반영을 제한하지 않습니다. 쿠키에는 탭 ID와 revision만 실립니다.
  - `endpoint`를 설정한 앱에서는 서버 판정이 session 한 갈래가 됩니다.
  - 서버를 재시작해도 탭이 다시 올리면 상태가 복구됩니다.
- **나빠지는 점**
  - 패널을 바꿀 때마다 같은 origin 요청이 한 번 나갑니다.
  - `keepalive` 요청은 Fetch 표준상 동시에 보내는 본문 합계가 64KiB로 제한됩니다. 패널 상태가 이보다 크면 `keepalive` 없이 보내야 하고, 그러면 바꾼 직후 새로고침할 때 PUT이 취소될 수 있습니다.
  - 탭 session은 한 서버 프로세스의 메모리에 있습니다. 프로세스가 여러 개인 배포에서는 쓸 수 없고, 그런 앱은 `endpoint`를 설정하지 않고 쿠키 동기화를 씁니다.
  - 서버 재시작이나 만료 직후의 첫 렌더는 기본 상태입니다.
  - 첫 문서 요청에 탭 ID가 실리지 않는 경우가 남습니다. 브라우저 세션 복원, 닫은 탭 다시 열기(이전 페이지가 없어 `beforeunload`가 실행되지 않음)가 그렇고, 모바일 브라우저와 Firefox·Safari는 확인이 필요합니다. 이때는 기본 상태로 렌더됩니다.
  - `beforeunload` 리스너가 뒤로 가기 캐시(bfcache)를 막는지 브라우저별로 확인이 필요합니다.

---

## 작업 단위

**1. 저장소: 탭 session**

- 할 일: 탭 session을 만들고 갱신하는 경로와 revision, 만료를 더합니다.
- 동작: `PUT /__mogu/tabs/<탭 ID>`는 없으면 만들고 있으면 바꿉니다. 받은 revision이 작으면 무시합니다. `waitForRevision(id, revision, timeoutMs)`가 서버 렌더의 대기를 돕습니다. 30분 동안 쓰이지 않은 탭 session은 지웁니다. 목록 API에서는 `kind: 'tab'`으로 구분합니다.
- 남는 것: 에이전트 session의 규칙(pick)과 기록은 탭 session에서 쓰지 않습니다.

**2. 브라우저: 올리기와 탭 ID 싣기**

- 할 일: revision 관리, PUT, `beforeunload` 쿠키, mount 시 쿠키 지우기, 같은 origin 요청 헤더를 더합니다.
- 동작: `endpoint`가 있고 에이전트 session이 아닐 때만 켜집니다. `mocking_gui_sync` 쓰기는 끕니다.
- 남는 것: 문서 요청에 ID가 실리지 않는 경우(복원 등)는 기본 상태로 렌더됩니다.

**3. 서버: 판정 순서와 대기**

- 할 일: `contextFromHeaders`에 탭 ID를 더하고, `install.ts`의 판정을 결정 4의 순서로 바꿉니다.
- 동작: 탭 ID가 있으면 revision을 기다린 뒤 `decide`합니다. 모르는 탭은 기본 상태로 답합니다. 응답에서 `mogu_tab`을 지우는 helper를 선택 사항으로 제공합니다.
- 남는 것: 정적·ISR 렌더 제약(ADR-0017 Open Question 9)은 그대로입니다.

**4. 문서**

- 할 일: ADR-0017 Open Question 1·2·6에 이 문서를 연결하고, ADR-0015에 서버 전송으로 바뀐 점을 적고, API 안내에 탭 session을 더합니다.

---

## 검증 항목

- [ ] 창 두 개(A, B)를 나란히 띄우고 B의 패널을 바꾼 뒤 A를 새로고침하면, A의 서버 렌더가 A의 상태로 그려진다.
- [ ] 패널을 바꾸고 100ms 안에 새로고침하면, 서버 렌더가 바뀐 상태로 그려진다(revision 대기).
- [ ] 뒤에 있는 탭에서 `router.refresh()`를 부르면, 그 탭의 상태로 다시 렌더된다.
- [ ] 새로고침 직후 새 탭을 열면, 새 탭은 기본 상태로 렌더된다.
- [ ] 서버를 재시작한 뒤 탭을 다시 보이게 하고 새로고침하면, 탭의 상태로 렌더된다.
- [ ] 에이전트 session 쿠키가 있는 페이지는 탭 상태가 아니라 에이전트 session으로 렌더된다.
- [ ] `endpoint`를 설정하지 않은 서버 렌더 앱은 `mocking_gui_sync` 쿠키로 지금과 같게 렌더된다.
- [ ] 서버 렌더가 없는 앱에서는 PUT과 `mogu_tab` 쿠키가 생기지 않는다.
- [ ] 쿠키 예산(3,800바이트)을 넘는 패널 상태도 서버 렌더에 모두 반영된다.
- [ ] Chromium, Firefox, WebKit에서 `beforeunload` 쿠키가 새로고침 요청에 실린다(브라우저별 결과를 기록).

---

## 결정할 것

1. **revision 대기 시간**: 추천은 300ms입니다. 같은 컴퓨터 안의 PUT이 도착하는 시간은 아직 재지 않았으므로, 프로토타입에서 재고 정합니다. 기다리지 않으면(0ms) 바꾼 직후 새로고침한 화면이 옛 상태로 그려지고, 너무 길면 그때마다 렌더가 늦어집니다.
2. **페이지 JS 요청에 탭 ID 싣는 방법**: worker가 헤더를 붙이는 방법(정확, 확인 필요)과, 탭이 focus될 때마다 `mogu_tab` 쿠키를 쓰는 방법(단순, 창을 나란히 띄우면 틀릴 수 있음)이 있습니다. 추천은 worker 방법을 먼저 시험하고, 안 되면 쿠키 방법으로 가는 것입니다.
3. **쿠키 동기화에 `beforeunload` 다시 쓰기를 먼저 넣을지**: 추천은 이 ADR과 별개로 먼저 넣는 것입니다. 변경이 작고 서버 쪽 변경이 없으며, `endpoint`를 쓰지 않는 앱에서도 창을 나란히 띄운 경우가 고쳐집니다.
4. **탭 session 만료 시간**: 추천은 30분입니다. 짧으면 자리를 비웠다 돌아온 뒤 첫 렌더가 기본 상태가 되고, 길면 닫힌 탭의 session이 메모리에 오래 남습니다.

---

## 가장 먼저 할 일

구현 전에 확인되지 않은 세 가지를 프로토타입으로 확인합니다. 결과에 따라 결정 3과 결정할 것 2가 바뀝니다.

1. Firefox와 WebKit에서 `beforeunload` 쿠키가 새로고침 요청에 실리는가
2. MSW worker가 Next의 RSC 요청과 server action에 헤더를 더해 다시 보낼 수 있는가
3. `keepalive` PUT과 새로고침이 겹칠 때 revision 대기로 상태가 맞는가
