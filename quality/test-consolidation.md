# 테스트 정리 기록

| 기존 검사 | 유지하는 동작 | 확인 위치 |
| --- | --- | --- |
| `task-title-ellipsis`의 예제 마크업과 TSX 정규식 | 작업명이 한 줄에서 줄어들고 마우스를 올리면 전체 제목을 읽을 수 있다 | 같은 파일에서 실제 `TaskLine`을 렌더링해 계산 스타일과 제목을 확인 |
| `toast-layout`의 CSS 정규식 3건 | 펼친 높이, 여백과 아이콘 정렬, 긴 진단 내용의 스크롤 범위 | 같은 파일의 계산 스타일 검사와 실제 `ErrorDetail` 렌더링 |
| `ui-polish-regression`의 표·진행 표시·오늘 화면 CSS 정규식 | 표의 경계와 배경, 진행 표시 간격, 오늘 대화 열의 너비와 정렬 | 같은 파일에서 화면의 마크업에 스타일을 적용해 계산 결과 확인 |
| `bot-tasks-popover`와 `today-briefing-popover`의 같은 서랍 CSS 정규식 | 공통 서랍 배경, 높이 제한과 스크롤, 입력창과 작업 버튼이 맞닿는 위치 | `bot-tasks-popover`에서 격리 Chromium으로 두 뷰포트 측정. 브리핑의 열기·닫기는 기존 브리핑 테스트에서 계속 확인 |
| CSS 용량과 전체 스토어 구독 한도, 사이트 이름과 주소, 명령 노출 목록 | 파일과 구성 자체에 적용되는 규칙 | 기존 `desktop-ui-budgets`, `core-hosts`, `command-contract` 유지 |
| CSS 의사 요소, 화면 통합, 연결 가이드, 나머지 레이아웃 소스 검사 | 아직 실제 렌더링으로 옮기지 않은 각 검사의 요구 사항 | 기존 테스트 유지 |

## 느린 파일

| 파일 | 대기 원인 | 변경 |
| --- | --- | --- |
| `tests/browser-engine/worker.test.mjs` | 탭별로 시작하는 Chromium과 늦게 나타나는 대상을 기다리는 테스트 | 편집이 잠금을 잡으면 두 번째 탭을 조작하고, 끝나는 즉시 첫 탭의 대기 대상을 표시 |
| `tests/desktop/dev-performance.test.mjs` | 기록을 저장하는 10초 타이머 세 번과 끄기 검증의 11초 대기 | 가짜 시계로 저장과 해제를 검사. 메인 스레드 정지 재현은 실제로 유지 |
| `tests/performance/event-subscriptions.test.mjs` | 빠른 폴링의 중단과 이벤트당 조회 수를 확인하기 위한 여러 초의 고정 대기 | 가짜 시계를 전진시키고 조회 또는 타이머 등록이 관측되면 다음 단계 실행 |
| `tests/performance/transcript-scroll-renders.test.mjs` | 첫 렌더링과 스크롤 결과를 위한 고정 대기, 같은 모듈의 반복 컴파일 | 화면과 렌더링 카운터를 기다리고 같은 프로세스의 컴파일 결과를 재사용 |

## 테스트 도구

같은 화면 테스트 6개를 vitest로 옮겨 비교했다(2026-12-18).

| | `node --test` | vitest |
| --- | --- | --- |
| 걸린 시간 | 1.4~1.5초 | 2.1~2.5초 |
| 테스트 코드 | 383줄 | 178줄 |

속도는 오히려 느렸고, 줄어든 코드는 실행기가 아니라 Testing Library에서 왔다. 그래서 실행기는 그대로 두고 `renderComponent`가 `screen`과 `user`를 돌려준다. 새 화면 테스트는 이 둘로 찾고 누른다. 배치와 색은 jsdom이 계산하지 못하므로 `pnpm screens [기준 커밋]`으로 실제 Chromium에서 앞뒤를 비교한다.
