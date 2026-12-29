import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WORK, mountOverlay } from "./overlay-fixture.mjs";

test("command bar is a separate event-only webview with generated command responses", () => {
  const capability = JSON.parse(readFileSync("src-tauri/capabilities/command-bar.json", "utf8"));
  assert.deepEqual(capability.webviews, ["command-bar"]);
  assert.deepEqual(capability.permissions.sort(), [
    "core:event:allow-listen",
    "core:event:allow-unlisten",
  ]);
  const ipc = readFileSync("desktop-ui/src/lib/ipc.generated.ts", "utf8");
  for (const name of [
    "state",
    "submit",
    "decide",
    "offer",
    "stop",
    "dismiss",
    "clear",
    "pick",
    "prefetch",
    "input",
    "draft",
    "reset",
    "set",
    "fit",
    "drag",
  ]) {
    assert.match(ipc, new RegExp(`command_bar_${name}:`));
  }
  assert.doesNotMatch(ipc, /command_bar_open_main:/u);
});

test("the overlay menu holds the settings and closes the panel", async () => {
  let dismissed = 0;
  const app = await mountOverlay(() => ({ lastReply: "열었어요" }), {
    command_bar_dismiss: () => {
      dismissed += 1;
    },
  });
  const shortcut = () => app.doc.querySelector('[aria-label="티이 오버레이 단축키"]');
  try {
    await app.find(() => app.doc.querySelector('img[alt="티이 오버레이"]'), "Tii Overlay handle");
    assert.ok(!shortcut());
    assert.ok(!app.doc.querySelector('button[aria-label="닫기"]'));
    await app.click("메뉴");
    await app.find(shortcut, "shortcut setting");
    assert.equal(dismissed, 0);
    await app.click("오버레이 닫기");
    await app.find(() => dismissed === 1, "closed from the menu");
  } finally {
    app.close();
  }
});

test("a request shows its work under the input until it is stopped and cleared", async () => {
  const state = {};
  const submissions = [];
  let cleared = 0;
  const app = await mountOverlay(() => state, {
    command_bar_submit: (args) => {
      submissions.push(args);
      const progress = { said: "막대가 떴는지 볼게요", text: "Read", steps: 1 };
      Object.assign(state, { work: WORK, status: "running", progress });
      return WORK;
    },
    command_bar_stop: () => {
      const reply = { lastReply: "열었어요", mode: "hud" };
      Object.assign(state, { work: null, status: null, progress: null, ...reply });
    },
    command_bar_clear: () => {
      cleared += 1;
      state.lastReply = null;
    },
  });
  try {
    await app.send("앱 열어 줘");
    await app.shows("막대가 떴는지 볼게요");
    assert.ok(app.doc.querySelector('[role="img"][aria-label="작업 중"]'));
    assert.ok(!app.says("작업 중"));
    await app.click("작업 중단");
    await app.shows("열었어요");
    await app.click("기록 지우기");
    await app.find(() => !app.says("열었어요"), "cleared record");
    assert.equal(cleared, 1);
    assert.deepEqual(
      submissions.map(({ text }) => text),
      ["앱 열어 줘"],
    );
    assert.ok(!Object.hasOwn(submissions[0], "target"));
  } finally {
    app.close();
  }
});

test("focusing the field reopens input and a new session drops the last reply", async () => {
  const state = { mode: "hud", lastReply: "열었어요" };
  const inputs = [];
  const app = await mountOverlay(() => state, {
    command_bar_input: (args) => {
      inputs.push(Object.keys(args));
      state.mode = "input";
    },
    command_bar_reset: () => {
      Object.assign(state, { sessionId: null, lastReply: null });
    },
  });
  try {
    await app.shows("열었어요");
    const input = await app.field();
    input.dispatchEvent(new app.win.FocusEvent("focus"));
    input.dispatchEvent(new app.win.FocusEvent("focusin", { bubbles: true }));
    await app.find(() => state.mode === "input", "input reopened from the field");
    assert.deepEqual(inputs, [["answer"]]);
    await app.click("메뉴");
    await app.click("새 세션");
    await app.find(() => !app.says("열었어요"), "reset session");
  } finally {
    app.close();
  }
});

