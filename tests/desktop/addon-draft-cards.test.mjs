import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  settledRender,
  until,
} from "./conversation-helpers.mjs";

const plan = (app, tools) =>
  writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(tools));
const library = (app, request) => app.backend.invoke("artifact_library", { request });
const originals = async (app, context, kind) =>
  (await library(app, { op: "list", context })).filter(
    (item) => item.bundle.manifest.kind === kind && item.origin === null,
  );
const cards = (view, label) => [...view.doc.querySelectorAll(`[aria-label="${label}"]`)];
const card = (view, label, index, has = '[aria-label="내용"]') =>
  until(
    () => {
      const found = cards(view, label)[index];
      return found?.querySelector(has) ? found : null;
    },
    `${label} ${index + 1}`,
  );
const button = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const rows = (root) =>
  [...root.querySelectorAll('[aria-label="내용"] dt')].map((dt) => [
    dt.textContent,
    dt.nextElementSibling.textContent,
  ]);
const changes = (root) =>
  [...root.querySelectorAll('[aria-label="바뀌는 내용"] li')].map((li) => li.textContent);
const decisions = (app, decision) =>
  app.backend.calls.filter(
    (c) => c.command === "addon_draft_decide" && c.args.decision === decision,
  );
async function openProject(app, name = "sample-app") {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click(name);
  return { view, ui };
}
const addon = (headerTitle = "Sample list") => ({
  manifest: {
    schemaVersion: 1,
    packageId: "sample-list",
    name: "Sample list",
    version: "1.0.0",
    kind: "addon",
    panels: [{ id: "list", title: "Sample list", entry: "panels/list.json" }],
    headers: [{ id: "open", title: headerTitle, panel: "list", placement: "menu" }],
    scripts: [],
  },
  files: { "panels/list.json": { type: "list", items: ["First row", "Second row"] } },
});

test("AC-23 AC-26 an add-on asked for in chat opens a preview card, closing saves nothing, Save makes one original, Export writes the package and a later change shows what differs before it is saved", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const scope = { organization: "personal", project };
  await plan(app, { "목록 애드온 만들어 줘": [{ action: "addon_draft", args: addon() }] });
  const { view, ui } = await openProject(app);

  await ui.send("목록 애드온 만들어 줘");
  const first = await card(view, "애드온 초안", 0);
  assert.match(first.textContent, /Sample list 1\.0\.0/);
  assert.match(first.textContent, /저장 전/);
  assert.deepEqual(rows(first), [
    ["화면", "Sample list"],
    ["헤더", "Sample list (메뉴)"],
  ]);
  const preview = first.querySelector('iframe[title="Sample list 미리보기"]');
  assert.ok(preview, "the panel is previewed in the card");
  assert.match(preview.getAttribute("srcdoc"), /First row/);
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.deepEqual(await ask(app, { kind: "pendingDecisions", thread: thread.id }), []);
  button(first, "닫기").click();
  await until(() => first.textContent.includes("닫았어요"), "closed card");
  assert.ok(!button(first, "저장"));
  assert.deepEqual(await originals(app, scope, "addon"), [], "closing saves nothing");

  await ui.send("목록 애드온 만들어 줘");
  const second = await card(view, "애드온 초안", 1);
  const save = button(second, "저장");
  save.click();
  save.click();
  await until(() => second.textContent.includes("원본으로 저장했어요"), "saved card");
  assert.equal(decisions(app, "save").length, 1, "a double click saves once");
  assert.deepEqual(decisions(app, "save")[0].args.context, { org: "personal", projectId: project });
  const saved = await originals(app, scope, "addon");
  assert.equal(saved.length, 1, "exactly one original is made");
  assert.deepEqual(saved[0].bundle, addon());
  assert.ok(!button(second, "애드온 설치 열기"), "install is offered after export");
  button(second, "내보내기").click();
  const exported = await until(
    () => second.textContent.match(/내보낸 폴더: (.+?)$/m)?.[1],
    "exported folder",
  );
  const written = JSON.parse(await readFile(join(exported.trim(), "artifact.json"), "utf8"));
  assert.equal(written.headers[0].title, "Sample list");
  assert.ok(button(second, "애드온 설치 열기"));

  await plan(app, {
    "메뉴 이름을 Reading list로 바꿔 줘": [
      { action: "addon_draft", args: { artifactId: saved[0].id, ...addon("Reading list") } },
    ],
  });
  await ui.send("메뉴 이름을 Reading list로 바꿔 줘");
  const third = await card(view, "애드온 초안", 2);
  assert.match(third.textContent, /‘Sample list’ 원본\(판 1\)을 고쳐요/);
  assert.deepEqual(changes(third), ["헤더 변경"]);
  assert.deepEqual(rows(third)[1], ["헤더", "Reading list (메뉴)"]);
  assert.equal(
    (await originals(app, scope, "addon"))[0].bundle.manifest.headers[0].title,
    "Sample list",
    "the original keeps its name until the change is saved",
  );
  button(third, "저장").click();
  await until(() => third.textContent.includes("원본에 반영했어요"), "revised card");
  const revised = await originals(app, scope, "addon");
  assert.equal(revised.length, 1);
  assert.equal(revised[0].id, saved[0].id);
  assert.equal(revised[0].revision, 2);
  assert.equal(revised[0].bundle.manifest.headers[0].title, "Reading list");
  assert.equal(
    JSON.parse(await readFile(join(exported.trim(), "artifact.json"), "utf8")).headers[0].title,
    "Sample list",
    "the exported copy keeps the old name until it is exported again",
  );
  button(third, "내보내기").click();
  await until(() => third.textContent.includes("내보낸 폴더:"), "exported again");
  assert.equal(
    JSON.parse(await readFile(join(exported.trim(), "artifact.json"), "utf8")).headers[0].title,
    "Reading list",
  );
  button(third, "애드온 설치 열기").click();
  await until(
    () =>
      [...view.doc.querySelectorAll('[role="tab"][aria-selected="true"]')].some(
        (tab) => tab.textContent.trim() === "애드온",
      ),
    "add-on settings",
  );
  assert.deepEqual(problems(app), []);
});

