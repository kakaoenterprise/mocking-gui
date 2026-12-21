# PoC: 패널 찾기 기능을 기존 검색창에 합치기

- 대상: PR #55(feat(panel): add a browser-style find bar to the panel, 작성자 morri)
- 브랜치: `kep-ria-ang/mocking-gui`의 `poc/find-in-search-box`(PR #55의 커밋 `d5608b0` 위 1커밋)
- 상태: 코드 리뷰 반영, 동작 확인 완료. PR #55에 코멘트로 공유. morri가 PR에 옮길지 정하면 됨

## 결론

기존 검색창에 합치는 편이 낫습니다. 검색창이 두 개 겹쳐 보이던 문제가 사라지고, PR #55 리뷰에서 지적한 "찾기 바가 API 필터를 가린다", "현재 매치가 sticky 필터 밑에 숨는다", "버튼을 누르면 Esc와 입력이 끊긴다" 세 가지도 함께 해결됩니다.

## 동작

| 탭               | Cmd+F / Ctrl+F                                                                     | 하이라이트 범위    |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------ |
| API              | 기존 "Search APIs" 입력창에 포커스, 기존 검색어 전체 선택                          | API 목록           |
| Scenario         | 기존 "Search scenarios" 입력창에 포커스(저장된 시나리오가 있을 때만 입력창이 있음) | 시나리오 카드 목록 |
| Swagger, Setting | PR #55의 떠 있는 찾기 바를 그대로 사용                                             | 패널 전체          |

검색창 안의 동작은 다음과 같습니다.

- 입력하면 지금처럼 목록을 거르고, 남은 항목에서 검색어를 노란색으로, 현재 매치를 주황색으로 칠합니다.
- 입력창 오른쪽에 `2/5` 카운트와 위/아래 버튼이 붙습니다. 검색어가 비어 있으면 숨깁니다.
- 검색어는 앞뒤 공백을 지우고 찾습니다(목록 필터와 같게).
- 화면에 보이는 매치가 없으면 카운트를 비워 둡니다. 필터는 화면에 없는 값(전체 URL, 접힌 핸들러)으로도 거르기 때문에, 결과가 보이는데 `0/0`이 뜨는 것을 막기 위해서입니다.
- 빈 상태 문구("No scenarios match ...", "No search results ...")는 검색 대상에서 뺍니다(`data-mocking-gui-find-exclude`).
- Enter / Shift+Enter, Cmd+G / Shift+Cmd+G, F3으로 다음/이전 매치로 이동합니다.
- Esc는 검색어를 지웁니다(필터와 하이라이트가 함께 사라짐). `type="search"` 입력창의 기본 동작과 같습니다.
- 위/아래 버튼을 눌러도 포커스가 입력창에 남아, 이어서 입력하거나 Enter를 누를 수 있습니다.
- 입력 중에는 스크롤하지 않습니다(필터가 이미 결과를 위로 모음). Enter로 이동할 때만 스크롤합니다.
- 현재 매치가 sticky 검색 영역 밑에 있으면 가려진 것으로 보고 그 아래 영역 가운데로 스크롤합니다.
- 떠 있는 찾기 바가 열린 채로 검색창이 있는 탭으로 가면 바가 닫힙니다.

## 바꾼 파일

| 파일                                                                                                                           | 내용                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/mocking-gui/src/hooks/useFindMatches.ts` (새 파일)                                                                   | 매치 계산, MutationObserver 갱신, 하이라이트, 이동을 PR #55의 `usePanelFind`에서 분리한 공용 hook. 하이라이트를 지울 때 자기가 등록한 것만 지움 |
| `packages/mocking-gui/src/components/common/panelFindContext.ts` (새 파일)                                                     | 검색창이 "이 탭의 찾기 대상"으로 등록하는 context                                                                                               |
| `packages/mocking-gui/src/hooks/usePanelFind.ts`                                                                               | 공용 hook 사용. 등록된 검색창이 있으면 단축키를 그쪽으로 보냄                                                                                   |
| `packages/mocking-gui/src/components/common/SearchInput.tsx`                                                                   | `findScopeRef` prop. 카운트, 위/아래 버튼, Enter/Esc 처리                                                                                       |
| `packages/mocking-gui/src/utils/common/scrollRangeIntoView.ts`                                                                 | `obscuredTop` 옵션, `getStickyAncestorBottom`                                                                                                   |
| `packages/mocking-gui/src/constants/find.ts`                                                                                   | `FIND_EXCLUDE_ATTRIBUTE`, `FIND_EXCLUDE_PROPS`                                                                                                  |
| `MockingGUIPanel.tsx`, `api-section/index.tsx`, `api-search/index.tsx`, `api-list/index.tsx`, `saved-scenarios-list/index.tsx` | context 제공, 목록 ref 연결, 빈 상태 문구 제외                                                                                                  |
| 테스트 3개 파일                                                                                                                | 패널 단축키 분기 3건, 검색창 찾기 8건, sticky 스크롤 2건 추가                                                                                   |

## 검증

- `pnpm lint`(tsc 2회 + eslint): 오류·경고 0건
- `pnpm test`: 314개 통과(PR #55는 302개)
- `pnpm build`: 성공
- 스크린샷은 PR #55 코멘트에 있습니다.
- 헤드리스 Chrome for Testing(Playwright 캐시 chromium-1243), showcase 앱, 1280x860과 640x860(패널 최소 폭 420px)에서 확인:
  - API 탭: Cmd+F → API 검색창 포커스, `reports` 입력 시 `1/5`, Enter로 `2/5`
  - sticky 영역 밑(매치 top 262, 필터 bottom 296)에 있던 매치로 Enter → top 309로 스크롤되어 보임
  - Esc → 검색어, 카운트, 하이라이트 모두 사라짐
  - 420px 패널: 검색어와 컨트롤이 한 줄에 들어감
  - Scenario 탭: `checkout` → 접힌 카드의 "Matches POST /v1/checkout" 힌트에 하이라이트, `1/2`
  - Setting 탭: 떠 있는 바로 동작
  - 결과 없음(`zzz`): 카운트 없음, 하이라이트 0개. `checkout `(뒤 공백): `1/2`
  - 호스트 페이지 `scrollY`는 끝까지 0
- 확인하지 않은 것: Safari, Firefox, Windows, 실제 키보드의 한글 입력기, 수백 개 API가 있는 큰 Swagger 스펙에서의 입력 지연

## 남은 한계

- 카운트는 "글자가 나온 횟수"입니다. 필터 결과 항목 수와 다를 수 있습니다(한 항목의 이름과 URL에 모두 나오는 경우 등).
- 말줄임(`...`)으로 잘린 부분에 있는 매치는 칠해져도 보이지 않습니다.
- API 검색어는 store에 소문자로 저장되는 기존 동작 때문에 입력창에도 소문자로 보입니다(이번 변경과 무관).

## 결정된 점

- Swagger·Setting 탭은 떠 있는 찾기 바를 그대로 둡니다(2026-12-21, 사용자 확인).

## 해야 할 일

- morri가 이 방향을 PR #55에 반영할지 정하고, 반영하면 PR 설명의 "Behaviour" 절을 새 동작에 맞게 고칩니다.
