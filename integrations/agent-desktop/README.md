# Mac app control (`desktop` tool)

T2E bundles Vercel Labs [agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.2.0 (Apache-2.0) so an agent can read and operate native Mac app windows through Accessibility.

## Build

`pnpm build:agent-desktop` builds the bundle directly and also runs as part of `pnpm build`:

1. Downloads the source archive pinned in `upstream.json` (commit and SHA-256) and refuses any other bytes.
2. Applies the generic AX array read fallback, the in-process daemon with AXObserver, and visible-row reads for long lists.
3. Builds the CLI and its macOS helper with the upstream lockfile into `.out/agent-desktop/`, with the license and a notice.

The source and Cargo cache live under `src-tauri/target/agent-desktop`. Re-extraction only happens when the pin or a patch changes. The generated `THIRD_PARTY_NOTICES` records the upstream commit and each patch digest.

## Use

Start with `status`, then use `list_windows` and `snapshot` for the requested app. `find` and `open` answer from the Mac file index and open a file, a folder or a System Settings pane without operating Finder, and `launch` starts an app. `run` executes one shell, AppleScript or JXA script without a terminal, stops it after 20 seconds by default (60 at most) and caps its output. Mutations return a `postObservation` with fresh refs. A conversation’s headless daemon waits for AX notifications before taking the post-action snapshot. Up to 16 notification summaries from recently controlled apps are returned on the next tool call as `eventsSinceLastCall`.

## Long lists

A table or outline with 40 or more children is read through `AXVisibleRows`: rows scrolled out of view are skipped, the others keep their native index, and `children_count` reports the full length. The search for an open menu after an action skips the same rows. A list that cannot say what is visible is read whole.

## Boundaries

- Headless by default: no clipboard or screenshots, and a failed action never switches to visible input. `press` sends a key only to the window of its ref, without bringing it forward. `double_click` is the one action that brings a window forward and moves the pointer.
- Refs stay inside the conversation and organization that received them. A delivered action invalidates the old refs.
- Read-only runs, such as peer reviews, can only look.
- The app name and bundle ID checks also apply to observed apps. The CLI checks Accessibility permission.
- One request per conversation at a time, with a 35-second deadline and a 4 MiB response limit. If the daemon stops answering, the result is reported as unknown and the request is never sent again.
- Snapshots stay in a private (0700) folder in the app profile. No trace is recorded.

## Manual check

`Fixture.swift` is a throwaway AppKit window with one field and one button, and no network or file access. Open it to try snapshot → set_value → snapshot → click by hand.