test("the target shows how many windows were picked", async () => {
  let windows = [];
  const app = await mountOverlay(() => ({ settings: { attachFrontmostWindow: true, windows } }), {
    command_bar_pick: () => {
      windows = [{ appName: "Files", bundleId: "example.files", windowTitle: "Downloads" }];
    },
  });
  const target = () => app.doc.querySelector('button[aria-label="창 고르기"]')?.textContent;
  try {
    await app.field();
    assert.equal(target(), "");
    await app.click("창 고르기");
    await app.find(() => target() === "1", "picked window count on the target");
  } finally {
    app.close();
  }
});

test("text typed while a request is still being sent stays in the field", async () => {
  let accept;
  let fail;
  let state = {};
  const sent = [];
  const app = await mountOverlay(() => state, {
    command_bar_prefetch: () => undefined,
    command_bar_submit: ({ text }) => {
      sent.push(text);
      return new Promise((resolve, reject) => {
        accept = resolve;
        fail = reject;
      });
    },
  });
  const value = async () => (await app.field()).value;
  try {
    await app.send("first request");
    await app.find(() => sent.length === 1, "first request sent");
    assert.equal(await value(), "", "the field empties as soon as the request leaves");
    await app.type("second, typed meanwhile");
    state = {
      work: WORK,
      status: "running",
      progress: { said: "working on the first", text: "Read", steps: 1 },
    };
    accept(WORK);
    await app.shows("working on the first");
    assert.equal(await value(), "second, typed meanwhile");

    await app.send("third request");
    await app.find(() => sent.length === 2, "third request sent");
    fail(Error("could not send"));
    await app.shows("처리하지 못했어요");
    assert.equal(await value(), "third request", "a request that failed comes back");
  } finally {
    app.close();
  }
});

test("a question that arrives while typing keeps the field and shows its card", async () => {
  let decision = null;
  const drafts = [];
  const sent = [];
  const app = await mountOverlay(
    () => ({
      work: WORK,
      status: decision ? "waiting" : "running",
      decision,
      canDecide: Boolean(decision),
      answering: false,
    }),
    {
      command_bar_prefetch: () => undefined,
      command_bar_draft: ({ active }) => {
        drafts.push(active);
      },
      command_bar_submit: ({ text }) => {
        sent.push(text);
        decision = null;
        return WORK;
      },
    },
  );
  try {
    const field = await app.field();
    field.focus();
    await app.type("next words");
    await app.find(() => drafts.at(-1) === true, "draft reported");
    decision = {
      id: "card",
      kind: "question",
      prompt: "Which window?",
      choices: ["First", "Second"],
      questions: [],
    };
    app.changed();
    await app.shows("Which window?");
    assert.ok((await app.field()) === field, "the same field stays");
    assert.equal(field.value, "next words");
    assert.ok(app.doc.activeElement === field, "the field keeps focus");
    await app.click("요청 보내기");
    await app.find(() => sent.length === 1, "typed words sent");
    assert.deepEqual(sent, ["next words"]);
    await app.find(() => drafts.at(-1) === false, "empty field reported");
  } finally {
    app.close();
  }
});

