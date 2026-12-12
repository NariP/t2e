<div align="center">
  <img src="public/brand/t2e-logo.webp" alt="t2e" width="160" />
  <h1>t2e (티투이)</h1>
  <p><strong>Claude Code · Codex · Gemini · 커스텀 모델을 하나의 창에서 조율하는 로컬 우선 macOS AI 워크벤치</strong></p>
  <p><a href="README.md">English</a> | 한국어</p>
  <p><code>macOS 14+ (Apple Silicon)</code> · <code>Tauri v2</code> · <code>Rust</code> · <code>React 19</code> · <code>Apache-2.0</code></p>
</div>

---

## 빠른 시작

### macOS 앱 설치 (Beta)

1. Releases에서 서명·공증된 `.dmg`를 내려받아 `t2e.app`을 `/Applications`로 옮겨 실행합니다.
2. 첫 실행 가이드에서 사용할 AI 실행기의 격리 프로필을 연결하거나, 설정에서 커스텀 API 프로바이더를 등록합니다.
3. 이후 업데이트는 내장된 `tauri-plugin-updater`가 서명을 검증한 뒤 앱 안에서 교체 및 재시작까지 처리합니다.
4. *(선택)* 데스크톱 화면 제어 기능을 사용할 경우 **시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용**에서 접근을 허용해 주세요.

### 소스에서 실행

**macOS 14+**, **Node.js `>=24.12.0`**, **`pnpm@12.15.0`**, **Rust / Cargo**, **Xcode Command Line Tools**(`swiftc`)가 필요합니다.

```sh
pnpm install
pnpm build
pnpm dev:profile
```

> `pnpm dev:profile`은 기본 작업 공간을 건드리지 않고 종료 시 정리되는 임시 격리 프로필 창을 엽니다.

---

## 지원 실행기 및 모델

| 구분 | 지원 연동 | 주요 기능 |
| --- | --- | --- |
| **CLI 실행기** | **Claude Code**, **Codex**, **Gemini** | 실행기별 다중 격리 프로필 전환, 대화별 프로필 고정 |
| **커스텀 프로바이더** | **OpenAI 호환**, **Anthropic API**, **Ollama**, **LM Studio** | Keychain 기반 금고 인증, Prompt Cache 친화적 정적 행동 보정 |

---

## 주요 특징

- **멀티 에이전트 오케스트레이션 & Swarm Board (`/swarm`)**: 병렬 세션을 운영하고, 봇 생성·책임 변경 제안 및 작업용 프로젝트 생성을 승인 카드로 검토하며 작업을 넘길 수 있습니다.
- **프로젝트 기억 & 토큰 인사이트 (`/insights`)**: SQLite FTS5 기반 기억 인덱싱(`fact` / `preference` / `do_not`), 델타 컨텍스트 동기화, 실시간 토큰·캐시 적중률(`cacheHitRate`) 추적.
- **로컬 우선 보안 & 단일 승인 경계**: macOS Keychain 래핑 금고(Vault) 암호화, 조직 단위 데이터·시크릿 격리, 민감한 쓰기·전송·업데이트에 대한 일회성 승인 토큰 검증.
- **통합 데일리 워크벤치**: 오늘(Today), 일지·할 일(Journal), 알림함(Inbox), 루틴, 내장 브라우저 및 Chrome 페어링, 커넥터·애드온 스튜디오, 데스크톱 펫 제공.
- **클라우드 서버 워커 (`t2e-worker`)**: GCP · OCI · AWS 커넥터 또는 SSH 호스트를 연결해 Mac이 잠든 상태에서도 루틴과 상시 애드온을 이어서 실행합니다.
- **네이티브 macOS 완성도**: 코덱스 스타일 오버레이 타이틀바, 서명·공증된 `.dmg` 배포, 서명 검증 기반 인앱 자동 업데이트 지원.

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
    Bridge --> Models["OpenAI / Anthropic / Ollama"]
    Bridge -->|Tool Request| Host
    Host -->|Approval Card| UI
    Host --> Native["Browser, Simulator & Controls"]
    Host -->|SSH| Worker["Cloud Worker (t2e-worker)"]
```

| 경로 | 역할 |
| --- | --- |
| `desktop-ui/` | React 19 + React Compiler 기반 워크벤치 UI, 패널, 승인 카드 |
| `src-tauri/` | Rust Tauri v2 호스트, SQLite 저장소, Keychain 금고, 권한 및 업데이터 |
| `integrations/agent-bridge/` | 프롬프트 조립, 모델 힌트, 도구 호출 및 실행기 이벤트 어댑터 |
| `integrations/worker/` | 원격 서버에서 루틴·애드온을 실행하는 `t2e-worker` |
| `integrations/chrome-host/` | Chrome 페어링용 Native Messaging 호스트 |
| `integrations/simulator/` | iOS · Android 시뮬레이터 제어 브리지 |
| `connectors/` & `addons/` | 서비스 커넥터 템플릿, 스튜디오 애드온, 데스크톱 펫 |
| `vendor/` | 버전 고정된 에이전트·UI·모바일·작업 큐 키트 |

### 검증 및 패키징

| 명령어 | 용도 |
| --- | --- |
| `pnpm lint` | Biome(`noNestedTernary` 에러 적용), 아키텍처 경계 및 UI 가드 검사 |
| `pnpm typecheck` | 루트 및 `desktop-ui` TypeScript 정적 타입 검사 |
| `pnpm test:renderer` | `network-guard` 하 커맨드 계약·렌더러 액션·UI 단위 테스트 |
| `pnpm check` | 린트, 타입 검사, React Compiler 리포트 및 오프라인 테스트 일괄 실행 |
| `pnpm package:desktop` | 로컬 `.app` 번들 빌드 |
| `pnpm package:release` | 릴리즈용 `.app`, `.dmg` 및 서명된 업데이터 아카이브 생성 |

</details>

---

## 라이선스 및 상표권

이 프로젝트는 **Apache-2.0** 라이선스를 따릅니다. 재배포 시 [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 포함하고, 공개 포크 또는 파생 배포 시 [TRADEMARK.md](TRADEMARK.md)의 이름·아이콘 규칙을 지켜 주세요.
