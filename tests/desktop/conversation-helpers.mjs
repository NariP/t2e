import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openApp } from "./app.mjs";
import { buttons, nextTask, waitFor } from "./dom-fixture.mjs";
import { cleanup } from "./fixture-host.mjs";

export const organizations = {
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "company", name: "Company", color: "#5971a7" },
  ],
  current: null,
  accounts: [],
  defaults: [],
  connectorBindings: [],
};
export const personalOnly = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
export const models = {
  claude: [{ id: "claude-fixture", name: "Claude Fixture", efforts: ["low", "high"] }],
  codex: [{ id: "codex-fixture", name: "Codex Fixture", efforts: ["low", "xhigh"] }],
  gemini: [{ id: "gemini-fixture", name: "Gemini Fixture", efforts: ["low"] }],
};
const ready = { installed: true, subscription: true };

export const until = (read, name) => waitFor(read, name);
const frame = (view) =>
  new Promise((resolve) => view.doc.defaultView.requestAnimationFrame(resolve));
export async function settledRender(view, request) {
  await request;
  await frame(view);
  await frame(view);
}
const isRefresh = ({ command, args }) =>
  command === "workspace_query" && args.summary === true && args.request?.kind === "rendererIndex";
export async function refreshed(app, view) {
  const refreshes = () => app.backend.calls.filter(isRefresh).length;
  const seen = refreshes();
  await until(() => refreshes() >= seen + 2, "a workspace refresh that started after this point");
  await settledRender(view, ask(app, { kind: "rendererIndex" }));
}
export const draftSaved = (view, text) =>
  until(
    () =>
      Object.entries(view.doc.defaultView.localStorage).some(
        ([key, value]) => key.startsWith("t2e.draft:") && value === text,
      ),
    `draft "${text}" saved`,
  );

export async function conversationApp(t, sections = {}, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "t2e-conversations-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "fixture-models.json"), JSON.stringify(models));
  await writeFile(
    join(root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  const app = await openApp(t, {
    ...options,
    root,
    language: options.language ?? "ko",
    visible: true,
    sections: { organizations, ...sections },
  });
  return app;
}

export async function folder(app, name, files = { "README.md": "sample project\n" }) {
  const path = join(app.root, "folders", name);
  await mkdir(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(path, file)), { recursive: true });
    await writeFile(join(path, file), text);
  }
  return realpath(path);
}
export const nextFolder = (app, path) =>
  writeFile(join(app.root, "fixture-folder.json"), JSON.stringify(path));

export const act = (app, request) => app.backend.invoke("workspace_mutate", { request });
export const ask = (app, request) => app.backend.invoke("workspace_query", { request });

export async function ledger(app, name) {
  const text = await readFile(join(app.root, name), "utf8").catch(() => "");
  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line));
}
export const runs = (app) => ledger(app, "fixture-run-calls.jsonl");
const isAnswer = (call) =>
  call.command === "workspace_mutate" && call.args.request?.kind === "answerDecision";
export async function answersHandled(app, count) {
  const { calls } = app.backend;
  await until(() => {
    const sent = calls.flatMap((call, at) => (isAnswer(call) ? [at] : []));
    return (
      sent.length >= count &&
      calls.slice(sent[count - 1]).some((call) => call.command === "workspace_drain")
    );
  }, `answer ${count} and the drain after it sent to the host`);
  await ask(app, { kind: "rendererIndex" });
  return calls.filter(isAnswer).length;
}

