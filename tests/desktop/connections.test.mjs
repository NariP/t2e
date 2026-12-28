import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { serviceBundle } from "../../desktop-ui/src/features/artifacts/author.ts";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const orgs = [
  { id: "personal", name: "Personal", color: "#487b69" },
  { id: "company-a", name: "Company A", color: "#5971a7" },
  { id: "company-b", name: "Company B", color: "#ad714c" },
];
const directory = (extra = {}) => ({
  current: "company-a",
  organizations: orgs,
  accounts: [],
  connectorBindings: [],
  defaults: [],
  ...extra,
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const calls = (app, name) => plain(app.backend.calls.filter((c) => c.command === name));

async function connectionsApp(t, sections = {}) {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory(), ...sections },
  });
  app.view.doc.documentElement.lang = "ko";
  return { app, view: app.view, h: ui(app.view) };
}
async function page(view, h, name) {
  h.key(await view.button("더 보기"), "Enter");
  (await view.find(() => h.byText('[role="menuitem"]', name), `${name} menu item`)).click();
  await view.find(() => !h.byText('[role="menuitem"]', name), `${name} menu closed`);
}
const connectorRows = (view) =>
  [...view.doc.querySelectorAll(".connector-rows article strong")].map((el) =>
    el.textContent.trim(),
  );
async function send(view, text) {
  const box = await view.find(() => view.doc.querySelector("textarea"), "composer");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("요청 보내기");
}
function pick(view, input, name, text) {
  const w = view.doc.defaultView;
  const file = new w.File([text], name, { type: "application/json" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new w.Event("change", { bubbles: true }));
}

test("F08-07 a web tool added on the connectors page is saved by the host and stays in the list after restart", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  await page(view, h, "커넥터");
  await view.find(() => connectorRows(view).includes("GitHub"), "built-in connectors");
  await view.click("추가");
  const dialog = await view.find(() => view.doc.querySelector('[role="dialog"]'), "add dialog");
  const set = (label, value) => {
    const input = dialog.querySelector(`input[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
    input.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  };
  set("서비스 이름", "Team wiki");
  set("웹 주소", "https://wiki.example.invalid/home");
  await view.click("저장");
  await view.find(() => connectorRows(view).includes("Team wiki"), "own connector listed");
  assert.deepEqual(
    calls(app, "add_connector").map((c) => c.args),
    [{ name: "Team wiki", url: "https://wiki.example.invalid/home" }],
  );
  const reopened = await app.restart();
  reopened.doc.documentElement.lang = "ko";
  await page(reopened, ui(reopened), "커넥터");
  await reopened.find(() => connectorRows(reopened).includes("Team wiki"), "kept after restart");
});

test("F08-08 a connector JSON file is validated before registration, an invalid file registers nothing, and a valid one is listed only for its organization", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  await page(view, h, "커넥터");
  await view.click("정의 가져오기");
  const dialog = await view.find(() => view.doc.querySelector('[role="dialog"]'), "import dialog");
  const input = dialog.querySelector('input[type="file"][aria-label="커넥터 정의 파일"]');
  pick(
    view,
    input,
    "bad.json",
    JSON.stringify({ schemaVersion: 1, connectors: [{ id: "bad", name: "Bad" }] }),
  );
  const alert = await view.find(() => dialog.querySelector('[role="alert"]'), "invalid file");
  assert.ok(!/Error|missing field|`/.test(alert.textContent), alert.textContent);
  const register = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent === "선택한 정의 등록",
  );
  assert.equal(register.disabled, true);
  const definition = JSON.stringify({
    schemaVersion: 1,
    connectors: [
      {
        id: "synthetic-wiki",
        name: "Synthetic Wiki",
        adapter: "browser",
        url: "https://wiki.example.invalid/",
        capabilities: ["브라우저 열기"],
        org: "company-a",
      },
    ],
  });
  pick(view, input, "wiki.json", definition);
  await view.find(() => dialog.textContent.includes("Synthetic Wiki"), "preview");
  assert.ok(dialog.textContent.includes("https://wiki.example.invalid/"));
  assert.equal(calls(app, "import_connectors").length, 0);
  await view.click("선택한 정의 등록");
  await view.find(() => connectorRows(view).includes("Synthetic Wiki"), "registered");
  assert.deepEqual(
    calls(app, "validate_connectors").map((c) => c.args.definition.length > 0),
    [true, true],
  );
  assert.deepEqual(
    calls(app, "import_connectors").map((c) => c.args),
    [{ definition }],
  );
  const tag = await view.find(
    () => view.doc.querySelector('[role="combobox"][aria-label="조직 태그"]'),
    "organization select",
  );
  h.key(tag, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Company B"), "Company B")).click();
  await view.find(() => !connectorRows(view).includes("Synthetic Wiki"), "hidden in Company B");
  assert.ok(connectorRows(view).includes("GitHub"));
});

test("F08-09 a GitHub CLI account in the vault looks up repositories through its organization's resource connector", async (t) => {
  const { app } = await connectionsApp(t);
  const installed = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "company-a" },
      bundle: serviceBundle("githubResources"),
    },
  });
  await app.backend.invoke("vault_control", { action: "initialize" });
  const account = crypto.randomUUID();
  const secretRef = crypto.randomUUID();
  await app.backend.invoke("store_key", { id: secretRef, value: "work-fixture" });
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: directory({
      accounts: [
        {
          id: account,
          owner: "company-a",
          scope: ["company-a"],
          label: "Work GitHub",
          service: "github",
          kind: "api-key",
          connectionKind: "cli",
          secretRef,
        },
      ],
      connectorBindings: [
        {
          connectorId: installed.id,
          organization: "company-a",
          origin: new URL(serviceBundle("githubResources").manifest.baseUrl).origin,
          service: "github",
        },
      ],
    }),
  });
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  const h = ui(view);
  await page(view, h, "계정·금고");
  await view.click("Work GitHub 관리");
  await view.click("계정으로 조회");
  const card = await view.find(
    () =>
      [...view.doc.querySelectorAll(".vault-accounts article")].find((a) =>
        a.textContent.includes("octo/work"),
      ),
    "repository row",
  );
  assert.ok(card.textContent.includes("조회 확인"));
  const used = (await readFile(join(app.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    used.map((c) => [c.method, c.account]),
    [["CLI-GITHUB", secretRef]],
  );
  const run = calls(app, "run_artifact_action").at(-1).args.call;
  assert.deepEqual(
    [run.id, run.action, run.account, run.context],
    [installed.id, "github", account, { org: "company-a" }],
  );
});

