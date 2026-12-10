# PR #52 리뷰 코멘트 분석과 대응 계획

- 대상: https://github.com/kakaoenterprise/mocking-gui/pull/52 (리뷰 6235577538, kep-ria-ang, 2026-12-08, 리뷰 기준 커밋 `58d94b8`)
- 작성일: 2026-12-10
- 로컬 기준: `feat/session-storage` `f44683d` (`origin/main` `c4d1441` 위로 rebase된 상태, 아직 push하지 않음)
- 상태: **실행 완료** (2026-12-10 사용자 승인: 8건 모두 수정, #8은 새 경로로 수정). 결과는 `reports/integrity-report.md` §8.

## 1. 코멘트별 확인 결과

| #   | 위치                                                       | 지적                                                                                         | 로컬 코드 대조                                                                                                                                                                                                         | 판정 |
| --- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1   | `src/utils/browser/session.ts:137`                         | BroadcastChannel이 `pagehide`에서만 닫혀 Node(Jest/jsdom)에서 프로세스가 끝나지 않을 수 있음 | `openBroadcastChannel`이 채널을 만든 뒤 `unref`를 부르지 않고, `ensureSessionIdentity`는 unmount 때 정리하지 않음. Jest+jsdom 재현은 미확인(확인 필요)                                                                 | 유효 |
| 2   | `src/store/useHandlerStore.ts:245` (cookie subscribe)      | 새 탭이 공유 쿠키 `mocking_gui_sync`를 기본값으로 덮어써 SSR과 브라우저 상태가 어긋남        | 쿠키는 store 변경 시에만 기록(287–294행). `useSetupMockingGUIWorker`의 `visibilitychange` 핸들러(89–103행)는 worker 재활성화만 하고 쿠키는 다시 쓰지 않음                                                              | 유효 |
| 3   | `docs/guide/troubleshooting.md:181`                        | "the page corrects itself once the client takes over"가 서버 컴포넌트 출력에는 맞지 않음     | 해당 문장 그대로 있음                                                                                                                                                                                                  | 유효 |
| 4   | `docs/guide/usage/gui-guide.md:71`, `scenario-guide.md:56` | "shared by every tab"이 탭 간 즉시 반영으로 읽힘                                             | 두 문장 모두 그대로 있음. panel store는 `storage` 이벤트를 구독하지 않음                                                                                                                                               | 유효 |
| 5   | `ADR-0014` 61행·176행·Testing Approach                     | 파일 위치가 구현과 다름                                                                      | ADR은 `src/store/webStorage.ts` 하나로 기술. 실제는 `src/utils/browser/webStorage.ts` + `src/store/persistStorage.ts`, 테스트도 `webStorage.test.ts`/`persistStorage.test.ts`/`useHandlerStore.storage.test.ts`로 나뉨 | 유효 |
| 6   | `reports/integrity-report.md:213` 외 2개                   | 마지막 줄에 `EOD`가 본문으로 들어감                                                          | `integrity-report.md:213`, `phase2-implementation.md:215`, `phase3-verification.md:127` 3곳 확인                                                                                                                       | 유효 |
| 7   | (리뷰 본문) 에이전트 참조 문서                             | `critical-checkpoints.md` 22행, `ADR-0007` 33행이 바뀐 동작과 반대                           | 두 곳 모두 `localStorage` 기준 서술 그대로 있음                                                                                                                                                                        | 유효 |
| 8   | (리뷰 본문) 폴더 이동으로 끊긴 경로                        | `workstreams/2026-07-01-ssr-state-sync/` → `archive/2026-07/` 이동 후 참조 경로 미수정       | `ADR-0001` 16행·143행, `agent-artifacts/README.md` 45행, `docs/guide/agentic-usage.md` 23행이 옛 경로. (`run_id`·INDEX의 run 식별자는 경로가 아니므로 대상 아님)                                                       | 유효 |

8건 모두 로컬 최신 커밋에도 남아 있다.

## 2. 대응 계획

### 코드 변경 (2건)

1. **#1 채널 unref** — `openBroadcastChannel`에서 채널 생성 직후 `unref`가 함수이면 호출한다(브라우저의 `BroadcastChannel`에는 `unref`가 없으므로 Node 계열 환경에서만 동작). `session.test.ts`에 단위 테스트를 추가하고, 스크래치 디렉터리에서 Node 단독 및 Jest+jsdom 조합으로 프로세스 종료 여부를 실제로 재현해 결과를 기록한다.
2. **#2 탭 복귀 시 쿠키 재기록** — `useSetupMockingGUIWorker`의 기존 `visibilitychange` 핸들러에서 탭이 `visible`이 되면 현재 store 상태로 `syncStateToCookie`를 다시 호출한다(`ssrSync: false`이면 기존 로직대로 쿠키를 쓰지 않음). 훅 테스트를 추가한다. 남는 한계(백그라운드 탭을 보지 않고 다른 경로로 새로고침하는 경우 등)는 troubleshooting에 그대로 적는다.
   - `next-app-router` 예제에서 리뷰어가 적은 순서(탭 A Error → 새 탭 B → 탭 A 새로고침)를 headless Chromium으로 변경 전·후 실행해 결과를 기록한다. 실행하지 못하면 "확인 필요"로 남긴다.

### 문서 변경 (6건)

3. **#3** troubleshooting: 스스로 맞춰지는 범위를 "브라우저에서 가져오는 데이터"로 한정하고, 서버 컴포넌트가 그린 내용은 다시 가져오지 않는다고 명시. #2 반영 후의 동작도 함께 갱신.
4. **#4** `gui-guide.md`·`scenario-guide.md`: "모든 탭이 같은 저장값을 쓰며, 다른 탭에서 바꾼 값은 다음에 불러올 때(새로고침) 적용된다"는 뜻으로 수정.
5. **#5** ADR-0014: 파일 위치와 테스트 파일 이름을 구현에 맞춤.
6. **#6** `EOD` 3곳 삭제.
7. **#7** `critical-checkpoints.md` 22행을 탭 단위 보존 기준(새로고침 시 `sessionStorage` 복원, 탭을 닫으면 사라지는 것이 정상)으로, `ADR-0007` 33행을 `sessionStorage` 기준으로 갱신.
8. **#8** 끊긴 경로 4곳을 `agent-artifacts/archive/2026-07/2026-07-01-ssr-state-sync/`로 수정(권장). 대안: 폴더 이동 자체를 이 PR에서 빼고 별도 PR로 분리.

### 검증과 마무리

- `pnpm lint`, `pnpm test`, `pnpm build` 통과 확인 후 `reports/integrity-report.md`에 결과 추가.
- 커밋은 로컬에만 만든다. PR 브랜치(`kep-mei-yo/mocking-gui`)는 rebase 때문에 force push가 필요하므로 push와 PR 코멘트 답글은 사용자 확인 뒤에 한다.
- 참고: `gh`가 github.com에 로그인되어 있지 않아(github.kakaoenterprise.in만 등록) 코멘트는 공개 API로 읽었다. 답글 게시는 `gh auth login -h github.com` 이후 가능하다.

## 3. 사용자 결정 (2026-12-10)

1. 범위: 8건 모두 수정(#2의 동작 변경 포함).
2. #8: 폴더 이동은 이 PR에 두고 경로를 새 위치로 수정.

## 4. 실행 결과와 인계 사항

- 계획과 달라진 점: `docs/guide/agentic-usage.md` 23행은 "run마다 `workstreams/` 아래에 폴더가 생긴다"는 설명의 예시라서, archive 경로 대신 `{date}-{slug}`로 바꿨다. `api-guide.md` 156행은 리뷰에 없었지만 #2로 동작이 바뀌어 함께 고쳤다.
- 남은 일: PR 브랜치 push(로컬이 `origin/main` 위로 rebase되어 있어 force push 필요), 리뷰 코멘트 답글, PR 본문의 "Not yet verified"·테스트 수(281/36) 갱신. 모두 사용자 확인 후 진행한다.
- 확인 필요: 실제 브라우저 탭 전환에서의 쿠키 재기록, Node 22.23.4 게이트 재실행, 라이브러리 빌드 산출물을 Jest에서 직접 마운트한 재현.