export function dom(view) {
  const w = view.doc.defaultView;
  const all = (selector, root = view.doc) => [...root.querySelectorAll(selector)];
  const label = (el) => el.getAttribute("aria-label") ?? el.textContent.trim();
  const { type } = view;
  const { button, click } = buttons(() => view.doc, until);
  const key = (el, name, init = {}) =>
    el.dispatchEvent(
      new w.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, ...init }),
    );
  const buttonStarting = (prefix) =>
    until(
      () =>
        all("button").find(
          (b) => (b.getAttribute("aria-label") ?? "").startsWith(prefix) && !b.disabled,
        ),
      prefix,
    );
  async function chooseRunner(name) {
    const trigger = await buttonStarting("실행기 선택");
    trigger.click();
    const item = await until(
      () =>
        view.doc.querySelector(
          `[aria-label="실행기 및 프로필"] section[aria-label="${name}"] button:enabled`,
        ),
      `${name} profile`,
    );
    item.click();
    await until(
      () => trigger.getAttribute("aria-label") === `실행기 선택: ${name}`,
      `${name} chosen`,
    );
    await until(
      () =>
        !view.doc.querySelector('[aria-label="실행기 및 프로필"]') &&
        view.doc.activeElement === trigger,
      "runner menu closed and focus returned",
    );
  }
  async function choose(prefix, option) {
    const trigger = await until(
      () =>
        all('[role="combobox"]').find(
          (el) =>
            (el.getAttribute("aria-label") ?? "").startsWith(prefix) &&
            !el.hasAttribute("data-disabled"),
        ),
      `${prefix} select`,
    );
    key(trigger, "Enter");
    const item = await until(
      () => all('[role="option"]').find((el) => el.textContent.trim() === option),
      `${option} option`,
    );
    item.click();
    await until(
      () => (trigger.getAttribute("aria-label") + trigger.textContent).includes(option),
      `${option} chosen`,
    );
  }
  async function permission(label) {
    const item = await until(() => {
      const shown = all(".permission-popover button").find((b) => b.textContent.trim() === label);
      if (shown) return shown;
      const trigger = all("button").find(
        (b) => (b.getAttribute("aria-label") ?? "").startsWith("실행 권한:") && !b.disabled,
      );
      if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
      return null;
    }, `${label} in the open permission list`);
    item.click();
    return buttonStarting(`실행 권한: ${label}`);
  }
  const composer = () =>
    until(
      () =>
        view.doc.querySelector(
          '.desk-pane.focused textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)',
        ) ?? view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]:not(:disabled)'),
      "project composer",
    );
  async function send(text, init = {}) {
    const box = await composer();
    type(box, text);
    await nextTask();
    key(box, "Enter", init);
    await nextTask();
    return box;
  }
  const text = () => view.doc.body.textContent;
  const shows = (value, name = value) => until(() => text().includes(value), `"${name}" on screen`);
  async function openProjects() {
    w.location.hash = "projects";
    await until(() => view.doc.querySelector(".project-nav-list"), "project list");
  }
  async function openSession(title) {
    const row = await until(
      () => all(".project-nav-session").find((el) => el.textContent.includes(title)),
      `${title} row`,
    );
    row.click();
    await nextTask();
  }
  return {
    w,
    all,
    label,
    type,
    key,
    button,
    click,
    buttonStarting,
    choose,
    chooseRunner,
    permission,
    composer,
    send,
    text,
    shows,
    openProjects,
    openSession,
  };
}
export const buttonIn = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
export const problems = (app) =>
  app.errors.filter(
    ([command, message]) => command !== "pet_status" && message !== "Fixture host is closing",
  );
export async function projectWith(app, name = "sample-app", org = "personal") {
  const path = await folder(app, name);
  return act(app, { kind: "connectProject", org, path });
}
export async function openProject(app, name = "sample-app") {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click(name);
  return { view, ui };
}
export async function runningQueue(t, waiting) {
  const app = await conversationApp(t);
  await projectWith(app);
  const { view, ui } = await openProject(app);
  await ui.send("Fixture long run: build");
  await ui.button("작업 중단");
  const item = (text) =>
    ui
      .all(".followup-message")
      .find((el) => el.querySelector(".followup-text")?.textContent === text);
  for (const text of waiting) {
    await ui.send(text);
    await until(() => item(text), `${text} waiting`);
  }
  const [thread] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    const list = await ask(app, {
      kind: "threads",
      space: rows[0].id,
      search: "",
      archived: false,
    });
    return list.length ? list : null;
  }, "conversation");
  return { app, view, ui, item, thread };
}
export const release = (app) => writeFile(join(app.root, "fixture-release"), "1");
export const hold = (app) => rm(join(app.root, "fixture-release"), { force: true });
export const releaseFollowup = (app) => writeFile(join(app.root, "fixture-release-followup"), "1");
export const steerAck = (app, status) => writeFile(join(app.root, "fixture-steer-ack"), status);
