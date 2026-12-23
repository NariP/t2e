import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openApp } from "./app.mjs";
import { waitFor } from "./dom-fixture.mjs";

export { refreshed, settledRender } from "./conversation-helpers.mjs";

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

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
export const until = (read, name, timeout) => waitFor(read, name, { timeout });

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
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  const ask = (request) => app.backend.invoke("workspace_query", { request });
  const control = (org, operation) =>
    app.backend.invoke("today_control", {
      organization: org,
      action: { kind: "bot", operation },
    });
  const project = async (name, org = "personal") => {
    const path = join(app.root, "folders", name);
    await mkdir(path, { recursive: true });
    return (await act({ kind: "connectProject", org, path })).id;
  };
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
  const type = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value);
    el.dispatchEvent(new (w().Event)("input", { bubbles: true }));
  };
  const named = (el) => el.getAttribute("aria-label") ?? el.textContent.trim();
  const button = (name, root) =>
    until(
      () =>
        all("button", root?.() ?? doc()).find(
          (el) => !el.disabled && (named(el) === name || el.textContent.trim() === name),
        ),
      `${name} button`,
    );
  const click = async (name, root) => {
    (await button(name, root)).click();
    await nextTask();
  };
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
  async function today(value) {
    const box = await until(
      () => doc().querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
      "Today composer",
    );
    type(box, value);
    await click("요청 보내기");
  }
  return { view, doc, w, all, text, type, button, click, shows, openBot, say, today };
}

export const noErrors = (app) =>
  app.errors.filter(([command]) => /^workspace_|^today_control$|^bot_flow$/.test(command));