test("what a request opened beside the work shows above it and leaves on its own", async () => {
  let beside = null;
  const progress = { said: "looking for the file", text: "find", steps: 1 };
  const app = await mountOverlay(() => ({ work: WORK, status: "running", progress, beside }));
  const line = () => app.doc.querySelector('output[aria-label="바로 연 결과"]');
  const shown = [];
  app.win.HTMLElement.prototype.animate = (_frames, { duration }) => {
    const animation = { duration, cancel() {} };
    shown.push(animation);
    return animation;
  };
  try {
    await app.shows("looking for the file");
    assert.ok(!line());
    beside = { id: "one", name: "Fixture" };
    app.changed();
    await app.shows("Fixture 열었어요");
    assert.ok(app.says("looking for the file"));
    assert.ok(app.doc.querySelector('button[aria-label="작업 중단"]'));
    await app.find(() => shown[0]?.onfinish, "line animated");
    assert.equal(shown[0].duration, 3400);
    shown[0].onfinish();
    await app.find(() => !line(), "line gone");
    assert.ok(app.says("looking for the file"));
    beside = { id: "two", name: "Notes" };
    app.changed();
    await app.shows("Notes 열었어요");
  } finally {
    app.close();
  }
});

async function mountOffer(state) {
  const answers = [];
  const app = await mountOverlay(() => ({ work: WORK, language: "en", ...state }), {
    command_bar_clear: () => {
      state.offer = null;
    },
    command_bar_offer: ({ id, run }) => {
      answers.push({ id, run });
      state.offer = run ? { ...state.offer, ran: true } : null;
    },
  });
  const line = () => app.doc.querySelector("[data-run-offer]");
  const button = (label) => line()?.querySelector(`button[aria-label="${label}"]`);
  const ready = (label) => app.find(() => button(label) && !button(label).disabled, label);
  return { ...app, answers, line, button, ready };
}
const setup = {
  id: "file",
  name: "setup.v2.command",
  path: "/fixture/setup.v2.command",
  body: null,
  ran: false,
};
const KOREAN = /[가-힣]/u;

test("a file that runs code asks on one line with icons and turns into its result", async () => {
  const app = await mountOffer({ status: "done", detail: "It installs the driver", offer: setup });
  try {
    await app.ready("Run");
    assert.equal(app.line().textContent, "setup.v2.command");
    assert.ok(!KOREAN.test(app.line().outerHTML));
    app.button("Run").click();
    await app.find(() => app.line()?.querySelector('[aria-label="Opened"]'), "line became result");
    assert.deepEqual(app.answers, [{ id: "file", run: true }]);
    assert.ok(!app.button("Run"));
    app.button("Dismiss").click();
    await app.find(() => !app.line(), "line cleared");
  } finally {
    app.close();
  }
});

test("a file asked about beside the work follows the language and can be declined", async () => {
  const progress = { said: "still looking", text: "", steps: 1 };
  const state = { status: "running", progress, offer: setup };
  const app = await mountOffer(state);
  try {
    await app.ready("Dismiss");
    assert.ok(app.says("still looking"));
    state.language = "ko";
    app.changed();
    await app.find(() => app.button("실행") && app.button("닫기"), "Korean names");
    assert.equal(app.line().textContent, "setup.v2.command");
    app.button("닫기").click();
    await app.find(() => !app.line(), "declined");
    assert.deepEqual(app.answers, [{ id: "file", run: false }]);
    assert.ok(app.says("still looking"));
  } finally {
    app.close();
  }
});

test("a message Tii wrote is shown whole and is sent from its own line", async () => {
  const body = "First line\nSee you at 7 by the station";
  const offer = { id: "message", name: "Sam", path: "example.chat", body, ran: false };
  const app = await mountOffer({ status: "done", offer });
  try {
    await app.ready("Send");
    assert.equal(app.line().querySelector("[data-message-body]").textContent, body);
    assert.ok(app.line().textContent.startsWith("Sam"));
    assert.ok(!KOREAN.test(app.line().outerHTML));
    app.button("Send").click();
    await app.find(() => app.line()?.querySelector('[aria-label="Sent"]'), "message sent");
    assert.deepEqual(app.answers, [{ id: "message", run: true }]);
    assert.equal(app.line().textContent, "Sam");
  } finally {
    app.close();
  }
});

