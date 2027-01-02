# Security Policy · 보안 정책

t2e runs AI agents that can read your screen and files, control a browser, and send messages on your behalf, and it stores credentials in a local Vault. We take reports about these boundaries seriously.

티투이는 화면과 파일을 읽고, 브라우저를 조작하고, 사용자를 대신해 메시지를 보낼 수 있는 AI 에이전트를 실행하며, 인증 정보를 로컬 금고에 보관합니다. 이 경계에 관한 제보는 중요하게 다룹니다.

## Reporting a vulnerability · 취약점 제보

**Do not open a public issue, pull request, or discussion for a security problem.**
Report it through [GitHub private vulnerability reporting](https://github.com/NariP/t2e/security/advisories/new).

**보안 문제는 공개 이슈, PR, Discussions에 올리지 마세요.**
[GitHub 비공개 취약점 제보](https://github.com/NariP/t2e/security/advisories/new)로 알려 주세요.

Please include · 함께 적어 주세요:

- The app version and macOS version · 앱 버전과 macOS 버전
- What an attacker could do · 공격자가 할 수 있는 일
- Steps to reproduce, with synthetic data only · 재현 순서(가상의 데이터만 사용)

Never include real credentials, tokens, or private conversation content.
실제 인증 정보, 토큰, 개인 대화 내용은 넣지 마세요.

## What counts · 대상

- An action that should need approval running without it, or after it was denied · 승인이 필요한 동작이 승인 없이, 또는 거절한 뒤에 실행되는 경우
- Credentials leaving the Vault, or reaching an organization they do not belong to · 인증 정보가 금고 밖으로 나가거나 다른 조직에 전달되는 경우
- A paired phone or remote client reading or doing more than it was given · 연결한 폰이나 원격 클라이언트가 허용된 범위를 넘어 읽거나 실행하는 경우
- Content from a web page, file, or message making the agent act against the user · 웹 페이지·파일·메시지의 내용이 에이전트를 사용자에게 불리하게 움직이는 경우
- Problems in the update, signing, or add-on install path · 업데이트·서명·애드온 설치 경로의 문제

Problems in Claude Code, Codex, Gemini, or another provider's own software belong with that provider.
Claude Code, Codex, Gemini 등 제공사 소프트웨어 자체의 문제는 해당 제공사에 알려 주세요.

## What to expect · 처리

t2e is a small project in beta. Only the latest release is supported. Reports are handled on a best-effort basis with no guaranteed response time, and there is no bug bounty. We will credit you in the release notes if you would like.

티투이는 베타 단계의 작은 프로젝트입니다. 최신 릴리즈만 지원합니다. 제보는 가능한 범위에서 처리하며 응답 기한을 보장하지 않고, 포상금은 없습니다. 원하시면 릴리즈 노트에 이름을 적어 드립니다.