test("F08-12 the Figma account page checks each runner's Figma MCP sign-in, signs in only the chosen runner and registers Figma for Claude Code before its sign-in", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  await page(view, h, "계정·금고");
  await view.click("로그인 관리");
  const service = await view.find(
    () => view.doc.querySelector('[role="combobox"][aria-label="서비스 선택"]'),
    "service select",
  );
  h.key(service, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Figma"), "Figma option")).click();
  const box = await view.find(() => view.doc.querySelector(".figma-connection"), "Figma box");
  const geminiRow = [...box.querySelectorAll(".figma-provider")].find((r) =>
    r.textContent.includes("Gemini"),
  );
  assert.ok(!geminiRow?.querySelector("button:not(:disabled)"));
  await view.click("연결 상태 확인");
  const rows = () =>
    [...box.querySelectorAll(".figma-provider")].map((r) =>
      r.textContent.replace("로그인", "").trim(),
    );
  await view.find(() => rows().some((r) => r.includes("미등록")), "status");
  const before = calls(app, "mcp_connections").length;
  const codex = [...box.querySelectorAll(".figma-provider")].find((r) =>
    r.textContent.includes("Codex"),
  );
  codex.querySelector("button").click();
  await view.find(() => codex.textContent.includes("로그인 확인 · 도구 호출 미검증"), "signed in");
  assert.ok(
    rows()
      .find((r) => r.includes("Claude"))
      .includes("미등록"),
  );
  const ops = calls(app, "mcp_connections")
    .slice(before)
    .map((c) => [c.args.runner, c.args.operation.kind, c.args.operation.id]);
  assert.deepEqual(ops, [
    ["codex", "presetLogin", "figma"],
    ["claude", "presetStatus", "figma"],
    ["codex", "presetStatus", "figma"],
  ]);
  const mark = calls(app, "mcp_connections").length;
  const claude = [...box.querySelectorAll(".figma-provider")].find((r) =>
    r.textContent.includes("Claude"),
  );
  claude.querySelector("button").click();
  await view.find(() => claude.textContent.includes("연결 확인"), "Claude signed in");
  assert.ok(codex.textContent.includes("로그인 확인 · 도구 호출 미검증"));
  assert.deepEqual(
    calls(app, "mcp_connections")
      .slice(mark)
      .map((c) => [c.args.runner, c.args.operation.kind, c.args.operation.id]),
    [
      ["claude", "presetLogin", "figma"],
      ["claude", "presetStatus", "figma"],
      ["codex", "presetStatus", "figma"],
    ],
  );
  const settings = JSON.parse(await readFile(join(app.root, "fixture-claude.json"), "utf8"));
  assert.deepEqual(settings.mcpServers.figma, { type: "http", url: "https://mcp.figma.com/mcp" });
  assert.deepEqual(Object.keys(settings.mcpServers).sort(), ["figma", "local", "notes"]);
});

