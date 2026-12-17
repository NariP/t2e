import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function composerScenario(view, box, submissions, shortcut = false) {
  const w = view.doc.defaultView;
  const type = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value").set;
  const form = box.form;
  assert.ok(form.querySelector('input[type="file"]'));
  assert.ok(form.querySelector(".composer-model-group"));
  assert.ok(form.querySelector(".composer-tools-trigger"));
  const enter = (init = {}) =>
    box.dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
    );
  const text = "한글 입력";
  type.call(box, text);
  box.dispatchEvent(new w.Event("input", { bubbles: true }));
  await delay(0);
  const keys = shortcut ? { ctrlKey: true } : {};
  assert.ok(enter({ ...keys, isComposing: true }));
  assert.ok(enter({ ...keys, keyCode: 229 }));
  assert.ok(enter({ shiftKey: true }));
  if (shortcut) assert.ok(enter());
  assert.equal(box.value, text);
  assert.deepEqual(await submissions(), []);
  assert.equal(enter(keys), false);
  for (let n = 0; n < 200 && !(await submissions()).length; n++) await delay(25);
  assert.deepEqual(await submissions(), [text]);
  assert.equal(form.dataset.slot, "chat-composer");
}
