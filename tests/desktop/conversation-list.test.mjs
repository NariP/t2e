import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";

async function conversation(app, space, title) {
  const { id } = await act(app, { kind: "newThread", space, title });
  await act(app, {
    kind: "localExchange",
    id,
    text: `${title} request`,
    answer: `${title} answer`,
  });
  return id;
}

test("conversations are listed under their project, found by search, archived, restored, and only archived ones are deleted", async (t) => {
  const app = await conversationApp(t);
  const alpha = await projectWith(app, "alpha-app");
  const beta = await projectWith(app, "beta-app");
  const invoice = await conversation(app, alpha.id, "Invoice export");
  const second = Math.floor(Date.now() / 1000);
  await until(() => Math.floor(Date.now() / 1000) > second, "the next second");
  const login = await conversation(app, alpha.id, "Login page copy");
  const release = await conversation(app, beta.id, "Release checklist");
  await act(app, { kind: "saveMemory", id: null, space: alpha.id, category: "note", text: "Keep" });
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  const rows = () =>
    ui
      .all(".project-nav-list details")
      .map((group) => [
        group.querySelector(".project-nav-project").textContent,
        [...group.querySelectorAll(".project-nav-session")].map((el) => el.textContent),
      ]);
  await until(() => rows().flatMap(([, list]) => list).length === 3, "three conversations");
  assert.deepEqual(rows(), [
    ["alpha-app", ["Login page copy", "Invoice export"]],
    ["beta-app", ["Release checklist"]],
  ]);
  const search = await until(
    () => view.doc.querySelector('input[aria-label="프로젝트·대화 검색"]'),
    "search",
  );
  ui.type(search, "invoice");
  await until(
    () => JSON.stringify(rows()) === JSON.stringify([["alpha-app", ["Invoice export"]]]),
    "search result",
  );
  ui.type(search, "beta");
  await until(
    () => JSON.stringify(rows()) === JSON.stringify([["beta-app", ["Release checklist"]]]),
    "project name search",
  );
  ui.type(search, "");

  await ui.click("Invoice export 보관");
  await ui.click("Release checklist 보관");
  await until(async () => {
    const archived = await ask(app, {
      kind: "threads",
      space: alpha.id,
      search: "",
      archived: true,
    });
    return archived.length === 1 && archived[0].id === invoice;
  }, "archived in the store");
  await until(
    () =>
      JSON.stringify(rows()) ===
      JSON.stringify([
        ["alpha-app", ["Login page copy"]],
        ["beta-app", []],
      ]),
    "active list without archived",
  );
  await ui.click("보관한 대화");
  await until(
    () =>
      JSON.stringify(rows()) ===
      JSON.stringify([
        ["alpha-app", ["Invoice export"]],
        ["beta-app", ["Release checklist"]],
      ]),
    "archive view",
  );
  await ui.click("Release checklist 보관 해제");
  await until(
    async () =>
      (await ask(app, { kind: "threads", space: beta.id, search: "", archived: false })).length ===
      1,
    "restored",
  );

  const select = await until(
    () =>
      ui
        .all("label.archive-session-checkbox")
        .find((el) => el.textContent.includes("Invoice export 삭제 선택"))
        ?.querySelector('[role="checkbox"]'),
    "delete checkbox",
  );
  select.click();
  await ui.click("선택 삭제 (1)");
  await ui.shows("삭제한 대화는 복원할 수 없어요");
  await ui.click("1개 삭제");
  await until(
    async () =>
      (await ask(app, { kind: "threads", space: alpha.id, search: "", archived: true })).length ===
      0,
    "deleted",
  );
  await assert.rejects(ask(app, { kind: "thread", id: invoice }), /not found/);
  assert.equal((await ask(app, { kind: "thread", id: login })).title, "Login page copy");
  assert.equal((await ask(app, { kind: "thread", id: release })).title, "Release checklist");
  assert.equal((await ask(app, { kind: "memories", space: alpha.id }))[0].text, "Keep");
  await access((await ask(app, { kind: "projects" })).find((p) => p.id === alpha.id).path);
  await ui.click("활성 대화 보기");
  await until(
    () =>
      JSON.stringify(rows()) ===
      JSON.stringify([
        ["alpha-app", ["Login page copy"]],
        ["beta-app", ["Release checklist"]],
      ]),
    "active list after delete",
  );
  assert.deepEqual(problems(app), []);
});