test("F08-12 a Figma connection that Claude Code has registered but not signed in shows as needing sign-in", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  await writeFile(
    join(app.root, "fixture-claude.json"),
    JSON.stringify({ mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } } }),
  );
  await page(view, h, "계정·금고");
  await view.click("로그인 관리");
  const service = await view.find(
    () => view.doc.querySelector('[role="combobox"][aria-label="서비스 선택"]'),
    "service select",
  );
  h.key(service, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Figma"), "Figma option")).click();
  const box = await view.find(() => view.doc.querySelector(".figma-connection"), "Figma box");
  const geminiRow = [...box.querySelectorAll(".figma-provider")].find((r) =>
    r.textContent.includes("Gemini"),
  );
  assert.ok(!geminiRow?.querySelector("button:not(:disabled)"));
  await view.click("연결 상태 확인");
  const row = (name) =>
    [...box.querySelectorAll(".figma-provider")].find((r) => r.textContent.includes(name));
  await view.find(() => row("Claude").querySelector("span").textContent === "로그인 필요", "state");
  assert.equal(row("Codex").querySelector("span").textContent, "미등록");
});

test("F08-13 the MCP panel lists the runner's MCP servers with their checked sign-in state, signs in the chosen server and shows it connected after the sign-in window is closed", async (t) => {
  const { app, view } = await connectionsApp(t);
  const folder = join(app.root, "projects", "mcp");
  await mkdir(folder, { recursive: true });
  const { id: project } = await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "company-a", path: folder },
  });
  const reopened = await app.restart();
  reopened.doc.documentElement.lang = "ko";
  await send(reopened, "/mcp");
  const panel = await reopened.find(() => reopened.doc.querySelector(".mcp-panel"), "MCP panel");
  await reopened.find(() => panel.textContent.includes("notes"), "server list");
  const server = (name) =>
    [...panel.querySelectorAll(".mcp-server-list li")].find(
      (li) => li.querySelector("strong")?.textContent === name,
    );
  const row = server("notes");
  assert.ok(row.textContent.includes("로그인 필요"), row.textContent);
  assert.equal(row.querySelector("button").textContent, "로그인");
  const local = server("local");
  assert.ok(local.textContent.includes("상태 확인 필요"));
  assert.ok(!local.querySelector("button"));
  assert.ok(!panel.textContent.includes("fixture-credential"));
  const asked = calls(app, "mcp_connections").map((c) => c.args);
  assert.ok(asked.every((a) => a.runner === "claude"));
  assert.deepEqual(asked.at(-2).operation, { kind: "list" });
  assert.deepEqual(asked.at(-1).operation, {
    kind: "status",
    name: "notes",
    url: "https://notes.example.invalid/mcp",
  });
  assert.ok(asked.every((a) => a.operation.name !== "local"));
  row.querySelector("button").click();
  await reopened.find(() => calls(app, "mcp_login").length === 1, "login request");
  assert.deepEqual(calls(app, "mcp_login")[0].args, { projectId: project, server: "notes" });
  await reopened.find(
    () => panel.querySelector(".mcp-auth h3")?.textContent === "notes 로그인",
    "sign-in window",
  );
  assert.ok(!server("notes"));
  await reopened.click("터미널 종료");
  await reopened.find(() => server("notes")?.textContent.includes("연결됨"), "connected");
  assert.ok(!server("notes").textContent.includes("도구"));
  assert.equal(server("notes").querySelector("button").textContent, "다시 인증");
  assert.equal(calls(app, "terminal_close").length, 1);
  assert.deepEqual(await app.backend.invoke("terminal_list", { projectId: project }), []);
});

