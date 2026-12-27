import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { computedStyles } from "../support/ui.mjs";
import { botApp, helpers, noErrors, screen, settledRender, until } from "./bot-helpers.mjs";

test("a bot composer follows the model table, keeps sign-in in place and lets one chat differ until it is reset", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  s.doc().documentElement.lang = "ko";
  const ready = { installed: true, subscription: true };
  await writeFile(
    join(app.root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  const saveLead = async (preferred) => {
    const value =
      (await app.backend.invoke("read_profile_section", { section: "preferences" })) ?? {};
    await app.backend.invoke("write_profile_section", {
      section: "preferences",
      value: { ...value, tierRunners: { lead: preferred } },
    });
  };
  await saveLead("gemini");
  await h.act({ kind: "newBot", org: "personal", name: "Planner" });
  await app.restart();
  const pane = () => s.doc().querySelector(".bot-chat-pane");
  const runner = () => pane()?.querySelector(".provider-profile-trigger");
  const model = () => pane()?.querySelector(".composer-model-trigger")?.textContent;
  const shown = (name, label) =>
    runner()?.getAttribute("aria-label") === `실행기 선택: ${name}` && model() === label;
  const menu = async () =>
    (await until(() => runner() && !runner().disabled && runner(), "AI menu")).click();
  const runs = () => app.backend.calls.filter((c) => c.command === "workspace_run");

  await s.say(await s.openBot("Planner"), "First request");
  await until(
    () => runs().length > 0 && shown("Gemini", "지휘 · Gemini 4 Neon medium"),
    "AI from the table",
  );
  assert.ok(
    pane().querySelector(".bot-tasks-bar + .work-compose"),
    "the task button sits right above the composer",
  );
  assert.notEqual(runs().at(-1).args.manualRunner, true);
  assert.equal(runs().at(-1).args.options.model, "");
  assert.ok(!pane().querySelector('[aria-label^="실행 권한"]'), "no permission menu in a bot chat");
  assert.doesNotMatch(pane().querySelector(".work-compose-toolbar").textContent, /한도|이 대화만/);
  const modes = app.backend.calls.filter(
    (c) => c.command === "workspace_mutate" && c.args.request.kind === "permission",
  );
  assert.equal(modes.at(-1).args.request.mode, "risky");

  pane().querySelector(".composer-model-trigger").click();
  const rows = await until(() => {
    const list = [...s.doc().querySelectorAll(".bot-tier-popover li")];
    return list.length === 5 && list.map((row) => row.textContent);
  }, "model for each kind of work");
  assert.deepEqual(rows.slice(0, 2), [
    "지휘Gemini 4 Neonmedium",
    "설계지정 안 함 (대화의 AI 그대로)Gemini 4 Neonhigh",
  ]);
  assert.ok(!rows.some((row) => row.startsWith("윤문")), "polishing is not a bot's work");
  await s.shows("등급표 바꾸기");
  s.doc().dispatchEvent(
    new (s.w().KeyboardEvent)("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await until(() => !s.doc().querySelector(".bot-tier-popover"), "table closed");

  await menu();
  await s.shows("프로필 추가 · 로그인 관리…");
  assert.ok(!s.text().includes("등급표대로 되돌리기"));
  const codex = await until(
    () => s.doc().querySelector('.provider-profile-popover section[aria-label="Codex"] button'),
    "Codex profile",
  );
  codex.click();
  await until(() => shown("Codex", "지휘 · GPT-6 Sol high"), "chosen AI");

  const count = runs().length;
  await s.say(await s.openBot("Planner"), "Second request");
  await until(() => runs().length === count + 1, "second run");
  assert.equal(runs().at(-1).args.manualRunner, true);
  assert.equal(runs().at(-1).args.options.runner, "codex");
  await until(
    () => !runner()?.disabled && shown("Codex", "지휘 · GPT-6 Sol high"),
    "choice kept after sending",
  );

  await menu();
  await s.click("등급표대로 되돌리기");
  await until(() => shown("Gemini", "지휘 · Gemini 4 Neon medium"), "table again");
  assert.deepEqual(noErrors(app), []);
});

test("the project and bot composer uses the same button gap as Today", async (t) => {
  const style = await computedStyles(
    t,
    `<form class="work-compose"><div class="work-compose-toolbar compact-composebar"></div></form>
     <form class="today-composer"><div class="today-composebar compact-composebar"></div></form>`,
    "desktop-ui/src/components/chat-composer.css",
  );
  const { gap } = style(".today-composebar");
  assert.ok(gap);
  assert.equal(style(".work-compose-toolbar").gap, gap);
});

test("an asynchronous run failure appears only in the affected chat", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const planner = (await h.act({ kind: "newBot", org: "personal", name: "Planner" })).id;
  const reviewer = (await h.act({ kind: "newBot", org: "personal", name: "Reviewer" })).id;
  const { sessionId: thread } = await h.control("personal", { kind: "openChat", bot: planner });
  const { sessionId: other } = await h.control("personal", { kind: "openChat", bot: reviewer });
  await s.openBot("Planner");
  const fail = (id, reason) =>
    app.view.emit("t2e:run-error", { thread: id, request: crypto.randomUUID(), reason });
  fail(other, "unrelated failure");
  await settledRender(app.view);
  assert.ok(!s.text().includes("unrelated failure"));
  fail(thread, "saving the result failed");
  await until(() => s.text().includes("saving the result failed"), "run failure", 2500);
  assert.ok(!s.text().includes("unrelated failure"), "the other chat's failure stays out");
  await s.openBot("Reviewer");
  await until(() => s.text().includes("unrelated failure"), "other failure", 2500);
  await until(
    () => !s.text().includes("saving the result failed"),
    "the first chat's failure leaves with it",
    2500,
  );
  assert.deepEqual(noErrors(app), []);
});
