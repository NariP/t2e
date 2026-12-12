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

1. Download the signed and notarized `.dmg` from Releases and drag `t2e.app` into `/Applications`.
2. Launch **t2e** and complete onboarding with an isolated CLI profile (or add a custom API provider in Settings).
3. Built-in in-app updates via `tauri-plugin-updater` verify release signatures before replacing the app and restarting.
4. *(Optional)* Grant **Accessibility** access under **System Settings → Privacy & Security → Accessibility** if you use native desktop controls.

### Run from Source

Requires **macOS 14+**, **Node.js `>=24.12.0`**, **`pnpm@12.15.0`**, **Rust / Cargo**, and **Xcode Command Line Tools** (`swiftc`).

```sh
pnpm install
pnpm build
pnpm dev:profile
```

> `pnpm dev:profile` launches an isolated temporary profile that cleans up on exit without touching your main workspace.

---

## Supported Runners & Models

| Type | Supported Integrations | Capabilities |
| --- | --- | --- |
| **CLI Runners** | **Claude Code**, **Codex**, **Gemini** | Multiple isolated profiles per runner, per-session pinning |
| **Custom Providers** | **OpenAI-compatible**, **Anthropic API**, **Ollama**, **LM Studio** | Keychain-protected Vault credentials, prompt-cache-safe behavioral hints |

---

## Highlights

- **Multi-Agent Orchestration & Swarm Board (`/swarm`)**: Run parallel sessions, propose or refine autonomous bots, approve managed project workspaces, and hand off tasks across sessions.
- **Project Memory & Token Insights (`/insights`)**: SQLite FTS5 indexing (`fact` / `preference` / `do_not`), delta context syncing, and real-time token & cache-hit (`cacheHitRate`) tracking.
- **Local-First Security & Approval Cards**: macOS Keychain-wrapped Vault encryption, strict organization scoping, and single-use approval tokens bound to sensitive writes, sends, and updates.
- **Integrated Daily Workbench**: Unified views for Today, Journal & To-dos, Inbox, Routines, Embedded Browser & Chrome pairing, Connectors & Add-ons Studio, and an optional Desktop Pet.
- **Cloud Server Workers (`t2e-worker`)**: Bind routines and always-on add-ons to GCP, OCI, AWS connectors, or custom SSH hosts so scheduled work continues while your Mac sleeps.
- **Native macOS Experience**: Seamless macOS overlay titlebar, signed/notarized `.dmg` distribution, and cryptographic in-app auto-updates.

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
    Bridge --> Models["OpenAI / Anthropic / Ollama"]
    Bridge -->|Tool Request| Host
    Host -->|Approval Card| UI
    Host --> Native["Browser, Simulator & Controls"]
    Host -->|SSH| Worker["Cloud Worker (t2e-worker)"]
```

| Path | Responsibility |
| --- | --- |
| `desktop-ui/` | React 19 + React Compiler workbench UI, panels, and approval cards |
| `src-tauri/` | Rust Tauri v2 host, SQLite storage, Keychain vault, permissions, and updater |
| `integrations/agent-bridge/` | Prompt composition, model hints, tool dispatch, and runner event adapter |
| `integrations/worker/` | Remote `t2e-worker` runtime for scheduled routines and add-ons |
| `integrations/chrome-host/` | Native messaging bridge for paired Chrome profiles |
| `integrations/simulator/` | iOS & Android simulator control integration |
| `connectors/` & `addons/` | Built-in service templates, studio add-ons, and desktop pet |
| `vendor/` | Pinned agent, UI, mobile, and task-queue kits |

### Verification & Packaging

| Command | Purpose |
| --- | --- |
| `pnpm lint` | Biome check (`noNestedTernary` enforced), architecture boundaries, and UI guards |
| `pnpm typecheck` | TypeScript checks across root and `desktop-ui` |
| `pnpm test:renderer` | Command contracts, renderer actions, and UI unit tests under `network-guard` |
| `pnpm check` | Full lint, typecheck, React Compiler report, and offline test suite |
| `pnpm package:desktop` | Build local signed/unsigned `.app` bundle |
| `pnpm package:release` | Build release `.app`, `.dmg`, and signed updater archive artifacts |

</details>

---

## License & Trademark

Licensed under **Apache-2.0**. Redistributions must include [LICENSE](LICENSE), retain attributions in [NOTICE](NOTICE), and follow the branding guidelines in [TRADEMARK.md](TRADEMARK.md) for any public forks or derivative releases.
