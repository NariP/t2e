import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { uiClock } from "../support/ui-clock.mjs";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  settledRender,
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

test("asked in chat, the agent uses session_inquiry to ask another conversation with live progress and return its answer, and to leave a notice without starting a run", async (t) => {
  const clock = uiClock({ minimum: 4000 });
  const app = await conversationApp(t, {}, { configureWindow: clock.attach });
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
  const afterProgressRead = (read, name) =>
    until(async () => {
      await clock.advance(4000);
      return read();
    }, name);
  const progressReads = () =>
    app.backend.calls.filter(
      ({ command, args }) =>
        command === "workspace_query" &&
        args.request.kind === "relayReceipts" &&
        args.request.id === source,
    ).length;

  const box = pane("Asking topic").querySelector('textarea[aria-label="프로젝트 작업 요청"]');
  ui.type(box, "Ask Design topic about palette");
  ui.key(box, "Enter");
  await afterProgressRead(
    () => progress() === '"Design topic"에 물어볼 차례를 기다리는 중',
    "progress line appears in the asking conversation",
  );
  await app.backend.invoke("workspace_drain", { id: target });
  const asked = await until(
    async () => (await runs(app)).find((row) => row.thread === target),
    "target conversation runs the inquiry",
  );
  assert.equal(asked.text, "Which palette did we pick?");
  await afterProgressRead(
    () =>
      pane("Asking topic").querySelectorAll('article[aria-label$="답변"]').length === 3 &&
      !progress(),
    "inquiry reply returned and progress cleared",
  );
  assert.deepEqual(
    (await ask(app, { kind: "relayReceipts", id: source })).map((r) => [r.action, r.state]),
    [["ask", "done"]],
  );

  await app.backend.invoke("workspace_drain", { id: source });
  await until(
    () => pane("Asking topic").querySelectorAll('article[aria-label$="답변"]').length === 4,
    "the asking conversation continues with the reply",
  );
  const continued = (await runs(app)).filter((row) => row.thread === source);
  assert.equal(continued.length, 2);
  assert.match(continued[1].text, /Which palette did we pick/u);
  assert.match(continued[1].text, /Local runner response/u);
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
  assert.equal(
    (await runs(app)).filter((row) => row.thread === target).length,
    1,
    "a notice does not start a target run",
  );
  const readBefore = progressReads();
  await afterProgressRead(
    () => progressReads() > readBefore,
    "the asking pane reads its questions again",
  );
  const receipts = ask(app, { kind: "relayReceipts", id: source });
  await settledRender(view, receipts);
  assert.deepEqual(
    (await receipts).map((r) => [r.action, r.state]).sort(),
    [
      ["ask", "done"],
      ["notify", "done"],
    ],
    "the notice is recorded as delivered",
  );
  assert.ok(!progress(), "a notice leaves no progress indicator");
  assert.deepEqual(problems(app), []);
});
