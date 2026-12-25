import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const sending = ["start_assistant", "today_dialogue", "workspace_run", "submit_followup"];
const heard = (view) =>
  view.doc.querySelector('fieldset[aria-label="음성 입력"] output')?.textContent;

function showWindow(view, shown) {
  const w = view.doc.defaultView;
  Object.defineProperty(view.doc, "hidden", { configurable: true, value: !shown });
  view.doc.dispatchEvent(new w.Event("visibilitychange"));
}

async function dictation(t, language = "ko", pageLanguage = "ko") {
  const speech = [];
  const app = await openApp(t, {
    language,
    sections: { organizations },
    commands: {
      speech_input_start: (args) => {
        speech.push(["speech_input_start", { ...args }]);
        return null;
      },
      speech_input_stop: (args) => {
        speech.push(["speech_input_stop", { ...args }]);
        return null;
      },
    },
  });
  const view = app.view;
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  view.doc.documentElement.lang = pageLanguage;
  const h = ui(view);
  await view.click({ ko: "오늘", en: "Today" }[language]);
  const composer = await view.find(
    () =>
      view.doc.querySelector(
        `textarea[aria-label="${{ ko: "T2E에게 요청", en: "Ask T2E" }[language]}"]`,
      ),
    "composer",
  );
  const sent = () => app.backend.calls.filter((c) => sending.includes(c.command));
  return { app, view, h, composer, speech, sent };
}

test("pressing the mic asks the Mac to listen, the spoken words land in the composer after finishing, and nothing is sent until the user sends", async (t) => {
  const { view, h, composer, speech, sent } = await dictation(t);
  h.type(composer, "Draft line");
  const before = sent().length;
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 1, "speech start");
  const [command, args] = speech[0];
  assert.equal(command, "speech_input_start");
  assert.deepEqual(Object.keys(args).sort(), ["id", "language"]);
  assert.equal(args.language, "ko");
  assert.match(args.id, /^[0-9a-f-]{36}$/);
  view.emit("t2e:speech", { id: args.id, state: "listening", text: "check the sample" });
  await view.find(() => heard(view) === "check the sample", "live transcript");
  view.emit("t2e:speech", { id: crypto.randomUUID(), state: "done", text: "someone else" });
  await view.click("음성 입력 완료");
  await view.find(() => speech.length === 2, "speech stop");
  assert.deepEqual(speech[1], ["speech_input_stop", { id: args.id, cancel: false }]);
  view.emit("t2e:speech", { id: args.id, state: "done", text: "check the sample report" });
  await view.find(() => composer.value === "Draft line check the sample report", "dictated text");
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 3, "mic again");
  assert.equal(sent().length, before, "dictation alone never sends");
  assert.equal(composer.value, "Draft line check the sample report");
});

test("cancelling dictation stops the Mac listener and leaves the composer unchanged", async (t) => {
  const { view, composer, speech, sent } = await dictation(t);
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 1, "speech start");
  const { id } = speech[0][1];
  view.emit("t2e:speech", { id, state: "listening", text: "discard this" });
  await view.click("음성 입력 취소");
  await view.find(() => speech.length === 2, "speech cancel");
  assert.deepEqual(speech[1], ["speech_input_stop", { id, cancel: true }]);
  view.emit("t2e:speech", { id, state: "done", text: "discard this" });
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 3, "next speech start");
  view.emit("t2e:speech", { id: speech[2][1].id, state: "listening", text: "next words" });
  await view.find(() => heard(view) === "next words", "next live transcript");
  assert.equal(composer.value, "");
  assert.equal(sent().length, 0);
});

test("the Mac keeps listening while its window is covered and the words still land in the composer", async (t) => {
  const { view, composer, speech, sent } = await dictation(t);
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 1, "speech start");
  const { id } = speech[0][1];
  view.emit("t2e:speech", { id, state: "listening", text: "before the browser" });
  await view.find(() => heard(view) === "before the browser", "live transcript");
  showWindow(view, false);
  view.emit("t2e:speech", { id, state: "listening", text: "before the browser covered it" });
  await view.find(() => heard(view) === "before the browser covered it", "covered transcript");
  view.emit("t2e:speech", { id, state: "done", text: "before the browser covered it and after" });
  await view.find(
    () => composer.value === "before the browser covered it and after",
    "dictated text",
  );
  showWindow(view, true);
  assert.equal(speech.length, 1, "covering the window never stops the Mac");
  assert.equal(sent().length, 0);
});

test("when the Mac cancels a recording the composer goes back to the mic with nothing added", async (t) => {
  const { view, composer, speech } = await dictation(t);
  await view.click("마이크로 입력");
  await view.find(() => speech.length === 1, "speech start");
  const { id } = speech[0][1];
  view.emit("t2e:speech", { id, state: "listening", text: "discard this" });
  await view.find(() => heard(view) === "discard this", "live transcript");
  view.emit("t2e:speech", { id, state: "cancelled", text: "", message: "" });
  await view.button("마이크로 입력");
  assert.equal(composer.value, "");
});

for (const [language, pageLanguage] of [
  ["en", "ko"],
  ["ko", "en"],
])
  test(`the Mac listens in the app's display language (${language}), not the language written in the page (${pageLanguage})`, async (t) => {
    const isKorean = language === "ko";
    const { app, view, speech } = await dictation(t, language, pageLanguage);
    await view.find(
      () =>
        app.backend.calls.some(
          (c) => c.command === "read_profile_section" && c.args.section === "onboarding",
        ),
      "display language read",
    );
    await view.find(
      () => view.doc.documentElement.dataset.displayLanguage === language,
      "display language applied",
    );
    await view.click(isKorean ? "마이크로 입력" : "Dictate");
    await view.find(() => speech.length === 1, "speech start");
    assert.equal(speech[0][1].language, language);
    await view.click(isKorean ? "음성 입력 취소" : "Cancel dictation");
    await view.find(() => speech.length === 2, "speech cancel");
  });
