import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  folder,
  ledger,
  problems,
  until,
} from "./conversation-helpers.mjs";

const git = (cwd, ...args) =>
  execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { cwd },
  );

test("/review runs a read-only first review and a cross check by the other runner on the current changes and records both in a review conversation", async (t) => {
  const app = await conversationApp(t);
  const path = await folder(app, "sample-app", { "src/app.ts": "export const total = 1;\n" });
  git(path, "init", "-q");
  git(path, "add", ".");
  git(path, "commit", "-qm", "start");
  await writeFile(join(path, "src/app.ts"), "export const total = 2;\n");
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path });
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("/review");
  await ui.shows("상호 리뷰 시작");
  await ui.choose("첫 리뷰", "Claude Code");
  await ui.choose("교차 검증", "Codex");
  await ui.click("상호 리뷰 시작");
  const calls = await until(async () => {
    const rows = await ledger(app, "review-calls.jsonl");
    return rows.length === 2 ? rows : null;
  }, "two review runs");
  assert.deepEqual(
    calls.map((c) => [c.runner, c.readOnly]),
    [
      ["claude", true],
      ["codex", true],
    ],
  );
  assert.match(calls[0].prompt, /src\/app\.ts/);
  assert.match(calls[1].prompt, /Claude finding/);
  const threads = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.equal(threads.length, 1);
  await ui.shows("Codex confirmed the Claude finding");
  assert.equal(
    execFileSync("git", ["diff", "--stat"], { cwd: path, encoding: "utf8" }).includes("src/app.ts"),
    true,
    "the review leaves the change untouched",
  );
  assert.deepEqual(problems(app), []);
});
