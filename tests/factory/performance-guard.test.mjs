import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "../../scripts/performance-guard.mjs";

const rules = {
  mainThreadCommands: ["window_drag"],
  hiddenKeptScreens: 1,
  pooled: {
    "git_pool::acquire(": ["organizations/git_actions.rs"],
    "git_pool::acquire_until(": ["organizations/login.rs"],
    "git_pool::query(": ["renderer/queries.rs"],
  },
};
const rust = {
  "window.rs": [
    "#[tauri::command]",
    "pub fn window_drag() {}",
    "#[tauri::command]",
    "pub(crate) async fn save() {}",
    "#[tauri::command(async)]",
    "fn load() {}",
    "#[cfg(test)]",
    "mod tests {",
    "    #[tauri::command]",
    "    fn only_in_tests() {}",
    "}",
  ].join("\n"),
  "organizations/git_actions.rs":
    "fn push() { let _slot = crate::git_pool::acquire(); crate::git_pool::command(); }",
  "organizations/login.rs":
    "fn poll(deadline: Instant) { let _slot = crate::git_pool::acquire_until(deadline); }",
  "renderer/queries.rs": "fn list(cmd: &mut Command) { crate::git_pool::query(cmd); }",
};
const screens = { "workbench.tsx": "<section hidden={!active}>{children}</section>" };
const problems = ({ code = {}, views = {} } = {}) =>
  inspect(
    {
      rust: Object.entries({ ...rust, ...code })
        .filter(([, text]) => text !== null)
        .map(([name, text]) => ({ name, text })),
      screens: Object.entries({ ...screens, ...views }).map(([name, text]) => ({ name, text })),
    },
    rules,
  );

test("a tree that follows every rule has no problem, and test code is not read", () => {
  assert.deepEqual(problems(), []);
});

test("a command that is not async is reported unless it is a listed main-thread command", () => {
  assert.deepEqual(
    problems({ code: { "files.rs": "#[tauri::command]\npub fn read_file() {}\n" } }),
    [
      "read_file (files.rs) runs on the main thread: make the command async so files, the database and processes stay off it.",
    ],
  );
  assert.deepEqual(
    problems({ code: { "window.rs": "#[tauri::command]\npub async fn window_drag() {}\n" } }),
    [
      "window_drag no longer runs on the main thread: remove it from mainThreadCommands in scripts/performance-guard.mjs.",
    ],
  );
});

test("screens kept mounted while hidden are counted and their ceiling only goes down", () => {
  const two = '<Activity mode={mode}><Desk /></Activity><div hidden={scope !== "project"} />';
  assert.deepEqual(problems({ views: { "project-desk.tsx": two } }), [
    '3 screen(s) stay mounted while hidden, ceiling 1: workbench.tsx hidden={!active}, project-desk.tsx <Activity, project-desk.tsx hidden={scope !== "project"}',
  ]);
  assert.deepEqual(problems({ views: { "workbench.tsx": "<section hidden={!open} />" } }), [
    "0 screen(s) stay mounted while hidden, ceiling still 1: lower hiddenKeptScreens in scripts/performance-guard.mjs to 0.",
  ]);
});

test("git and gh entry points keep taking a pool slot, and a git command is never built without one", () => {
  assert.deepEqual(
    problems({
      code: {
        "organizations/git_actions.rs": "fn push() { run(); }",
        "organizations/login.rs": null,
        "renderer/queries.rs": "fn list(cmd: &mut Command) { cmd.output(); }",
      },
    }),
    [
      "organizations/git_actions.rs no longer calls git_pool::acquire(: git and gh children share the pool's slots.",
      "organizations/login.rs no longer calls git_pool::acquire_until(: git and gh children share the pool's slots.",
      "renderer/queries.rs no longer calls git_pool::query(: git and gh children share the pool's slots.",
    ],
  );
  assert.deepEqual(
    problems({
      code: {
        "artifacts/sync.rs": 'fn pull() { crate::git_pool::command().arg("pull"); }',
        "artifacts/status.rs":
          'fn status() { git_pool::query(git_pool::command().arg("status")); }',
        "artifacts/sync_tests.rs": "fn seed() { crate::git_pool::command(); }",
      },
    }),
    [
      "artifacts/sync.rs builds a git command without a pool slot: take one with git_pool::acquire() or run it with git_pool::query().",
    ],
  );
});
