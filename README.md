<div align="center">
  <img src="public/brand/t2e-logo.webp" alt="t2e" width="160" />
  <h1>t2e (티투이)</h1>
  <p><strong>Your local-first macOS workbench for coordinating Claude Code, Codex, Gemini, and custom models side by side.</strong></p>
  <p>English | <a href="README.ko.md">한국어</a></p>
  <p><code>macOS 14+ (Apple Silicon)</code> · <code>Tauri v2</code> · <code>Rust</code> · <code>React 19</code> · <code>Apache-2.0</code></p>
</div>

---

## Quick Start

### Install on macOS (Beta)

Download the signed and notarized `.dmg` from [GitHub Releases](https://github.com/NariP/t2e/releases), drag `t2e.app` into `/Applications`, and open it. The connection guide takes you through three steps.

1. **Connect AI**\
   Select a CLI runner and connect a profile. If the guide detects an existing sign-in, you can continue with it.
2. **Display language**\
   Select English or Korean.
3. **Connect Chrome (optional)**\
   Pair a Chrome profile for browser tasks or choose **Maybe later**.

For a custom model, add a provider under **Settings → AI · Profiles**, then select it in the chat composer's model settings. For native desktop controls, grant t2e access under **System Settings → Privacy & Security → Accessibility**. In-app updates use `tauri-plugin-updater` to verify the release signature before installation.

### Install optional connectors

Open **Settings → Add-ons → Recommended**, refresh the list, and select a connector. Review its source, commit, and actions, choose the organization that will use it, then select **Install**.

The app includes Mixpanel templates. The six connectors below install separately for each organization. [The catalog](marketplace/recommended.json) pins each package ID and subdirectory to a reviewed commit of [NariP/t2e-registry](https://github.com/NariP/t2e-registry/tree/80fff4c4892685cb80c75b75694864e1909ce325/packages).

| Connector | Registry subdirectory |
| --- | --- |
| BytePlus video | `packages/byteplus-video` |
| MiniMax image and video | `packages/minimax-creative` |
| Gemini text editing | `packages/gemini-polish` |
| Mureka music | `packages/mureka-music` |
| Seedance video | `packages/seedance-video` |
| Open-Meteo forecast | `packages/weather-forecast` |

### Run from Source

On macOS 14+ (Apple Silicon), install **Node.js `>=24.12.0`**, **`pnpm@12.15.0`**, **Rust / Cargo**, and **Xcode Command Line Tools** (`swiftc`). Run these commands from the repository root.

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

- **Today and bot chats**\
  Open the Today briefing popover above the composer to see pending confirmations, running work, and open threads. In a bot chat, open the Tasks popover in the same place to check progress or expand the full task panel.
- **macOS layout**\
  The 40px overlay header aligns the window controls with the 32px action buttons. The right panel starts just below the header.
- **Parallel agents**\
  Use `/swarm` to coordinate sessions and hand work between agents. Manage routines, inbox items, journal entries, and to-dos in the same workbench.
- **Project memory and usage**\
  Search facts, preferences, and constraints with SQLite FTS5. Send context changes incrementally and inspect token use and cache hit rates with `/insights`.
- **Approvals and credentials**\
  The local Vault uses macOS Keychain and scopes credentials by organization. Approval cards bind a single-use token to a specific sensitive action, such as a send, write, or update.
- **Cloud workers**\
  Run scheduled routines and always-on add-ons with `t2e-worker` on GCP, OCI, AWS, or a custom SSH host while your Mac sleeps.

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
| [`connectors/`](connectors/) | Bundled Mixpanel and Mixpanel export templates in `templates/` |
| [`marketplace/recommended.json`](marketplace/recommended.json) | Reviewed commit, package IDs, and subdirectories for six optional connectors installed per organization from `NariP/t2e-registry` |
| [`addons/`](addons/) | Bundled add-ons including Creative Studio, native controls, and the desktop pet |
| [`integrations/agent-bridge/`](integrations/agent-bridge/) | CLI and API routing, prompt composition, model hints, tool dispatch, and runner events |
| [`integrations/agent-desktop/`](integrations/agent-desktop/README.md) | Mac app controls via Accessibility |
| [`integrations/worker/`](integrations/worker/README.md) | Linux worker for scheduled routines and add-ons over SSH |
| [`integrations/remote-client/`](integrations/remote-client/README.md) | Device pairing for remote access |
| [`integrations/chrome-extension/`](integrations/chrome-extension/) | Chrome extension paired with the native messaging host in `integrations/chrome-host/` |
| [`integrations/simulator/`](integrations/simulator/) | iOS and Android simulator controls |
| [`integrations/mobile/`](integrations/mobile/) | Mobile web app |
| [`integrations/telegram/`](integrations/telegram/) | Telegram bridge |
| [`integrations/webview/`](integrations/webview/) | Login and contact form scripts |
| [`vendor/`](vendor/) | Pinned agent, UI, mobile, and task queue kits |

### Verification & Packaging

| Command | Purpose |
| --- | --- |
| `pnpm lint` | Biome, architecture boundaries, UI guards, and spec checks |
| `pnpm typecheck` | TypeScript checks for the root project and `desktop-ui` |
| `pnpm test:renderer` | Command contracts, renderer actions, and UI tests under `network-guard` |
| `pnpm check` | Lint, type checks, React Compiler report, and offline tests |
| `pnpm package:desktop` | Build a local `.app` bundle |
| `pnpm package:release` | Build the release `.app`, `.dmg`, and updater artifacts with signing configured |
| `pnpm release:macos --repo NariP/t2e` | Prepare a signed, notarized macOS release and updater metadata with release credentials |

The GitHub Actions workflow [`release.yml`](.github/workflows/release.yml) starts on a `v*` tag push or a manual run.

</details>

---

## License & Trademark

Licensed under **Apache-2.0**. Redistributions must include [LICENSE](LICENSE), retain attributions in [NOTICE](NOTICE), and follow the branding guidelines in [TRADEMARK.md](TRADEMARK.md) for any public forks or derivative releases.