test("a refused Accessibility permission adds a line above the result that opens the setting", async () => {
  const opened = [];
  const state = {
    work: WORK,
    status: "done",
    detail: "Could not control Notes",
    needsAccessibility: true,
    language: "en",
  };
  const app = await mountOverlay(() => state, {
    open_accessibility_settings: () => {
      opened.push("settings");
    },
  });
  try {
    const line = () => app.doc.querySelector("[data-permission]");
    await app.find(line, "permission line");
    assert.equal(line().textContent, "Accessibility permission neededOpen Settings");
    assert.ok(!KOREAN.test(line().outerHTML));
    const result = app.doc.querySelector("[data-activity-text]");
    assert.equal(result.textContent, "Could not control Notes");
    assert.ok(
      line().compareDocumentPosition(result) & app.win.Node.DOCUMENT_POSITION_FOLLOWING,
      "the line sits above the result",
    );
    line().querySelector('button[aria-label="Open Accessibility Settings"]').click();
    await app.find(() => opened.length === 1, "settings opened");
    state.language = "ko";
    app.changed();
    await app.find(
      () => line()?.textContent === "손쉬운 사용 권한이 필요해요설정 열기",
      "Korean line",
    );
    state.needsAccessibility = false;
    app.changed();
    await app.find(() => !line(), "line gone");
    assert.ok(app.says("Could not control Notes"));
  } finally {
    app.close();
  }
});

test("a lost connection is named while waiting and after the run stops", async () => {
  const offline = { said: "earlier words", text: "x", detail: "t2e:network:offline", steps: 1 };
  const waiting = { status: "running", progress: offline };
  const back = { status: "running", progress: { ...offline, detail: "t2e:network:online" } };
  const stopped = { status: "error", detail: "offline: no internet connection" };
  let state = {};
  const app = await mountOverlay(() => ({ work: WORK, ...state }));
  try {
    for (const [language, shown, text] of [
      ["en", waiting, "Waiting for the internet"],
      ["ko", waiting, "인터넷 연결을 기다리는 중"],
      ["ko", back, "earlier words"],
      ["ko", stopped, "30초 동안 인터넷에 연결되지 않아 멈췄어요"],
      ["en", stopped, "Stopped: no internet for 30 seconds"],
    ]) {
      state = { ...shown, language };
      app.changed();
      await app.shows(text);
      assert.equal(app.says("earlier words"), shown === back);
    }
  } finally {
    app.close();
  }
});

test("nothing on the overlay is Korean when the display language is English", async () => {
  const state = { language: "en", settings: { attachFrontmostWindow: true } };
  const card = { id: "card", prompt: "Send it?", choices: [], questions: [] };
  const app = await mountOverlay(() => ({ work: WORK, ...state }));
  app.win.HTMLElement.prototype.animate = () => ({ cancel() {} });
  const korean = () =>
    [app.doc.body, ...app.doc.body.querySelectorAll("*")].flatMap((element) =>
      [
        ...["aria-label", "title", "placeholder", "alt"].map((name) => element.getAttribute(name)),
        ...[...element.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent),
      ].filter((text) => KOREAN.test(text ?? "")),
    );
  const field = () => app.doc.querySelector('textarea[aria-label="Request"]');
  try {
    await app.find(field, "English field");
    for (const [change, text] of [
      [{ status: "queued" }, "Waiting to start"],
      [{ status: "running", progress: { text: "Read", steps: 1 } }, "Working"],
      [{ status: "error" }, "Could not finish"],
      [{ status: "done", remembered: true }, "Done"],
      [{ status: "running", beside: { id: "one", name: "Notes" } }, "Opened Notes"],
      [{ status: "waiting", decision: { ...card, kind: "approval" } }, "Approve"],
      [{ status: "waiting", decision: { ...card, kind: "question" } }, "Type an answer"],
      [{ status: null, work: null, lastReply: "Earlier", decision: null }, "Earlier"],
    ]) {
      Object.assign(state, change);
      app.changed();
      await app.shows(text);
      assert.deepEqual(korean(), [], text);
    }
    await app.click("Menu");
    await app.shows("New session");
    assert.deepEqual(korean(), [], "menu");
  } finally {
    app.close();
  }
});
