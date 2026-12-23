import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openConversation } from "./addon-helpers.mjs";
import {
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  refreshed,
  runs,
  until,
} from "./conversation-helpers.mjs";

const RESUME =
  "이전 실행이 사용 한도로 중단돼 실행기를 바꿔 이어서 진행해요. 이미 끝낸 작업은 반복하지 말고, 대화 기록과 작업 기록을 확인해 남은 일을 이어서 해 주세요.";

test("when Claude hits its subscription limit the next installed runner picks up in the same conversation with the resume prompt, not the same request, and the conversation says so", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await until(
    () =>
      ui
        .all('button[aria-haspopup="dialog"]')
        .some((el) => el.getAttribute("aria-label") === "실행기 선택: Claude Code"),
    "Claude chosen",
  );
  await ui.send("Fixture exhausted subscription");
  await ui.shows("Continuing this conversation with Codex");
  await ui.shows("Alternate runner finished");
  const calls = await until(async () => {
    const rows = await runs(app);
    return rows.length === 2 ? rows : null;
  }, "both runners called");
  assert.deepEqual(
    calls.map((c) => [c.text, c.options.runner]),
    [
      ["Fixture exhausted subscription", "claude"],
      [RESUME, "codex"],
    ],
  );
  assert.equal(calls[0].thread, calls[1].thread, "the same conversation continues");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.equal((await ask(app, { kind: "thread", id: thread.id })).lastRun.runner, "codex");
  await until(
    () =>
      ui
        .all('button[aria-haspopup="dialog"]')
        .some((el) => el.getAttribute("aria-label") === "실행기 선택: Codex"),
    "the composer follows the runner that continued",
  );
  assert.deepEqual(problems(app), []);
});

test("a limited Codex ends the conversation when Gemini is installed but signed out", async (t) => {
  const app = await conversationApp(t);
  const ready = { installed: true, subscription: true };
  await writeFile(
    join(app.root, "fixture-engines.json"),
    JSON.stringify({
      nodeFound: true,
      claude: ready,
      codex: ready,
      gemini: { installed: true, subscription: false },
    }),
  );
  await checkExhaustion(app, ["Codex"]);
});

test("Claude, Codex and Gemini each reach their limit once before the conversation stops", async (t) => {
  await checkExhaustion(await conversationApp(t), ["Codex", "Gemini"]);
});

async function checkExhaustion(app, alternates) {
  const { id: project } = await projectWith(app);
  await writeFile(join(app.root, "fixture-alternate-limited"), "synthetic");
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture exhausted subscription");
  const calls = await until(async () => {
    const rows = await runs(app);
    return rows.length >= 1 + alternates.length ? rows : null;
  }, "all eligible runners called");
  assert.deepEqual(
    calls.map((c) => [c.text, c.options.runner]),
    [
      ["Fixture exhausted subscription", "claude"],
      ...alternates.map((name) => [RESUME, name.toLowerCase()]),
    ],
  );
  await until(
    () =>
      app.errors.some(
        ([command, message]) =>
          command === "workspace_run" && message === "Subscription usage limit reached.",
      ),
    "the run ends with the limit error",
  );
  await refreshed(app, view);
  assert.equal((await runs(app)).length, calls.length, "no additional runner is tried");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.ok(calls.every((call) => call.thread === thread.id));
  const feed = await ask(app, {
    kind: "messageFeed",
    id: thread.id,
    cursor: null,
    before: null,
    oldest: null,
  });
  assert.deepEqual(
    feed.messages.map((m) => [m.role, m.text]),
    [
      ["user", "Fixture exhausted subscription"],
      ...alternates.map((name) => [
        "system",
        `Subscription limit reached. Continuing this conversation with ${name}.`,
      ]),
      ["error", "Subscription usage limit reached."],
    ],
  );
  const reopened = await app.restart();
  await openConversation(reopened, "Fixture exhausted subscription");
  const again = dom(reopened);
  for (const name of alternates) await again.shows(`Continuing this conversation with ${name}`);
  await again.shows("Subscription usage limit reached.");
}