test("AC-44 a workflow and a script made in chat become one original each, and naming them in a new conversation shows the change on a card and edits the same originals", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const scope = { organization: "personal", project };
  const made = (kind, name, steps) => ({
    manifest: {
      schemaVersion: 1,
      packageId: name.toLowerCase(),
      name,
      version: "1.0.0",
      kind,
      steps,
    },
  });
  await plan(app, {
    "주간 보고 워크플로 만들어 줘": [
      { action: "addon_draft", args: made("workflow", "Weekly", ["Collect", "Summarize"]) },
    ],
    "정리 스크립트 만들어 줘": [
      { action: "addon_draft", args: made("script", "Tidy", ["Sort the notes"]) },
    ],
  });
  const { view, ui } = await openProject(app);
  await ui.send("주간 보고 워크플로 만들어 줘");
  const workflow = await card(view, "워크플로 초안", 0);
  assert.deepEqual(rows(workflow), [
    ["1단계", "Collect"],
    ["2단계", "Summarize"],
  ]);
  button(workflow, "저장").click();
  await until(() => workflow.textContent.includes("원본으로 저장했어요"), "saved workflow");
  await ui.send("정리 스크립트 만들어 줘");
  const script = await card(view, "스크립트 초안", 0);
  button(script, "저장").click();
  await until(() => script.textContent.includes("원본으로 저장했어요"), "saved script");
  const [flow] = await originals(app, scope, "workflow");
  const [tidy] = await originals(app, scope, "script");
  assert.ok(flow && tidy);
  button(workflow, "내보내기").click();
  const folder = (
    await until(() => workflow.textContent.match(/내보낸 폴더: (.+?)$/m)?.[1], "exported workflow")
  ).trim();
  assert.ok(!button(workflow, "애드온 설치 열기"), "only add-ons offer install");
  assert.deepEqual(JSON.parse(await readFile(join(folder, "artifact.json"), "utf8")).steps, [
    "Collect",
    "Summarize",
  ]);

  await plan(app, {
    "Weekly에 검토 단계를 넣고 Tidy는 날짜순으로 바꿔 줘": [
      { action: "addon_draft", args: {} },
      {
        action: "addon_draft",
        args: {
          artifactId: flow.id,
          ...made("workflow", "Weekly", ["Collect", "Review", "Summarize"]),
        },
      },
      {
        action: "addon_draft",
        args: { artifactId: tidy.id, ...made("script", "Tidy", ["Sort the notes by date"]) },
      },
    ],
  });
  await ui.click("새 대화");
  await ui.send("Weekly에 검토 단계를 넣고 Tidy는 날짜순으로 바꿔 줘");
  const editing = (label) =>
    until(
      () => cards(view, label).find((found) => found.textContent.includes("고쳐요")),
      `${label} revision`,
    );
  const flowEdit = await editing("워크플로 초안");
  const tidyEdit = await editing("스크립트 초안");
  assert.deepEqual(changes(flowEdit), ["단계 변경"]);
  assert.deepEqual(
    rows(flowEdit).map((r) => r[1]),
    ["Collect", "Review", "Summarize"],
  );
  assert.deepEqual(rows(tidyEdit), [["1단계", "Sort the notes by date"]]);
  button(flowEdit, "저장").click();
  await until(() => flowEdit.textContent.includes("원본에 반영했어요"), "revised workflow");
  button(tidyEdit, "저장").click();
  await until(() => tidyEdit.textContent.includes("원본에 반영했어요"), "revised script");
  const flows = await originals(app, scope, "workflow");
  const scripts = await originals(app, scope, "script");
  assert.deepEqual(
    [flows.length, flows[0].id, flows[0].revision, scripts.length, scripts[0].id],
    [1, flow.id, 2, 1, tidy.id],
    "the same two originals were edited",
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(folder, "artifact.json"), "utf8")).steps,
    ["Collect", "Summarize"],
    "the first export keeps the old steps",
  );
  button(flowEdit, "내보내기").click();
  await until(() => flowEdit.textContent.includes("내보낸 폴더:"), "exported again");
  assert.deepEqual(JSON.parse(await readFile(join(folder, "artifact.json"), "utf8")).steps, [
    "Collect",
    "Review",
    "Summarize",
  ]);
  assert.deepEqual(problems(app), []);
});

