import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

test("asked in chat, the agent passes this conversation's answer to another conversation of the project, which receives it as a request and answers in its own pane", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const source = (await act(app, { kind: "newThread", space: project, title: "Source topic" })).id;
  const target = (await act(app, { kind: "newThread", space: project, title: "Target topic" })).id;
  await act(app, {
    kind: "localExchange",
    id: source,
    text: "When do we ship?",
    answer: "Ship on Friday",
  });
  await act(app, { kind: "localExchange", id: target, text: "Hello", answer: "Target is ready" });
  const instruction = "From Source topic: Ship on Friday. Plan the announcement.";
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "Pass that answer to Target topic": [
        { action: "sessions", args: { query: "target" } },
        { action: "send_session", args: { targetId: target, instruction } },
      ],
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Source topic");
  await ui.openSession("Target topic");
  const pane = (title) =>
    ui
      .all(".desk-pane")
      .find((p) => p.querySelector(".session-pane-heading span[title]")?.textContent === title);
  await until(() => pane("Source topic") && pane("Target topic"), "both panes");
  pane("Source topic").dispatchEvent(new ui.w.MouseEvent("click", { bubbles: true }));
  await until(() => pane("Source topic").classList.contains("focused"), "source focused");
  const box = pane("Source topic").querySelector('textarea[aria-label="프로젝트 작업 요청"]');
  ui.type(box, "Pass that answer to Target topic");
  ui.key(box, "Enter");
  await until(
    async () => (await ask(app, { kind: "followups", id: target })).length === 1,
    "request waits in the target conversation",
  );
  await until(
    () => pane("Target topic").querySelector(".followup-text")?.textContent === instruction,
    "target pane shows the waiting request",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  const received = await until(
    async () => (await runs(app)).find((row) => row.thread === target),
    "target conversation runs the request",
  );
  assert.equal(received.text, instruction);
  await until(
    () =>
      [...pane("Target topic").querySelectorAll('article[aria-label="내 메시지"]')].some(
        (el) => el.textContent.trim() === instruction,
      ) && pane("Target topic").textContent.includes("Local runner response"),
    "target shows the request and answers in its own pane",
  );
  assert.ok(
    !pane("Source topic").textContent.includes("Plan the announcement"),
    "the source conversation keeps only its own messages",
  );
  assert.equal((await ask(app, { kind: "followups", id: target })).length, 0);
  assert.deepEqual(problems(app), []);
});

test("a question recorded for another conversation shows its progress in the asking conversation, the other conversation answers it and the answer comes back, while a notice is only left there", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const source = (await act(app, { kind: "newThread", space: project, title: "Asking topic" })).id;
  const target = (await act(app, { kind: "newThread", space: project, title: "Design topic" })).id;
  await act(app, { kind: "localExchange", id: source, text: "Hi", answer: "Asking is ready" });
  await act(app, { kind: "localExchange", id: target, text: "Hello", answer: "Design is ready" });
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Asking topic");
  await ui.openSession("Design topic");
  const pane = (title) =>
    ui
      .all(".desk-pane")
      .find((p) => p.querySelector(".session-pane-heading span[title]")?.textContent === title);
  await until(() => pane("Asking topic") && pane("Design topic"), "both panes");
  const options = { runner: "codex", model: "", effort: null };
  const letter = (action, instruction, request) =>
    act(app, { kind: "relayMessage", source, target, action, instruction, request, options });
  const progress = () => pane("Asking topic").querySelector(".inquiry-progress")?.textContent;

  await letter("ask", "Which colour did we pick?", "ask-colour");
  await until(
    () => progress() === '"Design topic"에 물어볼 차례를 기다리는 중',
    "progress line in the asking conversation",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  const asked = await until(
    async () => (await runs(app)).find((row) => row.thread === target),
    "the other conversation runs the question",
  );
  assert.equal(asked.text, "Which colour did we pick?");
  await until(
    () =>
      pane("Asking topic").querySelectorAll('article[aria-label$="답변"]').length === 2 &&
      pane("Asking topic").textContent.includes("Local runner response"),
    "answer returned to the asking conversation",
  );
  await until(() => !progress(), "progress line leaves once answered");
  assert.deepEqual(
    (await ask(app, { kind: "relayReceipts", id: source })).map((r) => [r.action, r.state]),
    [["ask", "done"]],
  );

  const before = (await runs(app)).length;
  await letter("notify", "Design review moved to Thursday", "notify-move");
  await until(
    () =>
      [...pane("Design topic").querySelectorAll('article[aria-label="내 메시지"]')].some(
        (el) => el.textContent.trim() === "Design review moved to Thursday",
      ),
    "notice left in the other conversation",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await runs(app)).length, before, "a notice does not start a run");
  assert.ok(!progress(), "a notice shows no progress line");
  assert.deepEqual(problems(app), []);
});

