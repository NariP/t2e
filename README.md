<div align="center">
  <img src="public/brand/t2e-logo.webp" alt="t2e" width="160" />
  <h1>t2e (티투이)</h1>
  <p><strong>Your macOS AI workbench for coordinating Claude Code, Codex, Gemini, and custom models side by side.</strong></p>
  <p>English | <a href="README.ko.md">한국어</a></p>
  <p><code>macOS 14+ (Apple Silicon)</code> · <code>Tauri v2</code> · <code>Rust</code> · <code>React 19</code> · <code>Apache-2.0</code></p>
</div>

https://github.com/user-attachments/assets/b1c0bf07-1cc1-453d-8628-684403cb6b80

---

## Quick Start

### Install on macOS (Beta)

Download the signed and notarized `.dmg` from [GitHub Releases](https://github.com/NariP/t2e/releases), drag `t2e.app` into `/Applications`, and open it. The connection guide has four steps.

1. **Connect AI**\
   The cards for Claude Code, Codex, and Gemini each show their state: a connected profile with its name and account email, **Sign in**, or **Install CLI**. Select a connected card and click **Continue**, or select a card that needs sign-in to sign in with a new isolated profile. If a CLI is not installed, the guide shows its install command and an **Install guide** link; install it and click **Check again**. To switch profiles during a chat, open the AI runner picker on the left of the composer and select a profile by its avatar.
2. **Display language**\
   Choose 한국어 or English, or click **Continue** to keep the system language. Change it later under **Connections & Settings → General → Display language**, where you can also create a language pack for another language.
3. **Connect Chrome (optional)**\
   Install the T2E extension to let the AI automate tasks in Chrome or use the current page as context. Choose **Skip** to set it up later.

   1. In step 3 or the **Chrome profiles** settings, choose your organization and select **Connect a Chrome profile**, then select the card of the profile to connect. A code with a countdown appears above the cards.
   2. If that profile does not have the extension yet, expand **How to install the extension** and use **Open in Finder** or **Copy path** for the extension package. If the path points to a `.zip` package, copy it out of the app and unzip it first.
   3. In that Chrome profile, open `chrome://extensions`, turn on **Developer mode** in the upper right, click **Load unpacked**, and select the extension folder containing `manifest.json`.
   4. Click the T2E extension icon in the Chrome toolbar and enter the code. t2e checks the connection by itself; when the profile card shows **Connected**, click **Continue**.

4. **Git profile (optional)**\
   Choose an organization, then sign in to GitHub with an isolated `gh` profile or enter a Git author name and email for that organization.

Open **Connections & Settings** at the bottom of the sidebar to switch to the **General** (display language), **Remote access**, and **Add-ons** tabs (or reopen the **T2E connection guide** if setup was closed before finishing). In the collapsed sidebar, use the gear icon. In a narrow window, open the menu at the top left first.

To use a custom model, register a provider under **Connections & Settings → AI · Profiles**, then choose the provider and model with the model and effort button in the composer.

For native desktop controls, grant t2e access under **System Settings → Privacy & Security → Accessibility**. If the permission is missing when the AI tries to control an app, the chat shows a card with **Open Accessibility Settings**. In-app updates use `tauri-plugin-updater` to verify the release signature before installation.

### Install optional connectors

Open **Connections & Settings → Add-ons**. Under **Recommended list and manual install**, refresh the list and select **Review install** on a connector. Review its source, commit, and actions, choose the **Organization to install in**, then select **Install**.

The app includes Mixpanel templates and templates for two outside agents (Pickle and Muse). The five connectors below install separately for each organization. [The catalog](marketplace/recommended.json) pins each package ID and subdirectory to a reviewed commit of [NariP/t2e-registry](https://github.com/NariP/t2e-registry/tree/80fff4c4892685cb80c75b75694864e1909ce325/packages).

| Connector | Registry subdirectory |
| --- | --- |
| BytePlus video | `packages/byteplus-video` |
| MiniMax image and video | `packages/minimax-creative` |
| Mureka music | `packages/mureka-music` |
| Seedance video | `packages/seedance-video` |
| Open-Meteo forecast | `packages/weather-forecast` |

### Run from Source

On macOS 14+ (Apple Silicon), install **Node.js `>=24.22.0`**, **`pnpm@12.15.0`**, **Rust / Cargo**, and **Xcode Command Line Tools** (`swiftc`). Run these commands from the repository root. With nvm, `nvm use` picks the version in `.nvmrc`.

```sh
pnpm install
pnpm build
pnpm dev:profile
```

`pnpm build` checks types, builds the UI, and prepares the bridges and app resources. `pnpm dev:profile` launches Tauri with an isolated temporary profile. Personal CLI sign-in is disabled in this profile, and the profile is removed on exit.

---

## Supported Runners & Models

| Type | Options | How they run |
| --- | --- | --- |
| CLI | Claude Code (`claude`), Codex (`codex`), Gemini via Antigravity (`agy`) | Keep multiple profiles separate from your terminal login and pin a profile to a session. |
| Custom API | OpenAI-compatible endpoints, Anthropic API | The chat's organization determines which provider and Vault key alias the runner can use. |
| Local model server | Ollama, LM Studio | Use the OpenAI-compatible interface and supply a Vault alias if the server requires a key. |

---

## Highlights

- **Hand work to bots**\
  Create bots with their own responsibility and memory, then call one with `@name` or hand it a job. A bot opens work chats in a project, runs several jobs at once, and reports back when they finish. Build work in a Git project happens in a dedicated worktree on a feature branch such as `feat/<name>`; follow-up tasks for the same feature continue on that branch, and merging needs your approval. A task that ends unfinished stays with the bot until it is finished or dropped. Each bot has its own level of initiative (quiet, suggest, or on its own) and a list of actions it no longer asks about.
- **Today and the inbox**\
  The Today chat shows your schedule, to-dos, and items waiting for confirmation in one place. The inbox collects notifications from Slack, Gmail, Google Calendar, Telegram, Notion, and Figma, and a bot can read the ones assigned to it and suggest to-dos.
- **Approvals inside the chat**\
  An approval card appears where the request was made and shows the reason, the real target, and the content or command first. Approve a run of steps at once with **Allow for this task**; final buttons such as publish, send, and pay always ask. Credentials stay in a local Vault protected by macOS Keychain and scoped by organization.
- **One composer**\
  Type `/` to open panels, screens, and skills, and `@` to call a bot. Messages sent during a run wait in order. Switch runner profiles from the composer and pick models from a tier table by role (`lead`, `design`, `review`, `build`, `light`, and `polish` for text polishing). When a runner hits its usage limit, the next one continues the work.
- **Meetings in a chat**\
  In Today or a project chat, mention bots and connected outside agents with `@`. With two or more, they answer the same round at once without seeing each other's replies, and the chat then posts a summary. What an outside agent says is treated as an outside opinion, not as an instruction. To connect one, ask for it by name in a chat and press Register on the card. An agent that runs as a command on this Mac has to be installed and signed in there first; when it is not, the chat says which.
- **More languages**\
  The app ships in English and Korean. For another language, pick or type it under **Display language** and the connected AI translates the app's sentences into a language pack; when it finishes, the screens, cards, errors, and the phone screen switch to it. Only the app's own sentences are sent for translation. You can also change the language or manage packs from a chat.
- **Workflows and routines**\
  Save recurring work as a workflow from a chat. Workflows support conditions, loops, questions, and code steps, and show progress as a flowchart. Routines run at a set time or interval and can check a condition first, so the AI wakes only when needed.
- **Browser and device control**\
  Agents read connected Chrome tabs in the background and type, click, upload files, and publish. The built-in browser, iOS and Android simulators, and Mac app control through Accessibility work from the same chat.
- **Continue on your phone**\
  Choose the organizations to share and pair a phone with a QR code or an 8-digit number. Continue chats, answer approval and confirmation cards, and preview results from the phone.
- **External AI connection (Poppy and remote MCP)**\
  Turn on **Connections & Settings → Remote access → External connection** to publish `/.well-known/poppy.json`, OAuth 2.1 PKCE, and `/mcp` over Tailscale Funnel (`:443`) with no extra server deployment while keeping the phone web screen private. Before turning it on for the first time, make sure HTTPS and Funnel are enabled in your Tailscale admin settings (DNS and Access Controls), then approve an external agent with an 8-digit 5-minute pairing code to work with projects and bots in the shared organizations.
- **Image, video, and music generation**\
  Register generation services from a chat and ask a bot to create. ComfyUI connects to your own computer or a server you run. Follow running jobs and results in the **Creation status** panel.
- **Tii Overlay**\
  Press `Option+Space` anywhere on the Mac to open a small capsule and ask by typing or speaking: open an app or a file, change a setting, or operate the window in front. What you ask for is carried out without a second question; it stops to ask only before an irreversible step you did not request. A request that opens one thing is remembered and opens at once the next time. Change the shortcut and manage remembered requests under **Connections & Settings → Tii Overlay**.
- **Parallel agents**\
  Use `/board` to coordinate sessions and hand work between agents. Manage journal entries and to-dos in the same workbench.
- **Project memory and usage**\
  Search facts, preferences, and constraints with SQLite FTS5, including partial matches for short and Korean phrases. Agents can search the text of past conversations, map a project's code structure, and see what a change to a symbol touches. Send context changes incrementally and inspect token use and cache hit rates with `/insights`.
- **Cloud workers**\
  Run scheduled routines and always-on add-ons with `t2e-worker` on GCP, OCI, AWS, or a custom SSH host while your Mac sleeps.

See [CHANGELOG.md](CHANGELOG.md) for changes by version.

t2e is in beta. If something does not work, [open an issue](https://github.com/NariP/t2e/issues/new/choose). Share feature ideas and questions in [Discussions](https://github.com/NariP/t2e/discussions), and report security problems as described in [SECURITY.md](SECURITY.md).

---

<details>
<summary><strong>Architecture, Directory Layout & Verification Commands</strong></summary>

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

| Path | Responsibility |
| --- | --- |
| [`desktop-ui/`](desktop-ui/) | React 19 workbench, connection guide, composer popovers, and approval cards |
| [`src-tauri/`](src-tauri/) | Tauri v2 Rust host, SQLite storage, Keychain-backed Vault, permissions, and updater |
| [`connectors/`](connectors/) | Bundled templates in `templates/`: Mixpanel, Mixpanel export, and the Pickle and Muse outside agents |
| [`marketplace/recommended.json`](marketplace/recommended.json) | Reviewed commit, package IDs, and subdirectories for five optional connectors installed per organization from `NariP/t2e-registry` |
| [`addons/`](addons/) | Bundled add-ons including Creative Studio, native controls, and the desktop pet |
| [`integrations/agent-bridge/`](integrations/agent-bridge/) | CLI and API routing, prompt composition, model hints, tool dispatch, and runner events |
| [`integrations/agent-desktop/`](integrations/agent-desktop/README.md) | Mac app controls via Accessibility |
| [`integrations/worker/`](integrations/worker/README.md) | Linux worker for scheduled routines and add-ons over SSH |
| [`integrations/remote-client/`](integrations/remote-client/README.md) | Device pairing for remote access |
| [`integrations/chrome-extension/`](integrations/chrome-extension/) | Chrome extension paired with the native messaging host in `integrations/chrome-host/` |
| [`integrations/browser-engine/`](integrations/browser-engine/) | Playwright-based worker that reads and operates the tabs of a connected Chrome |
| [`integrations/simulator/`](integrations/simulator/) | iOS and Android simulator controls |
| [`integrations/mobile/`](integrations/mobile/) | Service worker for the phone screen; the screen itself is the `/remote` page of `desktop-ui` |
| [`integrations/telegram/`](integrations/telegram/) | Telegram bridge |
| [`integrations/webview/`](integrations/webview/) | Login and contact form scripts |
| [`vendor/`](vendor/) | Pinned agent, UI, mobile, and task queue kits |

### Verification & Packaging

| Command | Purpose |
| --- | --- |
| `pnpm lint` | Biome, architecture boundaries, UI guards, and spec checks |
| `pnpm typecheck` | TypeScript checks for the root project, `desktop-ui`, and the agent bridge |
| `pnpm test:renderer` | Command contracts, renderer actions, and UI tests under `network-guard` |
| `pnpm check` | Lint, type checks, React Compiler report, and offline tests |
| `pnpm package:desktop` | Build a local `.app` bundle |
| `pnpm package:release` | Build the release `.app`, `.dmg`, and updater artifacts with signing configured |
| `pnpm release:macos --repo NariP/t2e` | Prepare a signed, notarized macOS release and updater metadata with release credentials |

The GitHub Actions workflow [`release.yml`](.github/workflows/release.yml) builds, signs, and notarizes the app when a `release/*` branch is pushed. Pushing a `v*` tag on the same commit publishes those files once the build and checks have passed.

</details>

---

## Third-Party Services and Terms

t2e is not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI, Google, or any other AI provider. Claude, Codex, Gemini, and other names are trademarks of their respective owners.

t2e runs the official CLIs that you install and sign in to yourself, or sends requests with API keys that you register. You are responsible for your accounts, costs, usage limits, and compliance with each service's terms. Check that a service's terms allow this kind of use before you rely on it.

---

## License & Trademark

Licensed under **Apache-2.0**. Redistributions must include [LICENSE](LICENSE), retain attributions in [NOTICE](NOTICE), and follow the branding guidelines in [TRADEMARK.md](TRADEMARK.md) for any public forks or derivative releases.

The Agent Kit under [`vendor/`](vendor/) and [`desktop-ui/vendor/`](desktop-ui/vendor/) is included as source with its notices under the same Apache-2.0 license, so this repository builds without anything else. Its upstream repository is still private and will be published later.
