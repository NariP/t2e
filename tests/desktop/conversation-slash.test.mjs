import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  conversationApp,
  dom,
  folder,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

const panels = {
  simulator: "시뮬레이터",
  mcp: "MCP 연결",
  deployments: "배포 상황판",
  terminal: "터미널",
  chrome: "기존 Chrome 연결",
  gmail: "Gmail 연결",
  key: "키 등록",
  rename: "이름 변경",
  resume: "대화 이어하기",
  status: "사용량",
  compact: "대화 압축",
  browser: "브라우저",
  usage: "사용량",
  memory: "메모리",
  changes: "변경 파일",
  artifacts: "결과물",
  review: "상호 리뷰",
  skills: "도구·스킬",
  agents: "실행 현황",
  media: "소재 뷰어",
  polish: "윤문",
  weather: "날씨",
  settings: "설정",
  todo: "할 일",
  journal: "일지",
  create: "생성 현황",
  insights: "인사이트",
  board: "협업 보드",
  workflow: "워크플로우",
};
const pages = {
  connectors: "connectors",
  routines: "routines",
  inbox: "inbox",
  projects: "projects",
};
const actions = ["remote-control", "new", "model", "effort", "attach", "help"];
const requests = ["storage"];

const claudeBuiltIns = ["/clear", "/cost", "/doctor", "/init", "/pr-comments", "/security-review"];

test("typing / lists every built-in command and each one opens its panel, page or action in place without asking the runner", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  ui.w.URL.createObjectURL ??= () => "blob:fixture";
  ui.w.URL.revokeObjectURL ??= () => {};
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  let box = await ui.composer();
  ui.type(box, "/");
  const builtIn = [...Object.keys(panels), ...Object.keys(pages), ...actions, ...requests].map(
    (n) => `/${n}`,
  );
  const expected = [...builtIn, ...claudeBuiltIns];
  const listed = await until(() => {
    const names = ui
      .all('[role="listbox"][aria-label="명령어 선택"] [role="option"] strong')
      .map((el) => el.textContent);
    return names.length >= expected.length ? names : null;
  }, "slash menu");
  assert.deepEqual([...listed].sort(), [...expected].sort());
  assert.equal(builtIn.length, 40);
  ui.type(box, "");

  const tab = () =>
    view.doc.querySelector('#workbench-panel [role="tab"][aria-selected="true"]')?.textContent;
  const pick = async (name) => {
    box = await ui.composer();
    ui.type(box, `/${name}`);
    const option = await until(
      () =>
        ui
          .all('[role="option"]')
          .find((el) => el.querySelector("strong")?.textContent === `/${name}`),
      `/${name} option`,
    );
    option.click();
  };
  for (const [name, label] of Object.entries(panels)) {
    await pick(name);
    await until(() => tab() === label, `/${name} opens ${label}`);
  }
  await pick("remote-control");
  await until(() => view.doc.querySelector(".remote-session-card"), "remote card");
  for (const name of ["model", "effort"]) {
    await pick(name);
    await until(
      () => view.doc.querySelector('[aria-label="모델 및 에포트 설정"]'),
      `/${name} opens model and effort`,
    );
    ui.key(view.doc.querySelector('[aria-label="모델 및 에포트 설정"]'), "Escape");
    await until(
      () => !view.doc.querySelector('[aria-label="모델 및 에포트 설정"]'),
      "model settings closed",
    );
  }
  const picker = view.doc.querySelector('.desk-pane.focused input[type="file"]');
  let opened = 0;
  picker.click = () => {
    opened++;
  };
  await pick("attach");
  await until(() => opened === 1, "file chooser opened");
  await pick("help");
  await until(async () => (await ui.composer()).value === "/", "help lists commands");
  const panes = ui.all(".desk-pane").length;
  await pick("new");
  await until(() => ui.all(".desk-pane").length === panes + 1, "new conversation pane");
  for (const [name, page] of Object.entries(pages)) {
    await ui.openProjects();
    await pick(name);
    await until(
      () => view.doc.defaultView.location.hash.replace("#", "") === page,
      `/${name} navigates`,
    );
  }
  await ui.openProjects();
  await pick("storage");
  await until(async () => (await ui.composer()).value === "/storage", "/storage waits to be sent");
  assert.equal((await runs(app)).length, 1, "no command reaches the runner");
});

