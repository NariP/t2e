import assert from "node:assert/strict";
import test from "node:test";
import { conversationApp, dom, projectWith, runs, until } from "./conversation-helpers.mjs";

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
  youtube: "YouTube",
  settings: "설정",
  todo: "할 일",
  journal: "일지",
  create: "생성 요청",
};
const pages = {
  connectors: "connectors",
  routines: "routines",
  inbox: "inbox",
  projects: "projects",
};
const actions = ["remote-control", "new", "model", "effort", "attach", "help"];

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
  const listed = await until(() => {
    const names = ui
      .all('[role="listbox"][aria-label="명령어 선택"] [role="option"] strong')
      .map((el) => el.textContent);
    return names.length >= 37 ? names : null;
  }, "slash menu");
  const builtIn = [...Object.keys(panels), ...Object.keys(pages), ...actions].map((n) => `/${n}`);
  assert.deepEqual([...listed].filter((n) => builtIn.includes(n)).sort(), [...builtIn].sort());
  assert.equal(builtIn.length, 37);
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
  assert.equal((await runs(app)).length, 1, "no command reaches the runner");
});
