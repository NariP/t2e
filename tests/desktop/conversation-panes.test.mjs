import assert from "node:assert/strict";
import test from "node:test";
import {
  act,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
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

test("two conversations sit side by side, each pane sends to its own conversation, the split is resized and reordered, and ⌘W closes the focused pane", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const left = await conversation(app, project, "Left topic");
  const right = await conversation(app, project, "Right topic");
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Left topic");
  await ui.openSession("Right topic");
  const panes = () => ui.all(".desk-pane");
  const titles = () =>
    panes().map((p) => p.querySelector(".session-pane-heading span[title]")?.textContent);
  await until(() => titles().join("|") === "Left topic|Right topic", "two panes side by side");
  await until(
    () =>
      panes()[0].textContent.includes("Left topic answer") &&
      panes()[1].textContent.includes("Right topic answer"),
    "each pane shows its conversation",
  );

  const focus = (pane) =>
    pane.dispatchEvent(new view.doc.defaultView.MouseEvent("click", { bubbles: true }));
  const sendIn = async (pane, text) => {
    focus(pane);
    await until(() => pane.classList.contains("focused"), "pane focused");
    const box = pane.querySelector('textarea[aria-label="프로젝트 작업 요청"]');
    ui.type(box, text);
    ui.key(box, "Enter");
  };
  await sendIn(panes()[0], "Left follow-up");
  await sendIn(panes()[1], "Right follow-up");
  await until(async () => (await runs(app)).length === 2, "both sent");
  const calls = await runs(app);
  assert.equal(calls.find((c) => c.text === "Left follow-up").thread, left);
  assert.equal(calls.find((c) => c.text === "Right follow-up").thread, right);

  const resizer = await until(
    () => view.doc.querySelector('[role="separator"][aria-label="패널 1 너비 조절"]'),
    "resizer",
  );
  assert.equal(resizer.getAttribute("aria-valuenow"), "50");
  const width = () =>
    view.doc.querySelector('[aria-label="패널 1 너비 조절"]')?.getAttribute("aria-valuenow");
  ui.key(resizer, "ArrowRight");
  await until(() => width() === "55", "wider left pane");
  ui.key(view.doc.querySelector('[aria-label="패널 1 너비 조절"]'), "ArrowRight");
  await until(() => width() === "60", "left pane widened again");
  const heading = view.doc.querySelector('[aria-label="Left topic 패널 이동"]');
  ui.key(heading, "ArrowRight", { altKey: true });
  await until(() => titles().join("|") === "Right topic|Left topic", "panes reordered");

  focus(panes()[1]);
  await until(() => panes()[1].classList.contains("focused"), "left topic focused");
  view.doc.defaultView.dispatchEvent(
    new view.doc.defaultView.KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true }),
  );
  await until(() => titles().join("|") === "Right topic", "focused pane closed");
  assert.deepEqual(problems(app), []);
});