test("AC-48 a personal workflow is shared with a company project only after Share on the confirmation card, that project then edits the same original, and a project outside the shared scope is refused", async (t) => {
  const app = await conversationApp(t);
  const { id: mine } = await projectWith(app, "sample-app", "personal");
  const { id: marketing } = await projectWith(app, "marketing", "company");
  const { id: other } = await projectWith(app, "research", "company");
  const report = (steps) => ({
    manifest: {
      schemaVersion: 1,
      packageId: "report",
      name: "Report",
      version: "1.0.0",
      kind: "workflow",
      steps,
    },
  });
  const owner = { organization: "personal", project: mine };
  const made = await library(app, {
    op: "create",
    requestId: "8f9f7b8c-2a55-4f37-9d3c-3d1f3c9f0a01",
    bundle: { ...report(["Collect"]), files: {} },
    context: owner,
  });
  await plan(app, {
    "Report를 마케팅 프로젝트에 공유해 줘": [
      {
        action: "artifact_share",
        args: { artifactId: made.id, targets: [{ org: "company", project: marketing }] },
      },
    ],
  });
  const { view, ui } = await openProject(app);
  await ui.send("Report를 마케팅 프로젝트에 공유해 줘");
  const confirm = await until(() => {
    const found = cards(view, "작업 확인")[0];
    return found && button(found, "공유") ? found : null;
  }, "share confirmation");
  assert.match(confirm.textContent, /‘Report’ 공유/);
  assert.match(confirm.textContent, /복사본은 만들지 않아요/);
  assert.match(confirm.textContent, /Company/);
  assert.deepEqual((await library(app, { op: "get", id: made.id, context: owner })).grants, []);
  button(confirm, "공유").click();
  await until(() => confirm.textContent.includes("공유했어요"), "shared");
  const shared = await library(app, { op: "get", id: made.id, context: owner });
  assert.deepEqual(shared.grants, [{ org: "company", projectId: marketing }]);

  await plan(app, {
    "Report에 열 추가 단계를 넣어 줘": [
      {
        action: "addon_draft",
        args: { artifactId: made.id, ...report(["Collect", "Add the column"]) },
      },
    ],
  });
  await ui.openProjects();
  await ui.click("marketing");
  await ui.send("Report에 열 추가 단계를 넣어 줘");
  const edit = await card(view, "워크플로 초안", 0);
  assert.deepEqual(changes(edit), ["단계 변경"]);
  button(edit, "저장").click();
  await until(() => edit.textContent.includes("원본에 반영했어요"), "edited through the share");
  const after = await library(app, { op: "get", id: made.id, context: owner });
  assert.deepEqual(after.bundle.manifest.steps, ["Collect", "Add the column"]);
  assert.equal(after.revision, shared.revision + 1, "the same original was edited once");
  assert.equal(
    (await library(app, { op: "list", context: owner })).length,
    1,
    "nothing was copied",
  );

  await ui.openProjects();
  await ui.click("research");
  await ui.send("Report에 열 추가 단계를 넣어 줘");
  await ui.shows("Local runner response");
  await ui.shows(
    "addon_draft: That package is not an original you can change in this conversation.",
  );
  await settledRender(view);
  assert.equal(
    view.doc.querySelectorAll('[aria-label$=" 초안"]').length,
    0,
    "no draft card outside the shared scope",
  );
  const same = await library(app, { op: "get", id: made.id, context: owner });
  assert.deepEqual(
    [same.revision, same.bundle.manifest.steps],
    [after.revision, after.bundle.manifest.steps],
  );
  assert.equal((await library(app, { op: "list", context: owner })).length, 1);
  assert.ok(other);
});

test("an unknown draft id says it cannot be found and a block with extra fields stays plain code", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "없는 초안 보여 줘": '```t2e-addon-draft\n{"id":"missing-draft"}\n```',
      "이상한 초안 보여 줘": '```t2e-addon-draft\n{"id":"missing-draft","name":"x"}\n```',
    }),
  );
  const { view, ui } = await openProject(app);
  await ui.send("없는 초안 보여 줘");
  const missing = await card(view, "제작물 초안", 0, '[role="alert"]');
  assert.match(missing.querySelector('[role="alert"]').textContent, /^초안을 불러오지 못했어요\./);
  assert.ok(!button(missing, "저장"));
  await ui.send("이상한 초안 보여 줘");
  await until(
    () => [...view.doc.querySelectorAll("pre")].find((el) => el.textContent.includes('"name":"x"')),
    "plain code block",
  );
  assert.equal(cards(view, "제작물 초안").length, 1);
  assert.ok(act);
});
