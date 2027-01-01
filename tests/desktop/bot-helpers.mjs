import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { act as mutate, projectWith, ask as query, until } from "./conversation-helpers.mjs";
import { buttons, nextTask } from "./dom-fixture.mjs";

export { refreshed, settledRender, until } from "./conversation-helpers.mjs";

export const organizations = {
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "work", name: "Work", color: "#3d6fb6" },
  ],
  current: null,
  accounts: [],
  defaults: [],
};
const ready = { installed: true, subscription: true };
export const options = { runner: "codex", model: "", effort: null };

export async function botApp(t, extra = {}) {
  return openApp(t, {
    language: "ko",
    visible: true,
    sections: { organizations },
    commands: {
      engines_status: () => ({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
    },
    ...extra,
  });
}

export function taskFinishedAt(app, id) {
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), {
    readOnly: true,
    timeout: 5000,
  });
  try {
    return db.prepare("SELECT finished FROM tasks WHERE child_thread_id=?").get(id)?.finished;
  } finally {
    db.close();
  }
}

export function helpers(app) {
  const act = (request) => mutate(app, request);
  const ask = (request) => query(app, request);
  const control = (org, operation) =>
    app.backend.invoke("today_control", {
      organization: org,
      action: { kind: "bot", operation },
    });
  const project = async (name, org = "personal") => (await projectWith(app, name, org)).id;
  const tools = (plan) =>
    writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(plan));
  const replies = (plan) => writeFile(join(app.root, "fixture-replies.json"), JSON.stringify(plan));
  const feed = async (id) => (await ask({ kind: "messageFeed", id })).messages;
  const index = () => ask({ kind: "rendererIndex" });
  return { act, ask, control, project, tools, replies, feed, index };
}

export function screen(app) {
  const view = () => app.view;
  const doc = () => app.view.doc;
  const w = () => doc().defaultView;
  const all = (selector, root = doc()) => [...root.querySelectorAll(selector)];
  const text = () => doc().body.textContent;
  const type = (el, value) => app.view.type(el, value);
  const { button, click } = buttons(doc, until);
  const shows = (value) => until(() => text().includes(value), `"${value}" on screen`);
  async function openBot(name) {
    w().location.hash = "bots";
    const row = await until(
      () =>
        all(".bot-roster-row").find(
          (el) => el.querySelector(".bot-roster-name strong")?.textContent === name,
        ),
      `${name} in the roster`,
    );
    row.click();
    return until(
      () => doc().querySelector(".bot-chat-pane textarea:not(:disabled)"),
      `${name} chat composer`,
    );
  }
  async function say(box, value) {
    type(box, value);
    const send = await until(
      () =>
        all("button", box.closest(".bot-chat-pane") ?? doc()).find(
          (el) => /실행$/.test(el.getAttribute("aria-label") ?? "") && !el.disabled,
        ),
      "send button",
    );
    send.click();
    await nextTask();
  }
  const today = (value) => ui(app.view).today(value);
  return { view, doc, w, all, text, type, button, click, shows, openBot, say, today };
}

export const noErrors = (app) =>
  app.errors.filter(([command]) => /^workspace_|^today_control$|^bot_flow$/.test(command));