test("F08-14 global skills are listed, edited, disabled and created through the runner's skill folder", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  const folder = join(app.root, "runner-home", ".claude", "skills", "review-notes");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "SKILL.md"),
    "---\nname: review-notes\ndescription: Review notes\n---\n\nSummarize review notes.\n",
  );
  await page(view, h, "스킬 관리");
  const item = await view.find(
    () =>
      [...view.doc.querySelectorAll(".skill-list strong")].find(
        (s) => s.textContent === "review-notes",
      ),
    "skill row",
  );
  assert.ok(item.parentElement.textContent.includes("활성"));
  item.click();
  const editor = await view.find(
    () => view.doc.querySelector('textarea[aria-label="스킬 지침"]'),
    "skill editor",
  );
  await view.find(() => editor.value.includes("Summarize review notes."), "skill text");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value").set;
  setter.call(editor, editor.value.replace("Summarize", "List"));
  editor.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("저장");
  await view.find(() => !view.doc.querySelector('textarea[aria-label="스킬 지침"]'), "saved");
  assert.match(await readFile(join(folder, "SKILL.md"), "utf8"), /List review notes\./);
  (
    await view.find(
      () =>
        [...view.doc.querySelectorAll(".skill-list strong")].find(
          (s) => s.textContent === "review-notes",
        ),
      "skill row again",
    )
  ).click();
  await view.click("비활성화");
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".skill-list strong")].find(
        (s) => s.textContent === "review-notes" && s.parentElement.textContent.includes("비활성"),
      ),
    "disabled skill",
  );
  assert.match(await readFile(join(folder, "SKILL.disabled.md"), "utf8"), /List review notes\./);
  await view.click("추가");
  const name = await view.find(
    () => view.doc.querySelector('input[aria-label="스킬 이름"]'),
    "new skill name",
  );
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), "value").set.call(
    name,
    "daily-digest",
  );
  name.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("저장");
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".skill-list strong")].some(
        (s) => s.textContent === "daily-digest",
      ),
    "created skill",
  );
  assert.match(
    await readFile(
      join(app.root, "runner-home", ".claude", "skills", "daily-digest", "SKILL.md"),
      "utf8",
    ),
    /name: daily-digest/,
  );
  assert.deepEqual(
    calls(app, "runner_skill_change").map((c) => [
      c.args.runner,
      c.args.change.op,
      c.args.change.scope,
    ]),
    [
      ["claude", "read", "User"],
      ["claude", "save", "User"],
      ["claude", "read", "User"],
      ["claude", "disable", "User"],
      ["claude", "create", "User"],
    ],
  );
});

