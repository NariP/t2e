import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers } from "./bot-helpers.mjs";
import { conversationApp, dom, projectWith, until } from "./conversation-helpers.mjs";

const key = (box, name) =>
  box.dispatchEvent(
    new box.ownerDocument.defaultView.KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
    }),
  );
const type = (box, text) => {
  const w = box.ownerDocument.defaultView;
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value").set.call(box, text);
  box.dispatchEvent(new w.Event("input", { bubbles: true }));
};

test("a slash in the middle of a draft offers skills and screens, and picking one keeps the draft", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  const names = () =>
    ui
      .all('[role="listbox"][aria-label="명령어 선택"] [role="option"] strong')
      .map((el) => el.textContent);
  let box = await ui.composer();
  ui.type(box, "see src/lib and https://example.test/");
  await ui.button("이어서 실행");
  assert.deepEqual(names(), [], "paths and addresses do not open the list");

  ui.type(box, "check the build /");
  await until(() => names().includes("/terminal"), "screens listed mid-draft");
  assert.match(ui.text(), /↑↓ 이동 · Enter 선택 · Esc 닫기/u);
  assert.ok(!names().includes("/clear"), "runner commands stay out of the middle of a draft");
  assert.ok(!names().includes("/storage"), "request commands stay out of the middle of a draft");
  assert.ok(ui.all(".inline-group").some((el) => el.textContent === "화면"));

  ui.type(box, "check the build /journ");
  await until(() => names()[0] === "/journal", "the closest name comes first");
  assert.equal(key(box, "Enter"), false, "Enter picks from the list instead of sending");
  await until(
    () =>
      view.doc.querySelector('#workbench-panel [role="tab"][aria-selected="true"]')?.textContent ===
      "일지",
    "the journal panel opens",
  );
  box = await ui.composer();
  assert.equal(box.value, "check the build ", "only the trigger word is removed");

  ui.type(box, "check the build /journ");
  await until(() => names().length > 0, "list reopens");
  assert.equal(key(box, "Escape"), false, "Escape closes the list");
  await until(() => names().length === 0, "list closed");
  assert.equal(box.value, "check the build /journ");
});

test("a bot mention is picked from the same list with the keyboard", async (t) => {
  const app = await botApp(t);
  await helpers(app).act({ kind: "newBot", org: "personal", name: "Builder" });
  await helpers(app).act({ kind: "newBot", org: "personal", name: "Review Lead" });
  const view = await app.restart();
  const box = await view.find(
    () => view.doc.querySelector(".today-composer textarea:enabled"),
    "Today composer",
  );
  const options = () =>
    [
      ...view.doc.querySelectorAll(
        '[role="listbox"][aria-label="봇 부르기"] [role="option"] strong',
      ),
    ].map((el) => el.textContent);
  type(box, "ask @");
  await until(() => options().length === 2, "both bots offered");
  assert.equal(key(box, "ArrowDown"), false);
  const second = options()[1];
  await until(
    () =>
      view.doc.querySelector('[role="option"][aria-selected="true"] strong')?.textContent ===
      second,
    "the second bot is highlighted",
  );
  assert.equal(key(box, "Enter"), false, "Enter picks the highlighted bot");
  await until(() => box.value === `ask ${second} `, "mention inserted");
  assert.deepEqual(options(), []);
  const tag = view.doc.querySelector('.today-composer .tag-highlights mark[data-kind="bot"]');
  assert.equal(tag?.textContent, second, "the mention is highlighted in the draft");
  assert.ok(["@Builder", "@{Review Lead}"].includes(second));
});
