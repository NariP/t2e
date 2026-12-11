# Mac app control (`desktop` tool)

T2E bundles Vercel Labs [agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.2.0 (Apache-2.0) so an agent can read and operate native Mac app windows through Accessibility.

## Build

`scripts/build-agent-desktop.mjs` runs as part of `pnpm build`:

1. Downloads the source archive pinned in `upstream.json` (commit and SHA-256) and refuses any other bytes.
2. Applies `ax-array-fallback.patch`. Some apps reject array reads but allow a direct attribute read; the patch retries those reads directly for every app. It has no app-specific branch.
3. Builds the CLI and its macOS helper with the upstream lockfile into `.out/agent-desktop/`, with the license and a notice.

The source and Cargo cache live under `src-tauri/target/agent-desktop`. Re-extraction only happens when the pin or the patch changes. To upgrade, review and update `upstream.json` and the patch together.

## Use

The agent calls `desktop` with `status`, then `list_windows` and `snapshot` for the app the user asked about, then acts on a returned ref (click, set_value/type, select, check/uncheck, expand/collapse, scroll) and takes a new snapshot to confirm the effect.

## Boundaries

- Headless only: no focus stealing, physical keys, clipboard, screenshots or switching to visible input.
- Refs are accepted only from the latest snapshot of the same conversation and organization. Any action clears them.
- Read-only runs, such as peer reviews, can only look.
- Security settings, Keychain and password windows are refused by name. Permissions are checked by the CLI; nothing bypasses them.
- One request at a time, a 20-second limit and 1 MB of output. A result that cannot be confirmed is reported as unknown and is not retried.
- Snapshots stay in a private (0700) folder in the app profile. No trace is recorded.

## Manual check

`Fixture.swift` is a throwaway AppKit window with one field and one button, and no network or file access. Open it to try snapshot → set_value → snapshot → click by hand.
