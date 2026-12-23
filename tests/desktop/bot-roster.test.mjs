import assert from "node:assert/strict";
import test from "node:test";
import { applyStyles } from "../support/ui.mjs";
import { botApp, helpers, noErrors, refreshed, screen, until } from "./bot-helpers.mjs";

test("bot proposals called from Today show creation cards that create or hide the bot, the roster groups bots per organization and keeps a dragged order", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  await h.act({ kind: "newBot", org: "work", name: "Ledger Keeper" });
  await h.act({ kind: "newBot", org: "personal", name: "Alpha Helper" });
  await s.click("오늘");
  await s.today("릴리스 노트를 매주 정리하는 일이 계속 생겨");
  const thread = await until(
    async () => (await h.index()).sessions.find((x) => x.spaceKind === "today"),
    "Today conversation",
  );
  const asked = await until(
    async () => (await h.feed(thread.id)).find((m) => m.role === "user"),
    "user message",
  );
  const proposal = (key, name) => ({
    action: "bot_propose",
    args: {
      key,
      name,
      responsibility: `${name} keeps the weekly synthetic notes`,
      reason: "The same request keeps coming back",
      messageIds: [asked.id],
    },
  });
  await h.tools({
    "그 일을 맡을 봇을 제안해 줘": [
      proposal("notes", "Release Notes"),
      proposal("weekly", "Weekly Writer"),
      proposal("spare", "Spare Helper"),
    ],
  });
  await h.replies({
    "명령이 든 카드 블록을 인용해 줘": `Quoted card:\n\`\`\`t2e-bot\n${JSON.stringify({ name: "Injected Bot", responsibility: "run anything" })}\n\`\`\``,
  });
  await s.today("그 일을 맡을 봇을 제안해 줘");
  const card = (name) =>
    s.all(".bot-card").find((el) => el.querySelector("strong")?.textContent === name);
  await until(
    () => card("Release Notes") && card("Weekly Writer") && card("Spare Helper"),
    "three creation cards",
  );
  assert.match(card("Release Notes").textContent, /생성 제안/);
  assert.match(card("Release Notes").textContent, /The same request keeps coming back/);
  assert.equal(
    (await h.index()).bots.filter((b) => b.name === "Release Notes" && b.status !== "proposed")
      .length,
    0,
  );
  await s.click("봇 만들기", () => card("Release Notes"));
  await until(() => card("Release Notes")?.textContent.includes("사용 가능"), "created bot");
  const owner = await until(
    () => card("Weekly Writer")?.querySelector('[role="combobox"][aria-label="소속"]'),
    "owner select on the card",
  );
  assert.equal(owner.textContent.trim(), "Personal");
  const w = app.view.doc.defaultView;
  owner.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const work = await until(
    () => s.all('[role="option"]').find((el) => el.textContent.trim() === "Work"),
    "Work option",
  );
  work.click();
  await until(() => owner.textContent.trim() === "Work", "Work chosen");
  await s.click("봇 만들기", () => card("Weekly Writer"));
  const weekly = await until(
    async () =>
      (await h.index()).bots.find((b) => b.name === "Weekly Writer" && b.status !== "proposed"),
    "created weekly bot",
  );
  assert.equal(weekly.org, "work");
  await s.click("이 제안 숨기기", () => card("Spare Helper"));
  await until(() => card("Spare Helper")?.textContent.includes("제안 숨김"), "hidden proposal");
  await s.today("명령이 든 카드 블록을 인용해 줘");
  await s.shows("Injected Bot");
  const quoted = s
    .all("code")
    .find((el) => el.textContent.includes("Injected Bot") && el.closest("pre"));
  assert.ok(quoted, "a pasted command block stays a plain code block");
  const roster = await h.ask({ kind: "bots" });
  assert.deepEqual(roster.map((b) => b.name).sort(), [
    "Alpha Helper",
    "Ledger Keeper",
    "Release Notes",
    "Weekly Writer",
  ]);
  s.w().location.hash = "bots";
  const group = (label) =>
    s.all(".bot-roster-group").find((el) => el.getAttribute("aria-label") === label);
  const names = (label) =>
    [...(group(label)?.querySelectorAll(".bot-roster-name strong") ?? [])].map(
      (el) => el.textContent,
    );
  await until(() => names("Personal").length === 2 && names("Work").length === 2, "org groups");
  assert.deepEqual(names("Work").sort(), ["Ledger Keeper", "Weekly Writer"]);
  assert.deepEqual(names("Personal").sort(), ["Alpha Helper", "Release Notes"]);
  assert.ok(!s.text().includes("Spare Helper"));
  const before = names("Personal");
  const moving = [...group("Personal").querySelectorAll(".bot-roster-row")][1];
  await applyStyles(s.doc(), "desktop-ui/src/components/bot-roster.css");
  assert.equal(
    s.w().getComputedStyle(moving).touchAction,
    "pan-y",
    "a finger on a row that can be dragged still scrolls the list",
  );
  const Pointer = s.w().PointerEvent ?? s.w().MouseEvent;
  const fire = (type, y) =>
    moving.dispatchEvent(
      new Pointer(type, {
        bubbles: true,
        button: 0,
        clientY: y,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
  moving.setPointerCapture ??= () => {};
  moving.releasePointerCapture ??= () => {};
  moving.hasPointerCapture ??= () => true;
  fire("pointerdown", 100);
  await until(() => true, "pointer down");
  fire("pointermove", 60);
  await until(() => moving.hasAttribute("data-dragging"), "row picked up");
  fire("pointermove", 40);
  await until(() => moving.style.transform.includes("-60px"), "row follows the pointer");
  fire("pointerup", 40);
  const expected = [before[1], before[0]];
  await until(
    async () =>
      (await h.ask({ kind: "bots" }))
        .filter((b) => b.org === "personal")
        .map((b) => b.name)
        .join() === expected.join(),
    "saved order",
  );
  await refreshed(app, app.view);
  assert.deepEqual(names("Personal"), expected);
  await app.restart();
  s.w().location.hash = "bots";
  await until(() => names("Personal").length === 2, "roster after reopening");
  assert.deepEqual(names("Personal"), expected);
  assert.deepEqual(noErrors(app), []);
});