const skill = (name, description) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nFollow the ${name} steps.\n`;
const commandDoc = (description, body) => `---\ndescription: ${description}\n---\n\n${body}\n`;

test("typing / also lists the runner's own skills and commands for the chosen runner, picking one fills the composer, and sending it with arguments reaches the runner as typed while an unknown command is stopped", async (t) => {
  const app = await conversationApp(t);
  const path = await folder(app, "sample-app", {
    "README.md": "sample project\n",
    ".claude/skills/release-notes/SKILL.md": skill("release-notes", "Write release notes"),
    ".claude/skills/old-steps/SKILL.disabled.md": skill("old-steps", "Retired steps"),
    ".claude/commands/check-api.md": commandDoc("Check API routes", "Inspect REST handlers."),
    ".agents/skills/ship-check/SKILL.md": skill("ship-check", "Check before shipping"),
    ".codex/prompts/triage.md": commandDoc("Triage bugs", "Classify incoming issues."),
  });
  await mkdir(join(app.root, "runner-home", ".claude", "skills", "daily-digest"), {
    recursive: true,
  });
  await writeFile(
    join(app.root, "runner-home", ".claude", "skills", "daily-digest", "SKILL.md"),
    skill("daily-digest", "Summarize the day"),
  );
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path },
  });
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  const options = () =>
    ui.all('[role="listbox"][aria-label="명령어 선택"] [role="option"]').map((el) => ({
      el,
      name: el.querySelector("strong")?.textContent,
      kind: el.querySelector("small")?.textContent,
    }));
  const builtIn = [...Object.keys(panels), ...Object.keys(pages), ...actions, ...requests].map(
    (n) => `/${n}`,
  );
  const skills = () =>
    options()
      .filter((o) => !builtIn.includes(o.name))
      .map((o) => [o.name, o.kind])
      .sort((a, b) => a[0].localeCompare(b[0]));
  let box = await ui.composer();
  ui.type(box, "/");
  await until(() => skills().length === 9, "Claude skills and commands listed");
  assert.deepEqual(skills(), [
    ["/check-api", "실행기 명령"],
    ["/clear", "실행기 명령"],
    ["/cost", "실행기 명령"],
    ["/daily-digest", "스킬"],
    ["/doctor", "실행기 명령"],
    ["/init", "실행기 명령"],
    ["/pr-comments", "실행기 명령"],
    ["/release-notes", "스킬"],
    ["/security-review", "실행기 명령"],
  ]);
  assert.equal(options().length, 49, "40 T2E commands, 2 skills, and 7 runner commands");

  ui.type(box, "/check-api");
  const customOption = await until(() => {
    const rows = options();
    return rows.length === 1 && rows[0].name === "/check-api" ? rows[0] : null;
  }, "filtered to custom command");
  customOption.el.click();
  await until(async () => (await ui.composer()).value === "/check-api", "command in composer");
  ui.type(await ui.composer(), "/check-api v2");
  ui.key(await ui.composer(), "Enter");
  const customSent = await until(
    async () => (await runs(app)).find((row) => row.text === "/check-api v2"),
    "custom command reaches the Claude runner",
  );
  assert.equal(customSent.options.runner, "claude");
  await ui.shows("Local runner response");

  box = await ui.composer();
  ui.type(box, "/rel");
  const found = await until(() => {
    const rows = options();
    return rows.length === 1 && rows[0].name === "/release-notes" ? rows[0] : null;
  }, "filtered to the skill");
  found.el.click();
  await until(async () => (await ui.composer()).value === "/release-notes", "skill in composer");
  assert.equal((await runs(app)).length, 1, "picking a skill does not send");
  box = await ui.composer();
  ui.type(box, "/release-notes for v2");
  ui.key(box, "Enter");
  const sent = await until(
    async () => (await runs(app)).find((row) => row.text === "/release-notes for v2"),
    "skill request reaches the runner",
  );
  assert.equal(sent.options.runner, "claude");
  await ui.shows("Local runner response");

  box = await ui.composer();
  ui.type(box, "/old-steps now");
  ui.key(box, "Enter");
  await ui.shows("일치하는 명령어나 스킬이 없어요");
  ui.type(box, "/daily digest today");
  ui.key(box, "Enter");
  await until(
    async () => (await runs(app)).some((row) => row.text === "/daily-digest today"),
    "a skill typed with spaces is sent under its own name",
  );
  assert.equal((await runs(app)).length, 3, "the disabled skill was not sent");

  await ui.chooseRunner("Codex");
  box = await ui.composer();
  ui.type(box, "$");
  await until(() => skills().length === 1, "Codex skills listed");
  assert.deepEqual(
    options().map((o) => o.name),
    ["$ship-check"],
    "$ lists only the Codex runner's skills",
  );
  options()[0].el.click();
  await until(async () => (await ui.composer()).value === "$ship-check", "Codex skill in composer");
  ui.key(await ui.composer(), "Enter");
  const codex = await until(
    async () => (await runs(app)).find((row) => row.text === "$ship-check"),
    "Codex skill request reaches the runner",
  );
  assert.equal(codex.options.runner, "codex");

  box = await ui.composer();
  ui.type(box, "/prompts:triage");
  const promptOpt = await until(() => {
    const rows = options();
    return rows.length === 1 && rows[0].name === "/prompts:triage" ? rows[0] : null;
  }, "Codex prompt command listed");
  assert.equal(promptOpt.kind, "실행기 명령");
  promptOpt.el.click();
  await until(async () => (await ui.composer()).value === "/prompts:triage", "prompt in composer");
  ui.key(await ui.composer(), "Enter");
  const codexPrompt = await until(
    async () => (await runs(app)).find((row) => row.text === "/prompts:triage"),
    "Codex prompt reaches the runner",
  );
  assert.equal(codexPrompt.options.runner, "codex");
  assert.deepEqual(problems(app), []);
});

test("/board passes the active project thread to the local board commands", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  await ui.send("/board");
  const clickAction = async (name) => {
    const button = await until(
      () =>
        ui
          .all(".swarm-panel button")
          .find((el) => ui.label(el) === name && !el.matches(":disabled")),
      name,
    );
    button.click();
  };
  await view.field("보드 ID", "release");
  await view.field("보드 이름", "배포 준비");
  await clickAction("보드 만들기");
  await view.field("태스크 제목", "결과 확인");
  await clickAction("태스크 추가");
  await clickAction("작업 점유");
  await view.field("완료 요약", "검토 완료");
  await view.field("완료 결과물 경로", "out/check.md");
  await clickAction("완료 보고");
  await ui.shows("out/check.md");
  const thread = app.backend.calls.find((call) => call.command === "swarm_board_create").args
    .thread;
  await view.field("인계 내용", `@${thread} 확인해 주세요`);
  await clickAction("메시지 보내기");
  const mention = await until(
    () => view.doc.querySelector('.swarm-panel [role="checkbox"]'),
    "local unread mention",
  );
  mention.click();
  await clickAction("선택한 멘션 확인");
  await until(() => !mention.isConnected, "acknowledged mention");
  const commands = app.backend.calls.filter((call) => call.command.startsWith("swarm_board_"));
  assert.equal(new Set(commands.map((call) => call.command)).size, 7);
  assert.ok(
    commands.every((call) => call.args.thread === thread && call.args.boardId === "release"),
  );
  assert.equal((await runs(app)).length, 1);
});