test("F08-14 project skills are listed, created, edited and disabled only in the chosen project's skill folder", async (t) => {
  const { app } = await connectionsApp(t);
  const folder = join(app.root, "projects", "skilled");
  const skills = join(folder, ".claude", "skills");
  await mkdir(join(skills, "ship-check"), { recursive: true });
  await writeFile(
    join(skills, "ship-check", "SKILL.md"),
    "---\nname: ship-check\ndescription: Ship check\n---\n\nCheck the release notes.\n",
  );
  const home = join(app.root, "runner-home", ".claude", "skills");
  await mkdir(join(home, "review-notes"), { recursive: true });
  await writeFile(
    join(home, "review-notes", "SKILL.md"),
    "---\nname: review-notes\ndescription: Review notes\n---\n\nSummarize review notes.\n",
  );
  const { id: project } = await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "company-a", path: folder },
  });
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  const h = ui(view);
  await page(view, h, "스킬 관리");
  const names = () =>
    [...view.doc.querySelectorAll(".skill-list strong")].map((el) => el.textContent);
  const pickOption = async (label, option) => {
    const trigger = await view.find(
      () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
      `${label} select`,
    );
    h.key(trigger, "Enter");
    (await view.find(() => h.byText('[role="option"]', option), `${option} option`)).click();
    await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
  };
  const fill = async (label, value) => {
    const field = await view.find(
      () => view.doc.querySelector(`[aria-label="${label}"]`),
      `${label} field`,
    );
    h.type(field, typeof value === "function" ? value(field.value) : value);
  };
  await view.find(() => names().includes("review-notes"), "global skill");
  assert.ok(!names().includes("ship-check"));
  await pickOption("스킬 범위", "프로젝트");
  await view.find(
    () => view.doc.querySelector(".skill-list")?.textContent.includes("프로젝트를 선택해 주세요."),
    "project needed",
  );
  const add = () => [...view.doc.querySelectorAll("button")].find((b) => b.textContent === "추가");
  assert.equal(add().disabled, true);
  await pickOption("스킬 프로젝트", "skilled");
  await view.find(() => names().includes("ship-check"), "project skill");
  assert.deepEqual(names(), ["ship-check"]);
  h.byText(".skill-list strong", "ship-check").click();
  await view.find(
    () => view.doc.querySelector('textarea[aria-label="스킬 지침"]')?.value.includes("Check the"),
    "project skill text",
  );
  await fill("스킬 지침", (text) => text.replace("Check the", "Verify the"));
  await view.click("저장");
  await view.find(() => names().includes("ship-check"), "saved project skill");
  assert.match(
    await readFile(join(skills, "ship-check", "SKILL.md"), "utf8"),
    /Verify the release notes\./,
  );
  await view.click("추가");
  await fill("스킬 이름", "review-notes");
  await view.click("저장");
  await view.find(() => names().includes("review-notes"), "created project skill");
  assert.match(
    await readFile(join(skills, "review-notes", "SKILL.md"), "utf8"),
    /name: review-notes/,
  );
  assert.match(
    await readFile(join(home, "review-notes", "SKILL.md"), "utf8"),
    /Summarize review notes\./,
  );
  h.byText(".skill-list strong", "ship-check").click();
  await view.click("비활성화");
  await view.find(
    () =>
      [...view.doc.querySelectorAll(".skill-list strong")].find(
        (el) => el.textContent === "ship-check" && el.parentElement.textContent.includes("비활성"),
      ),
    "disabled project skill",
  );
  assert.match(
    await readFile(join(skills, "ship-check", "SKILL.disabled.md"), "utf8"),
    /Verify the release notes\./,
  );
  await assert.rejects(readFile(join(skills, "ship-check", "SKILL.md"), "utf8"));
  assert.deepEqual(
    calls(app, "runner_skill_change").map((c) => [
      c.args.project,
      c.args.runner,
      c.args.change.op,
      c.args.change.scope,
    ]),
    [
      [project, "claude", "read", "Project"],
      [project, "claude", "save", "Project"],
      [project, "claude", "create", "Project"],
      [project, "claude", "read", "Project"],
      [project, "claude", "disable", "Project"],
    ],
  );
  await pickOption("스킬 범위", "전역");
  await view.find(() => names().includes("review-notes"), "global list again");
  assert.deepEqual(names(), ["review-notes"]);
});

test("F08-10 Gmail is connected from the account page: the organization's connector is added, sign-in goes to the host's Google flow and the account is saved and bound there", async (t) => {
  await connectGmail(t, "gmailEdit");
});

test("F08-10 choosing read-only Gmail requests only the mail reading scope", async (t) => {
  await connectGmail(t, "gmail");
});