test("asked in chat, the agent uses session_inquiry to ask another conversation with live progress and return its answer, and to leave a notice without starting a run", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const source = (await act(app, { kind: "newThread", space: project, title: "Asking topic" })).id;
  const target = (await act(app, { kind: "newThread", space: project, title: "Design topic" })).id;
  await act(app, { kind: "localExchange", id: source, text: "Hi", answer: "Asking is ready" });
  await act(app, { kind: "localExchange", id: target, text: "Hello", answer: "Design is ready" });
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "Ask Design topic about palette": [
        { action: "session_inquiry", args: { operation: "find", targetHint: "design" } },
        {
          action: "session_inquiry",
          args: {
            operation: "ask",
            targetId: target,
            instruction: "Which palette did we pick?",
          },
        },
      ],
      "Tell Design topic about Friday": [
        {
          action: "session_inquiry",
          args: {
            operation: "notify",
            targetId: target,
            instruction: "Release moved to Friday",
          },
        },
      ],
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Asking topic");
  await ui.openSession("Design topic");
  const pane = (title) =>
    ui
      .all(".desk-pane")
      .find((p) => p.querySelector(".session-pane-heading span[title]")?.textContent === title);
  await until(() => pane("Asking topic") && pane("Design topic"), "both panes");
  pane("Asking topic").dispatchEvent(new ui.w.MouseEvent("click", { bubbles: true }));
  await until(() => pane("Asking topic").classList.contains("focused"), "asking focused");
  const progress = () => pane("Asking topic").querySelector(".inquiry-progress")?.textContent;

  const box = pane("Asking topic").querySelector('textarea[aria-label="프로젝트 작업 요청"]');
  ui.type(box, "Ask Design topic about palette");
  ui.key(box, "Enter");
  await until(
    () => progress() === '"Design topic"에 물어볼 차례를 기다리는 중',
    "progress line appears in the asking conversation",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  const asked = await until(
    async () => (await runs(app)).find((row) => row.thread === target),
    "target conversation runs the inquiry",
  );
  assert.equal(asked.text, "Which palette did we pick?");
  await until(
    () =>
      pane("Asking topic").querySelectorAll('article[aria-label$="답변"]').length === 3 &&
      !progress(),
    "inquiry reply returned and progress cleared",
  );
  assert.deepEqual(
    (await ask(app, { kind: "relayReceipts", id: source })).map((r) => [r.action, r.state]),
    [["ask", "done"]],
  );

  ui.type(
    pane("Asking topic").querySelector('textarea[aria-label="프로젝트 작업 요청"]'),
    "Tell Design topic about Friday",
  );
  ui.key(pane("Asking topic").querySelector('textarea[aria-label="프로젝트 작업 요청"]'), "Enter");
  await until(
    () =>
      [...pane("Design topic").querySelectorAll('article[aria-label="내 메시지"]')].some(
        (el) => el.textContent.trim() === "Release moved to Friday",
      ),
    "notice posted in the target conversation",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(
    (await runs(app)).filter((row) => row.thread === target).length,
    1,
    "a notice does not start a target run",
  );
  assert.ok(!progress(), "a notice leaves no progress indicator");
  assert.deepEqual(problems(app), []);
});
