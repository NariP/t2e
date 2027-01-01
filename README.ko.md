<div align="center">
  <img src="public/brand/t2e-logo.webp" alt="t2e" width="160" />
  <h1>t2e (티투이)</h1>
  <p><strong>Claude Code · Codex · Gemini · 커스텀 모델을 하나의 창에서 조율하는 macOS AI 워크벤치</strong></p>
  <p><a href="README.md">English</a> | 한국어</p>
  <p><code>macOS 14+ (Apple Silicon)</code> · <code>Tauri v2</code> · <code>Rust</code> · <code>React 19</code> · <code>Apache-2.0</code></p>
</div>

https://github.com/user-attachments/assets/b1c0bf07-1cc1-453d-8628-684403cb6b80

---

## 빠른 시작

### macOS 앱 설치 (Beta)

[GitHub Releases](https://github.com/NariP/t2e/releases)에서 서명과 Apple 공증을 마친 `.dmg`를 내려받아 `t2e.app`을 `/Applications`로 옮긴 뒤 실행하세요. 연결 가이드는 네 단계로 진행됩니다.

1. **AI 연결**\
   Claude Code, Codex, Gemini 카드가 각각 상태를 보여 줍니다. 연결된 카드에는 프로필 이름과 계정 이메일이, 나머지에는 **로그인 필요**나 **설치 필요**가 나옵니다. 연결된 카드를 골라 **계속하기**를 누르거나, 로그인이 필요한 카드를 눌러 새 격리 프로필로 로그인하세요. 설치되지 않은 CLI는 설치 명령과 **설치 문서 열기**를 보여 주니, 설치한 뒤 **다시 확인**을 누르세요. 대화 중에는 입력창 왼쪽의 AI 실행기 선택기를 열고 원하는 프로필의 아바타를 눌러 전환할 수 있습니다.
2. **표시 언어**\
   한국어 또는 English를 선택하거나 **계속하기**로 시스템 언어를 그대로 씁니다. 나중에는 **연결 및 설정 → 일반 → 표시 언어**에서 바꿀 수 있고, 다른 언어의 언어팩도 여기서 만듭니다.
3. **크롬 연결 (선택)**\
   AI가 Chrome에서 작업을 자동화하거나 현재 페이지 내용을 대화에 활용하려면 T2E 확장 프로그램이 필요합니다. 나중에 연결하려면 **건너뛰기**를 누르세요.

   1. 가이드 3단계 또는 **Chrome 프로필** 설정에서 조직을 고르고 **Chrome 프로필 연결**을 누른 뒤, 연결할 프로필의 카드를 누르세요. 카드 위에 코드와 남은 시간이 나옵니다.
   2. 그 프로필에 확장이 아직 없으면 **확장 설치 방법**을 펼쳐 **Finder에서 열기** 또는 **경로 복사**로 확장 패키지를 여세요. 경로가 `.zip` 파일을 가리키면 패키지를 앱 밖으로 복사한 뒤 압축을 푸세요.
   3. 그 Chrome 프로필의 주소창에서 `chrome://extensions`를 열고 오른쪽 위 **개발자 모드**를 켠 다음, **압축해제된 확장 프로그램 로드**를 눌러 `manifest.json`이 있는 확장 프로그램 폴더를 선택하세요.
   4. Chrome 툴바에서 T2E 확장 아이콘을 누르고 코드를 입력하세요. 연결은 t2e가 알아서 확인합니다. 프로필 카드에 **연결됨**이 뜨면 **계속하기**를 누르세요.

4. **Git 프로필 (선택)**\
   조직을 선택한 뒤 격리된 `gh` 프로필로 GitHub에 로그인하거나 해당 조직에서 쓸 Git 작성자 이름과 이메일을 바로 등록하세요.

왼쪽 메뉴 아래의 **연결 및 설정**에서 **일반**(표시 언어), **원격 연결**, **애드온** 탭을 관리할 수 있습니다. 가이드를 마치기 전에 닫았을 때만 이곳에서 **티투이 연결 가이드**를 다시 열 수 있습니다. 메뉴가 접혀 있으면 톱니바퀴를, 창이 좁으면 왼쪽 위의 **메뉴 열기**를 먼저 누르세요.

커스텀 모델을 쓰려면 **연결 및 설정 → AI · 프로필**에서 제공자를 등록하고 채팅 입력창의 모델 및 에포트 버튼에서 제공자와 모델을 선택하세요.

macOS 데스크톱을 직접 제어하려면 **시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용**에서 t2e를 허용하세요. 권한 없이 AI가 앱을 조작하려 하면 대화에 **손쉬운 사용 설정 열기** 카드가 뜹니다. 앱 내 업데이트는 `tauri-plugin-updater`가 배포 서명을 검증한 뒤 설치합니다.

### 선택형 커넥터 설치

**연결 및 설정 → 애드온**의 **추천 목록 및 직접 설치**에서 **추천 목록 새로고침**을 누른 뒤 원하는 커넥터의 **설치 확인**을 누르세요. 저장소와 커밋, 실행할 동작을 검토하고 **설치할 조직**을 선택한 뒤 **설치**를 누르세요.

앱에는 Mixpanel 템플릿과 외부 에이전트 두 개(Pickle, Muse)의 템플릿이 포함됩니다. 아래 5개 커넥터는 조직별로 따로 설치합니다. [추천 목록](marketplace/recommended.json)은 각 패키지 ID와 하위 경로를 [NariP/t2e-registry](https://github.com/NariP/t2e-registry/tree/80fff4c4892685cb80c75b75694864e1909ce325/packages)의 검토된 커밋에 고정합니다.

| 커넥터 | 레지스트리 내 경로 |
| --- | --- |
| BytePlus video | `packages/byteplus-video` |
| MiniMax image and video | `packages/minimax-creative` |
| Mureka music | `packages/mureka-music` |
| Seedance video | `packages/seedance-video` |
| Open-Meteo forecast | `packages/weather-forecast` |

### 소스에서 실행

macOS 14 이상(Apple Silicon)에서 **Node.js `>=24.22.0`**, **`pnpm@12.15.0`**, **Rust / Cargo**, **Xcode Command Line Tools**(`swiftc`)를 준비하고 저장소 루트에서 실행하세요. nvm을 쓴다면 `nvm use`가 `.nvmrc`에 적힌 버전을 고릅니다.

```sh
pnpm install
pnpm build
pnpm dev:profile
```

`pnpm build`는 타입을 검사하고 UI를 빌드한 뒤 브리지와 앱 리소스를 준비합니다. `pnpm dev:profile`은 격리된 임시 프로필로 Tauri 앱을 실행합니다. 이 프로필에서는 개인 CLI 로그인이 비활성화되며 앱을 종료하면 임시 프로필이 삭제됩니다.

---

## 지원 실행기 및 모델

| 유형 | 지원 대상 | 실행 방식 |
| --- | --- | --- |
| CLI | Claude Code(`claude`), Codex(`codex`), Gemini(Antigravity의 `agy`) | 터미널 로그인과 분리된 여러 프로필을 관리하고 세션마다 프로필을 고정할 수 있습니다. |
| 커스텀 API | OpenAI 호환 엔드포인트, Anthropic API | 채팅이 속한 조직을 기준으로 제공자와 금고의 키 별칭을 조회합니다. |
| 로컬 모델 서버 | Ollama, LM Studio | OpenAI 호환 방식으로 연결하고 서버가 키를 요구할 때 금고 별칭을 지정합니다. |

---

## 주요 특징

- **봇에게 일 맡기기**\
  책임과 기억을 가진 봇을 만들고 `@이름`으로 부르거나 일을 맡기세요. 봇은 프로젝트에 작업 대화를 만들어 여러 일을 동시에 진행하고, 끝나면 먼저 결과를 보고합니다. Git 프로젝트의 구현 작업은 전용 worktree와 `feat/<이름>` 같은 피쳐 브랜치에서 진행하고, 같은 피쳐의 후속 작업은 그 브랜치에서 이어 가며, 병합은 승인을 받습니다. 덜 끝난 작업은 끝내거나 그만둘 때까지 봇 쪽에 남습니다. 봇마다 능동성(조용히·제안·알아서)과 다시 묻지 않을 작업을 정할 수 있습니다.
- **오늘과 알림함**\
  오늘 대화에서 일정, 할 일, 확인을 기다리는 항목을 한곳에서 봅니다. 알림함은 Slack, Gmail, Google Calendar, Telegram, Notion, Figma의 알림을 모으고, 봇이 맡은 알림을 읽어 할 일을 제안합니다.
- **대화 안 승인**\
  승인 카드는 요청이 생긴 자리에 뜨고 이유, 실제 대상, 보낼 내용이나 명령을 먼저 보여 줍니다. 이어지는 단계는 **이 작업 동안 허용**으로 한 번에 승인할 수 있고, 게시·전송·결제 같은 마지막 버튼은 항상 확인을 받습니다. 인증 정보는 macOS 키체인으로 보호하는 로컬 금고에 조직별로 나눠 보관합니다.
- **입력창 하나로**\
  `/`로 패널·화면·스킬을 열고 `@`로 봇을 부릅니다. 실행 중에도 메시지를 이어서 보내면 순서대로 처리합니다. 입력창에서 실행기 프로필을 바꾸고, 역할별(`lead`·`design`·`review`·`build`·`light`, 글 다듬기용 `polish`) 모델 등급표에 따라 모델을 고릅니다. 사용 한도에 도달하면 다음 실행기로 넘어가 이어서 진행합니다.
- **대화 안 회의**\
  오늘과 프로젝트 대화에서 `@`로 봇과 연결한 외부 에이전트를 함께 부릅니다. 둘 이상이면 서로의 답을 보지 않고 같은 바퀴에 동시에 답하고, 이어서 요약이 올라옵니다. 외부 에이전트의 말은 지시가 아니라 외부 의견으로 다룹니다. 연결하려면 대화에서 이름을 말해 요청하고 카드에서 등록을 누르세요. 이 Mac에서 명령으로 도는 에이전트는 먼저 설치하고 로그인해 두어야 하며, 안 되어 있으면 대화가 어느 쪽인지 알려 줍니다.
- **다른 언어로 쓰기**\
  앱은 영어와 한국어로 나옵니다. 다른 언어는 **표시 언어**에서 고르거나 직접 입력하면 연결된 AI가 앱 문구를 번역해 언어팩을 만들고, 다 되면 화면·카드·오류·폰 화면이 그 언어로 바뀝니다. 번역에는 앱 문구만 보냅니다. 대화에서도 표시 언어를 바꾸고 언어팩을 관리할 수 있습니다.
- **워크플로우와 루틴**\
  자주 하는 일을 대화에서 워크플로우로 저장하세요. 조건, 반복, 중간 질문, 코드 단계를 쓸 수 있고 순서도로 진행 상황을 봅니다. 루틴은 정한 시각이나 간격에 실행하며, 실행 전 조건을 확인해 필요할 때만 AI를 깨웁니다.
- **브라우저와 기기 조작**\
  연결한 Chrome의 탭을 백그라운드에서 읽고 입력·클릭·파일 올리기·게시를 진행합니다. 내장 브라우저, iOS·Android 시뮬레이터, 손쉬운 사용 권한을 통한 Mac 앱 제어도 같은 대화에서 다룹니다.
- **폰에서 이어 하기**\
  공유할 조직을 고르고 QR 코드나 8자리 숫자로 폰을 연결하세요. 폰에서 대화를 이어 가고 승인·확인 카드를 처리하며 결과물을 미리 봅니다.
- **외부 AI 연결 (Poppy · 원격 MCP)**\
  **연결 및 설정 → 원격 연결 → 외부 연결**을 켜면 별도 서버 배포 없이 Tailscale Funnel(`:443`)로 `/.well-known/poppy.json`, OAuth 2.1 PKCE, `/mcp` 정문만 열고 폰 웹 화면은 비공개로 유지합니다. 처음 켜기 전에 Tailscale 관리자 설정(DNS · Access Controls)에서 HTTPS와 Funnel이 켜져 있는지 확인한 뒤, 8자리 5분 코드로 외부 에이전트를 승인해 공유한 조직의 프로젝트와 봇을 다루세요.
- **이미지·영상·음악 생성**\
  대화에서 생성 서비스를 등록하고 봇에게 만들기를 맡깁니다. ComfyUI는 내 컴퓨터나 직접 운영하는 서버에 연결합니다. 진행 중인 작업과 결과는 **생성 현황** 패널에서 봅니다.
- **티이 오버레이**\
  Mac 어디서나 `Option+Space`로 작은 캡슐을 열고 글이나 음성으로 시키세요. 앱과 파일을 열고, 설정을 바꾸고, 앞에 있는 창을 조작합니다. 시킨 일은 다시 묻지 않고 실행하며, 시키지 않은 되돌리기 어려운 단계 앞에서만 멈춰 묻습니다. 하나만 여는 요청은 기억해 두었다가 다음에는 바로 엽니다. 단축키와 기억한 요청은 **연결 및 설정 → 티이 오버레이**에서 관리합니다.
- **에이전트 병렬 실행**\
  `/board`에서 여러 세션을 조율하고 작업을 넘길 수 있습니다. 같은 워크벤치에서 저널과 할 일도 관리합니다.
- **프로젝트 기억과 사용량**\
  SQLite FTS5로 사실, 선호, 금지 사항을 검색하고, 한두 글자나 한국어의 부분 일치도 찾습니다. 에이전트는 지난 대화의 본문을 검색하고 프로젝트의 코드 구조와 심볼 변경이 닿는 곳을 볼 수 있습니다. 컨텍스트는 변경분만 전달합니다. `/insights`에서 토큰 사용량과 캐시 적중률을 확인합니다.
- **클라우드 워커**\
  GCP, OCI, AWS 또는 직접 지정한 SSH 호스트에 `t2e-worker`를 배치하면 Mac이 잠든 동안에도 예약 루틴과 상시 애드온을 실행할 수 있습니다.

버전별 변경 사항은 [CHANGELOG.md](CHANGELOG.md)에서 볼 수 있습니다.

t2e는 베타입니다. 문제를 발견하면 [이슈](https://github.com/NariP/t2e/issues/new/choose)로 알려 주세요. 기능 제안과 질문은 [Discussions](https://github.com/NariP/t2e/discussions)에서, 보안 문제는 [SECURITY.md](SECURITY.md)의 방법으로 받습니다.

---

<details>
<summary><strong>아키텍처 · 디렉터리 구조 · 검증 명령</strong></summary>

```mermaid
flowchart LR
    UI["React 19 Workbench"] -->|Tauri IPC| Host["Rust Host (t2e)"]
    Host --> Store["SQLite + FTS5"]
    Host --> Vault["Vault + macOS Keychain"]
    Host --> Bridge["Agent Bridge"]
    Bridge --> Runners["Claude Code, Codex, Gemini"]
    Bridge --> Models["OpenAI-compatible / Anthropic API / Ollama / LM Studio"]
    Bridge -->|Tool Request| Host
    Host -->|Approval Card| UI
    Host --> Native["Browser, Simulator & Controls"]
    Host -->|SSH| Worker["Cloud Worker (t2e-worker)"]
```

| 경로 | 역할 |
| --- | --- |
| [`desktop-ui/`](desktop-ui/) | React 19 워크벤치, 연결 가이드, 입력창 팝오버, 승인 카드 |
| [`src-tauri/`](src-tauri/) | Tauri v2 Rust 호스트, SQLite 저장소, 키체인 기반 금고, 권한, 업데이터 |
| [`connectors/`](connectors/) | `templates/`에 포함된 기본 템플릿: Mixpanel, Mixpanel 내보내기, 외부 에이전트 Pickle·Muse |
| [`marketplace/recommended.json`](marketplace/recommended.json) | `NariP/t2e-registry`에서 조직별로 설치하는 선택형 커넥터 5종의 검토 커밋, 패키지 ID, 하위 경로 |
| [`addons/`](addons/) | 크리에이티브 스튜디오, 네이티브 제어, 데스크톱 펫 등 기본 애드온 |
| [`integrations/agent-bridge/`](integrations/agent-bridge/) | CLI·API 라우팅, 프롬프트 구성, 모델별 행동 보정, 도구 호출, 실행기 이벤트 처리 |
| [`integrations/agent-desktop/`](integrations/agent-desktop/README.md) | 손쉬운 사용 권한을 통한 Mac 앱 제어 |
| [`integrations/worker/`](integrations/worker/README.md) | SSH로 연결하는 예약 루틴·애드온용 Linux 워커 |
| [`integrations/remote-client/`](integrations/remote-client/README.md) | 원격 접속용 기기 페어링 |
| [`integrations/chrome-extension/`](integrations/chrome-extension/) | `integrations/chrome-host/`의 네이티브 메시징 호스트와 연결하는 Chrome 확장 프로그램 |
| [`integrations/browser-engine/`](integrations/browser-engine/) | 연결한 Chrome의 탭을 읽고 조작하는 Playwright 기반 워커 |
| [`integrations/simulator/`](integrations/simulator/) | iOS 및 Android 시뮬레이터 제어 |
| [`integrations/mobile/`](integrations/mobile/) | 폰 화면의 서비스 워커. 화면 자체는 `desktop-ui`의 `/remote` 페이지 |
| [`integrations/telegram/`](integrations/telegram/) | Telegram 브리지 |
| [`integrations/webview/`](integrations/webview/) | 로그인 및 문의 양식 스크립트 |
| [`vendor/`](vendor/) | 버전을 고정한 에이전트, UI, 모바일, 작업 큐 키트 |

### 검증 및 패키징

| 명령어 | 용도 |
| --- | --- |
| `pnpm lint` | Biome, 아키텍처 경계, UI 가드 및 명세 검사 |
| `pnpm typecheck` | 루트, `desktop-ui`, 에이전트 브리지의 TypeScript 타입 검사 |
| `pnpm test:renderer` | `network-guard` 적용 환경에서 커맨드 계약, 렌더러 액션 및 UI 테스트 |
| `pnpm check` | 린트, 타입 검사, React Compiler 리포트 및 오프라인 테스트 |
| `pnpm package:desktop` | 로컬 `.app` 번들 빌드 |
| `pnpm package:release` | 서명 설정을 사용해 배포용 `.app`, `.dmg` 및 업데이터 파일 빌드 |
| `pnpm release:macos --repo NariP/t2e` | 배포 인증 정보로 macOS 앱 서명·공증 및 업데이트 메타데이터 준비 |

GitHub Actions의 [`release.yml`](.github/workflows/release.yml)은 `release/*` 브랜치를 푸시하면 앱을 빌드하고 서명·공증해 둡니다. 같은 커밋에 `v*` 태그를 푸시하면 빌드와 검증이 통과했는지 확인하고 그 파일을 게시합니다.

</details>

---

## 외부 서비스와 약관

t2e는 Anthropic, OpenAI, Google을 비롯한 어떤 AI 제공사와도 제휴하지 않았고, 이들의 승인이나 보증을 받은 제품이 아닙니다. Claude, Codex, Gemini 등은 각 소유자의 상표입니다.

t2e는 사용자가 직접 설치하고 로그인한 공식 CLI를 실행하거나, 사용자가 등록한 API 키로 요청을 보냅니다. 각 서비스의 계정, 요금, 사용 한도와 이용 약관 준수는 사용자의 책임입니다. 사용하기 전에 해당 서비스의 약관이 이런 사용 방식을 허용하는지 확인하세요.

---

## 라이선스 및 상표권

이 프로젝트는 **Apache-2.0** 라이선스를 따릅니다. 재배포 시 [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 포함하고, 공개 포크 또는 파생 배포 시 [TRADEMARK.md](TRADEMARK.md)의 이름·아이콘 규칙을 지켜 주세요.

[`vendor/`](vendor/)와 [`desktop-ui/vendor/`](desktop-ui/vendor/)의 Agent Kit는 같은 Apache-2.0 라이선스로 소스와 고지를 포함하고 있어 이 저장소만으로 빌드할 수 있습니다. 원본 저장소는 아직 비공개이며 나중에 공개할 예정입니다.