async function connectGmail(t, expectedService) {
  const { app, view, h } = await connectionsApp(t);
  await page(view, h, "계정·금고");
  await view.click("로그인 관리");
  const service = await view.find(
    () => view.doc.querySelector('[role="combobox"][aria-label="서비스 선택"]'),
    "service select",
  );
  h.key(service, "Enter");
  (await view.find(() => h.byText('[role="option"]', "Gmail"), "Gmail option")).click();
  await view.click("Gmail 커넥터 연결");
  const section = await view.find(
    () => view.doc.querySelector('section[aria-label="Google 계정"]'),
    "Google account section",
  );
  const permission = await view.find(
    () => section.querySelector('[role="combobox"][aria-label="Gmail 권한"]'),
    "Gmail permission select",
  );
  assert.equal(permission.textContent.trim(), "메일 보기·발송·삭제");
  if (expectedService === "gmail") {
    h.key(permission, "Enter");
    (await view.find(() => h.byText('[role="option"]', "메일 보기만"), "read-only option")).click();
    await view.find(() => permission.textContent.trim() === "메일 보기만", "read-only selected");
  }
  const name = section.querySelector("input");
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), "value").set.call(name, "Work mail");
  name.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  assert.ok(!/[A-Za-z]{3,} [a-z]{2,}/.test(section.textContent), section.textContent);
  await view.click("Google 데스크톱 클라이언트 JSON 가져오기");
  await view.find(
    () => section.textContent.includes("데스크톱 OAuth 클라이언트를 저장했어요."),
    "client imported",
  );
  assert.deepEqual(
    calls(app, "google_import_client").map((c) => c.args),
    [{}],
  );
  await view.click("Google로 로그인");
  await view.find(() => section.textContent.includes("Work mail 계정을 연결했어요."), "connected");
  const [connector] = (
    await app.backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: "company-a" } },
    })
  ).filter((row) => row.bundle.manifest.service === "google-gmail");
  const [authorize] = calls(app, "google_authorize");
  assert.deepEqual(
    { ...authorize.args, session: typeof authorize.args.session },
    {
      session: "string",
      organization: "company-a",
      connector: connector.id,
      label: "Work mail",
      service: expectedService,
    },
  );
  const saved = await app.backend.invoke("read_profile_section", { section: "organizations" });
  const account = saved.accounts.find((a) => a.label === "Work mail");
  assert.deepEqual(
    [account.owner, account.scope, account.kind, account.service],
    ["company-a", ["company-a"], "oauth", "google-gmail"],
  );
  assert.deepEqual(
    saved.connectorBindings.map((b) => [b.connectorId, b.org]),
    [[connector.id, "company-a"]],
  );
  assert.deepEqual(calls(app, "google_receipts").at(-1).args, {
    organization: "company-a",
    connector: connector.id,
    finished: account.id,
  });
}

test("F08-11 Google Calendar defaults to editing and requests the edit scope after switching back from read-only", async (t) => {
  const { app, view, h } = await connectionsApp(t);
  await page(view, h, "계정·금고");
  await view.click("로그인 관리");
  const service = await view.find(
    () => view.doc.querySelector('[role="combobox"][aria-label="서비스 선택"]'),
    "service select",
  );
  h.key(service, "Enter");
  (
    await view.find(() => h.byText('[role="option"]', "Google Calendar"), "Calendar option")
  ).click();
  await view.click("Google Calendar 커넥터 연결");
  const section = await view.find(
    () => view.doc.querySelector('section[aria-label="Google 계정"]'),
    "Google account section",
  );
  const permission = await view.find(
    () => section.querySelector('[role="combobox"][aria-label="캘린더 권한"]'),
    "permission select",
  );
  assert.equal(permission.textContent.trim(), "일정 보기와 편집");
  h.type(section.querySelector("input"), "Team calendar");
  h.key(permission, "Enter");
  (await view.find(() => h.byText('[role="option"]', "일정 보기"), "read-only option")).click();
  await view.find(() => permission.textContent.trim() === "일정 보기", "read-only chosen");
  h.key(permission, "Enter");
  (await view.find(() => h.byText('[role="option"]', "일정 보기와 편집"), "edit option")).click();
  await view.find(() => permission.textContent.includes("일정 보기와 편집"), "edit chosen");
  await view.click("Google로 로그인");
  await view.find(
    () => section.textContent.includes("Team calendar 계정을 연결했어요."),
    "connected",
  );
  const [connector] = (
    await app.backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: "company-a" } },
    })
  ).filter((row) => row.bundle.manifest.service === "google-calendar");
  const [authorize] = calls(app, "google_authorize");
  assert.deepEqual(
    { ...authorize.args, session: typeof authorize.args.session },
    {
      session: "string",
      organization: "company-a",
      connector: connector.id,
      label: "Team calendar",
      service: "calendarEdit",
    },
  );
  const saved = await app.backend.invoke("read_profile_section", { section: "organizations" });
  const account = saved.accounts.find((a) => a.label === "Team calendar");
  assert.deepEqual(
    [account.owner, account.scope, account.kind, account.service],
    ["company-a", ["company-a"], "oauth", "google-calendar"],
  );
  assert.deepEqual(
    saved.connectorBindings.map((b) => [b.connectorId, b.org]),
    [[connector.id, "company-a"]],
  );
});
