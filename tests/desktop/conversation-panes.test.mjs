import assert from "node:assert/strict";
import test from "node:test";
import {
  act,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  settledRender,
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

test("with the pointer, dragging a pane title onto another pane moves it there, a short press does not, and dragging the divider sets the width within 25–75%", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  for (const title of ["Left topic", "Middle topic", "Right topic"])
    await conversation(app, project, title);
  const view = await app.restart();
  const ui = dom(view);
  const w = view.doc.defaultView;
  await ui.openProjects();
  for (const title of ["Left topic", "Middle topic", "Right topic"]) await ui.openSession(title);
  const panes = () => ui.all(".desk-pane");
  const titles = () =>
    panes().map((p) => p.querySelector(".session-pane-heading span[title]")?.textContent);
  await until(
    () => titles().join("|") === "Left topic|Middle topic|Right topic",
    "three panes side by side",
  );

  const span = 300;
  const box = (el) => {
    const index = panes().indexOf(el.closest(".desk-pane"));
    return { left: index * span, right: (index + 1) * span, top: 0, bottom: 600 };
  };
  w.Element.prototype.getBoundingClientRect = function () {
    const { left, right, top, bottom } = this.closest?.(".desk-pane") ? box(this) : {};
    return { left, right, top, bottom, x: left, y: top, width: right - left, height: bottom - top };
  };
  view.doc.elementFromPoint = (x) => panes()[Math.floor(x / span)] ?? null;
  const captured = new Map();
  w.Element.prototype.setPointerCapture = function (id) {
    captured.set(id, this);
  };
  w.Element.prototype.releasePointerCapture = function (id) {
    if (captured.get(id) === this) captured.delete(id);
  };
  w.Element.prototype.hasPointerCapture = function (id) {
    return captured.get(id) === this;
  };
  const Pointer = w.PointerEvent ?? w.MouseEvent;
  const pointer = (target, type, x, y = 20) =>
    target.dispatchEvent(
      new Pointer(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: x,
        clientY: y,
      }),
    );
  const heading = (title) => view.doc.querySelector(`[aria-label="${title} 패널 이동"]`);

  pointer(heading("Left topic"), "pointerdown", 100);
  pointer(w, "pointermove", 103);
  pointer(w, "pointerup", 103);
  await settledRender(view);
  assert.equal(titles().join("|"), "Left topic|Middle topic|Right topic", "a press is not a drag");
  assert.equal(ui.all("[data-dragging], [data-drop-side]").length, 0, "a press leaves no marks");

  pointer(heading("Left topic"), "pointerdown", 100);
  pointer(w, "pointermove", 750);
  await until(
    () =>
      panes()[0].hasAttribute("data-dragging") &&
      panes()[2].getAttribute("data-drop-side") === "after",
    "drop side shown on the target pane",
  );
  pointer(w, "pointerup", 750);
  await until(
    () => titles().join("|") === "Middle topic|Right topic|Left topic",
    "pane dropped after the target",
  );
  assert.ok(panes()[2].classList.contains("focused"), "the moved pane keeps focus");
  assert.ok(!ui.all("[data-dragging], [data-drop-side]").length, "drag marks cleared");

  pointer(heading("Left topic"), "pointerdown", 700);
  pointer(w, "pointermove", 100);
  await until(() => panes()[0].getAttribute("data-drop-side") === "before", "drop before shown");
  ui.key(w, "Escape");
  pointer(w, "pointerup", 100);
  await until(
    () => !ui.all("[data-dragging], [data-drop-side]").length,
    "drag marks cleared after Escape",
  );
  assert.equal(titles().join("|"), "Middle topic|Right topic|Left topic", "Escape cancels a drag");

  const divider = () => view.doc.querySelector('[role="separator"][aria-label="패널 1 너비 조절"]');
  const width = () => divider().getAttribute("aria-valuenow");
  assert.equal(width(), "50");
  pointer(divider(), "pointermove", 390);
  await settledRender(view);
  assert.equal(width(), "50", "moving without pressing does not resize");
  pointer(divider(), "pointerdown", 300);
  pointer(divider(), "pointermove", 390);
  await until(() => width() === "65", "divider follows the pointer");
  pointer(divider(), "pointermove", 590);
  await until(() => width() === "75", "width stops at 75%");
  pointer(divider(), "pointermove", 10);
  await until(() => width() === "25", "width stops at 25%");
  pointer(divider(), "pointerup", 10);
  pointer(divider(), "pointermove", 300);
  await settledRender(view);
  assert.equal(width(), "25", "releasing ends the resize");
  assert.deepEqual(problems(app), []);
});
