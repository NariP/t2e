import assert from "node:assert/strict";
import { nextTask, waitFor } from "./dom-fixture.mjs";

export async function composerScenario(view, box, submissions, shortcut = false) {
  const w = view.doc.defaultView;
  const form = box.form;
  assert.ok(form.querySelector('input[type="file"]'));
  assert.ok(form.querySelector(".composer-model-group"));
  assert.ok(form.querySelector(".composer-tools-trigger"));
  const enter = (init = {}) =>
    box.dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
    );
  const text = "한글 입력";
  view.type(box, text);
  await nextTask();
  const keys = shortcut ? { ctrlKey: true } : {};
  assert.ok(enter({ ...keys, isComposing: true }));
  assert.ok(enter({ ...keys, keyCode: 229 }));
  assert.ok(enter({ shiftKey: true }));
  if (shortcut) assert.ok(enter());
  assert.equal(box.value, text);
  assert.deepEqual(await submissions(), []);
  assert.equal(enter(keys), false);
  await waitFor(async () => (await submissions()).length, "the composer submission", {
    doc: view.doc,
  });
  assert.deepEqual(await submissions(), [text]);
  assert.equal(form.dataset.slot, "chat-composer");
}
